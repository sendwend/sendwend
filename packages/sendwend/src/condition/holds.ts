import type { ConditionIR } from '../ir';
import { visitorSubject } from '../store/identity';
import { type JourneyBounds, compileCondition, compileWhere } from './compile';

/**
 * One question about one subject, asked in one statement: does a condition hold for them now?
 * The journey runtime (a branch, a wait, a goal, an exit), a trigger's gate at ingest and a date
 * trigger's filter all ask it here, compiled by `compile.ts`, the only evaluator. The store runs
 * it on Postgres and the simulator (`sendwend/testing`) on PGlite: the same SQL either way.
 */
export interface HoldsQuestion extends JourneyBounds {
  /** The subject: a user id, or a visitor's subject (`visitor:<id>`). */
  subject: string;
  /** The condition over the subject's facts. Omitted: only `where` is asked. */
  condition?: ConditionIR | undefined;
  /** A payload gate over one event (a trigger's `where`), asked in the same statement. */
  where?: { where: ConditionIR; payload: unknown } | undefined;
  /** The evaluation time, epoch ms. */
  now: number;
  /** The payload of the event that started the journey, for `trigger_payload`. */
  triggerPayload?: unknown;
}

export interface HoldsTables {
  event: string;
  profile: string;
  suppression: string;
  device: string;
}

const VISITOR = visitorSubject('');

/** The statement and its parameters; its one row's `holds` is the answer. */
export function holdsStatement(
  question: HoldsQuestion,
  tables: HoldsTables,
  segments: ReadonlyMap<string, ConditionIR>
): { text: string; params: unknown[] } {
  // $1 the subject, $2 now: both always read, so neither is an untyped parameter
  const params: unknown[] = [question.subject, question.now];
  const bind = (value: unknown) => {
    params.push(value);
    return `$${String(params.length)}`;
  };
  const columns = [
    '$1::text AS subject',
    `to_timestamp($2::double precision / 1000) AS now`,
    `(SELECT p.props FROM ${tables.profile} p WHERE p.user_id = $1::text) AS props`,
  ];
  const parts: string[] = [];
  if (question.where !== undefined) {
    columns.push(`${bind(JSON.stringify(question.where.payload ?? {}))}::text::jsonb AS event`);
    parts.push(`(${compileWhere(question.where.where, 'facts.event', bind)})`);
  }
  if (question.condition !== undefined) {
    if (question.triggerPayload !== undefined) {
      columns.push(`${bind(JSON.stringify(question.triggerPayload))}::text::jsonb AS trigger`);
    }
    // A visitor's devices name them by visitor id, before anyone signs in on them
    const device = question.subject.startsWith(VISITOR)
      ? `(SELECT $1::text AS user_id FROM ${tables.device}
           WHERE user_id IS NULL AND visitor_id = substr($1::text, ${String(VISITOR.length + 1)}))`
      : tables.device;
    const compiled = compileCondition(question.condition, {
      tables: { event: tables.event, suppression: tables.suppression, device },
      subjectColumn: 'user_id',
      subject: 'facts.subject',
      userId: 'facts.subject',
      props: 'facts.props',
      now: 'facts.now',
      triggerPayload: question.triggerPayload === undefined ? undefined : 'facts.trigger',
      bounds: question,
      segments,
      bind,
    });
    parts.push(`(${compiled.predicate})`);
  }
  const predicate = parts.length === 0 ? 'TRUE' : parts.join(' AND ');
  return {
    text: `SELECT ${predicate} AS holds FROM (SELECT ${columns.join(', ')}) facts`,
    params,
  };
}

/** No deployed segments: what a condition that names none is compiled with. */
export const NO_SEGMENTS: ReadonlyMap<string, ConditionIR> = new Map();

/** Whether a condition names a segment, so the deployed ones have to be read to compile it. */
export function mentionsSegment(condition: ConditionIR | undefined): boolean {
  if (condition === undefined) return false;
  switch (condition.type) {
    case 'segment':
      return true;
    case 'and':
    case 'or':
      return condition.conditions.some(mentionsSegment);
    case 'not':
      return mentionsSegment(condition.condition);
    default:
      return false;
  }
}

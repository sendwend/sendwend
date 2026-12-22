import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import {
  CircleAlert,
  FlaskConical,
  LoaderCircle,
  Play,
  RotateCcw,
  SquareFunction,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import type { SimulatorTraceEntry } from 'sendwend/testing';
import { studioPost } from '../app/studio';
import type { TestRunRequest, TestRunResult } from '../server/test-run';
import type { TemplateChannel } from '../utils/template-content';
import { Badge, type BadgeTone } from './badge';
import { Button } from './button';
import { superellipse } from './corner-shape';
import { Input } from './input';
import { conditionLabel, layout } from './layout';
import { Select } from './select';
import { findNode } from './template-refs';
import { TestSendButton } from './test-send';
import { Textarea } from './textarea';
import type { CanvasRun } from './workflow-canvas';

/**
 * A workflow's test run: who walks it, then where they went. The dev server runs the journey in
 * memory on a virtual clock (server/test-run.ts) and nothing is written or sent; each message the
 * run produced can be sent to a test address with the template test send, carrying the props the
 * run resolved. Every decision can be turned the other way, which reruns the journey with it
 * forced, so each branch can be walked without finding a person who takes it.
 */

type Overrides = Record<string, number | boolean | string>;

interface Form {
  who: string;
  profile: string;
  payload: string;
}

interface Saved {
  form: Form;
  request: TestRunRequest | null;
  /** Counts the Run presses: an unchanged request run again is a new run, not a cached one. */
  run?: number;
}

const STORE_KEY = 'sendwend-studio:test-run';
const RECIPIENT_KEY = 'sendwend-studio-test-recipient';

const EMPTY: Form = { who: '', profile: '', payload: '' };

function load(workflowId: string): Saved {
  if (typeof sessionStorage === 'undefined') return { form: EMPTY, request: null };
  try {
    const raw = sessionStorage.getItem(`${STORE_KEY}:${workflowId}`);
    if (raw !== null) return JSON.parse(raw) as Saved;
  } catch {
    /* A stored run that no longer parses is just forgotten. */
  }
  const who = localStorage.getItem(RECIPIENT_KEY) ?? '';
  return { form: { ...EMPTY, who }, request: null };
}

function save(workflowId: string, saved: Saved): void {
  sessionStorage.setItem(`${STORE_KEY}:${workflowId}`, JSON.stringify(saved));
}

/** JSON object text, or undefined when blank; throws on anything else. */
function parseObject(text: string): Record<string, unknown> | undefined {
  if (text.trim() === '') return undefined;
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not an object');
  }
  return value as Record<string, unknown>;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long after entry, short: `+0`, `+5m`, `+3h`, `+2d`, `+2d 4h`. */
export function offsetLabel(ms: number): string {
  if (ms < 60_000) return '+0';
  if (ms < HOUR) return `+${Math.round(ms / 60_000)}m`;
  if (ms < DAY) return `+${Math.round(ms / HOUR)}h`;
  const days = Math.floor(ms / DAY);
  const hours = Math.round((ms - days * DAY) / HOUR);
  return hours === 0 ? `+${days}d` : `+${days}d ${hours}h`;
}

/** The canvas's picture of a run: the ids it reached, in order, and when. */
export function canvasRun(ir: WorkflowIR, result: TestRunResult, overrides: Overrides): CanvasRun {
  const path = ['__trigger'];
  const when: Record<string, string> = {};
  for (const entry of result.trace) {
    if (entry.kind !== 'node') continue;
    path.push(entry.nodeId);
    when[entry.nodeId] ??= offsetLabel(entry.at - result.startAt);
  }
  /* Ran off the end of the flow (not an exit, a filter, the goal): it reached the end pill. */
  const last = path.at(-1);
  const lastNode = last === undefined ? undefined : findNode(ir, last);
  if (result.ok && result.outcome.status === 'completed' && lastNode?.type !== 'exit') {
    path.push('__end');
  }
  return {
    path,
    when,
    forced: new Set(Object.keys(overrides)),
    ...(result.ok ? {} : { failedAt: result.error.nodeId ?? last }),
  };
}

/** The ways a node's decision can go, as the override menu offers them. */
function choices(node: NodeIR, t: TFunction): { value: string; label: string }[] {
  switch (node.type) {
    case 'branch':
      return [
        ...node.cases.map((branchCase, index) => ({
          value: `n:${index}`,
          label:
            branchCase.label ??
            conditionLabel(branchCase.condition, t('testRun.case', { n: index + 1 })),
        })),
        { value: 'n:-1', label: t('testRun.otherwise') },
      ];
    case 'filter':
      return [
        { value: 'b:true', label: t('testRun.pass') },
        { value: 'b:false', label: t('testRun.drop') },
      ];
    case 'wait_until':
      return [
        { value: 'b:true', label: t('testRun.met') },
        { value: 'b:false', label: t('testRun.timedOut') },
      ];
    case 'cohort':
      return node.arms.map((arm) => ({ value: `s:${arm.name}`, label: arm.name }));
    default:
      return [];
  }
}

const encode = (value: number | boolean | string): string =>
  typeof value === 'number'
    ? `n:${value}`
    : typeof value === 'boolean'
      ? `b:${value}`
      : `s:${value}`;

function decode(value: string): number | boolean | string {
  const body = value.slice(2);
  if (value.startsWith('n:')) return Number(body);
  if (value.startsWith('b:')) return body === 'true';
  return body;
}

const OUTCOME_TONE: Record<string, BadgeTone> = {
  completed: 'green',
  goal: 'accent',
  exited: 'gray',
  exit_when: 'amber',
};

const CHANNELS: readonly string[] = ['email', 'push', 'slack', 'discord'];

export interface TestRunPanelProps {
  ir: WorkflowIR;
  onClose: () => void;
  /** The run as the canvas should draw it; undefined while there is none. */
  onRun: (run: CanvasRun | undefined) => void;
  /** Show a node in the inspector. */
  onSelectNode: (nodeId: string) => void;
}

export function TestRunPanel({ ir, onClose, onRun, onSelectNode }: TestRunPanelProps) {
  const { t } = useTranslation();
  const ids = useId();
  const [saved, setSaved] = useState<Saved>(() => load(ir.id));
  const { form, request } = saved;
  const overrides: Overrides = request?.overrides ?? {};
  const [formError, setFormError] = useState<string | undefined>();

  const update = (next: Saved) => {
    setSaved(next);
    save(ir.id, next);
  };

  /*
   * Keyed on the workflow's content hash as well: save the file, the IR changes, and the same
   * person walks the new version.
   */
  const query = useQuery({
    queryKey: ['test-run', ir.id, ir.contentHash, request, saved.run ?? 0],
    queryFn: () => studioPost<TestRunResult>('/__studio/test-send/workflow', request),
    enabled: request !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
  const result = request === null ? undefined : query.data;

  const titles = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of layout(ir).nodes) {
      map.set(
        node.id,
        node.data.subtitle ? `${node.data.title} · ${node.data.subtitle}` : node.data.title
      );
    }
    return map;
  }, [ir]);

  useEffect(() => {
    onRun(result === undefined ? undefined : canvasRun(ir, result, overrides));
    /* `overrides` comes from `request`, which keys the query: `result` changes with it. */
  }, [result, ir, onRun]);
  useEffect(() => () => onRun(undefined), [onRun]);

  const submit = (nextOverrides: Overrides = overrides) => {
    let profile: Record<string, unknown> | undefined;
    let payload: Record<string, unknown> | undefined;
    try {
      profile = parseObject(form.profile);
    } catch {
      setFormError(t('testRun.badProfile'));
      return;
    }
    try {
      payload = parseObject(form.payload);
    } catch {
      setFormError(t('testRun.badPayload'));
      return;
    }
    setFormError(undefined);
    if (form.who.includes('@')) localStorage.setItem(RECIPIENT_KEY, form.who.trim());
    update({
      form,
      run: (saved.run ?? 0) + 1,
      request: {
        workflow: ir.id,
        ...(form.who.trim() === '' ? {} : { who: form.who.trim() }),
        ...(profile === undefined ? {} : { profile }),
        ...(payload === undefined ? {} : { payload }),
        ...(Object.keys(nextOverrides).length === 0 ? {} : { overrides: nextOverrides }),
      },
    });
  };

  const force = (nodeId: string, value: string) => {
    const next = { ...overrides };
    if (value === '') delete next[nodeId];
    else next[nodeId] = decode(value);
    submit(next);
  };

  const trigger = ir.trigger;

  return (
    <aside
      className="flex max-h-full w-96 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_4px_12px_var(--color-card-shadow)]"
      style={superellipse}
      aria-label={t('testRun.title')}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 pr-2.5 pl-4">
        <FlaskConical className="size-4 text-muted" strokeWidth={2} aria-hidden />
        <span className="flex-1 text-sm font-semibold text-primary">{t('testRun.title')}</span>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary"
          style={superellipse}
          aria-label={t('inspector.close')}
        >
          <X className="size-4" strokeWidth={2} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-who`} className="text-xs font-medium text-secondary">
              {t('testRun.who')}
            </label>
            <Input
              id={`${ids}-who`}
              size="sm"
              value={form.who}
              placeholder={t('testRun.whoPlaceholder')}
              onChange={(event) =>
                setSaved({ ...saved, form: { ...form, who: event.target.value } })
              }
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-profile`} className="text-xs font-medium text-secondary">
              {t('testRun.profile')}
            </label>
            <Textarea
              id={`${ids}-profile`}
              size="sm"
              rows={3}
              className="font-mono text-xs"
              value={form.profile}
              placeholder={'{ "plan": "pro" }'}
              onChange={(event) =>
                setSaved({ ...saved, form: { ...form, profile: event.target.value } })
              }
            />
          </div>
          {trigger.type === 'event' && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}-payload`} className="text-xs font-medium text-secondary">
                {t('testRun.payload', { event: trigger.event })}
              </label>
              <Textarea
                id={`${ids}-payload`}
                size="sm"
                rows={3}
                className="font-mono text-xs"
                value={form.payload}
                placeholder={
                  result?.payload !== undefined && Object.keys(result.payload).length > 0
                    ? JSON.stringify(result.payload)
                    : '{}'
                }
                onChange={(event) =>
                  setSaved({ ...saved, form: { ...form, payload: event.target.value } })
                }
              />
            </div>
          )}
          {formError !== undefined && (
            <p role="alert" className="text-xs text-red-600 dark:text-red-400">
              {formError}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" variant="accent" className="gap-2">
              {query.isFetching ? (
                <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
              ) : (
                <Play size={14} strokeWidth={2} aria-hidden />
              )}
              {result === undefined ? t('testRun.run') : t('testRun.rerun')}
            </Button>
            {Object.keys(overrides).length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="text"
                className="gap-2"
                onClick={() => submit({})}
              >
                <RotateCcw size={14} strokeWidth={2} aria-hidden />
                {t('testRun.clearForced', { count: Object.keys(overrides).length })}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted">{t('testRun.note')}</p>
        </form>

        {query.isError && (
          <div role="alert" className="mt-4 text-xs wrap-anywhere text-red-600 dark:text-red-400">
            {query.error.message}
          </div>
        )}

        {result !== undefined && (
          <RunResult
            ir={ir}
            result={result}
            overrides={overrides}
            titles={titles}
            onForce={force}
            onSelectNode={onSelectNode}
          />
        )}
      </div>
    </aside>
  );
}

function RunResult({
  ir,
  result,
  overrides,
  titles,
  onForce,
  onSelectNode,
}: {
  ir: WorkflowIR;
  result: TestRunResult;
  overrides: Overrides;
  titles: Map<string, string>;
  onForce: (nodeId: string, value: string) => void;
  onSelectNode: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const { person } = result;
  const facts = [
    person.found ? t('testRun.found') : t('testRun.madeUp'),
    ...(person.devices > 0 ? [t('testRun.devices', { count: person.devices })] : []),
    ...(person.events > 0 ? [t('testRun.history', { count: person.events })] : []),
    ...(person.optedOut.length > 0
      ? [t('testRun.optedOut', { list: person.optedOut.join(', ') })]
      : []),
  ];

  return (
    <section className="mt-5 border-t border-border pt-4">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-primary">
          {person.email ?? person.id}
        </span>
        {result.ok ? (
          <Badge tone={OUTCOME_TONE[result.outcome.status] ?? 'gray'}>
            {t(`testRun.outcome.${result.outcome.status}` as 'testRun.outcome.completed')}
          </Badge>
        ) : (
          <Badge tone="red">{t('testRun.failed')}</Badge>
        )}
      </div>
      <p className="mt-1 text-xs text-muted">{facts.join(' · ')}</p>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-secondary">{t('testRun.startedWith')}</summary>
        <pre className="mt-1.5 overflow-auto rounded-lg bg-hover p-2 font-mono text-[11px] text-secondary">
          {JSON.stringify(
            ir.trigger.type === 'event'
              ? { profile: person.profile, [ir.trigger.event]: result.payload }
              : { profile: person.profile },
            null,
            2
          )}
        </pre>
      </details>

      <ol className="mt-4 flex flex-col">
        {result.trace.map((entry, index) => (
          <TraceRow
            /* A trace has no ids of its own and is redrawn whole on every run. */
            key={index}
            ir={ir}
            entry={entry}
            startAt={result.startAt}
            titles={titles}
            overrides={overrides}
            onForce={onForce}
            onSelectNode={onSelectNode}
          />
        ))}
        {result.ok && (
          <Row at={offsetLabel(result.finalNow - result.startAt)}>
            <span className="font-medium text-primary">
              {t('testRun.ended', {
                how: t(`testRun.outcome.${result.outcome.status}` as 'testRun.outcome.completed'),
              })}
              {result.outcome.reason !== undefined && ` · ${result.outcome.reason}`}
            </span>
          </Row>
        )}
      </ol>

      {!result.ok && (
        <div
          role="alert"
          className="mt-3 flex gap-2 rounded-xl bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" strokeWidth={2} aria-hidden />
          <div className="min-w-0 wrap-anywhere">
            {result.error.nodeId !== undefined && (
              <p className="font-semibold">
                {titles.get(result.error.nodeId) ?? result.error.nodeId}
              </p>
            )}
            <p>{result.error.message}</p>
          </div>
        </div>
      )}
    </section>
  );
}

function Row({
  at,
  children,
  onClick,
}: {
  at: string;
  children: ReactNode;
  onClick?: (() => void) | undefined;
}) {
  return (
    <li className="grid grid-cols-[3.25rem_1fr] gap-x-2 border-l border-border py-1.5 pl-3 text-xs">
      <span className="text-muted tabular-nums">{at}</span>
      <div className="min-w-0">
        {onClick === undefined ? (
          children
        ) : (
          <button type="button" onClick={onClick} className="text-left hover:underline">
            {children}
          </button>
        )}
      </div>
    </li>
  );
}

function TraceRow({
  ir,
  entry,
  startAt,
  titles,
  overrides,
  onForce,
  onSelectNode,
}: {
  ir: WorkflowIR;
  entry: SimulatorTraceEntry;
  startAt: number;
  titles: Map<string, string>;
  overrides: Overrides;
  onForce: (nodeId: string, value: string) => void;
  onSelectNode: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const at = offsetLabel(entry.at - startAt);
  switch (entry.kind) {
    case 'entered':
      return (
        <Row at={at}>
          <span className="font-medium text-primary">{t('testRun.entered')}</span>
        </Row>
      );
    case 'node': {
      const node = findNode(ir, entry.nodeId);
      /* Messages, decisions and actions say what happened on rows of their own. */
      if (node === undefined || node.type === 'message' || node.type === 'action') return null;
      if (['branch', 'filter', 'wait_until', 'cohort', 'random_delay'].includes(node.type))
        return null;
      return (
        <Row at={at} onClick={() => onSelectNode(entry.nodeId)}>
          <span className="text-secondary">{titles.get(entry.nodeId) ?? entry.nodeId}</span>
        </Row>
      );
    }
    case 'decision': {
      const node = findNode(ir, entry.nodeId);
      if (node === undefined) return null;
      const options = choices(node, t);
      let went: string;
      if (node.type === 'random_delay')
        went = t('testRun.drew', { wait: offsetLabel(Number(entry.value)) });
      else
        went =
          options.find((option) => option.value === encode(entry.value))?.label ??
          String(entry.value);
      const forced = Object.hasOwn(overrides, entry.nodeId);
      return (
        <Row at={at}>
          <button
            type="button"
            onClick={() => onSelectNode(entry.nodeId)}
            className="block max-w-full truncate text-left text-secondary hover:underline"
          >
            {titles.get(entry.nodeId) ?? entry.nodeId}
          </button>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-medium text-primary">→ {went}</span>
            {forced && <Badge tone="amber">{t('testRun.forced')}</Badge>}
          </div>
          {options.length > 0 && (
            <Select
              size="xs"
              className="mt-1.5 w-full"
              aria-label={t('testRun.goOther')}
              value={forced ? encode(overrides[entry.nodeId]) : ''}
              options={[
                { value: '', label: t('testRun.asIs') },
                ...options.map((option) => ({
                  value: option.value,
                  label: t('testRun.goTo', { to: option.label }),
                })),
              ]}
              onChange={(value) => onForce(entry.nodeId, value)}
            />
          )}
        </Row>
      );
    }
    case 'message': {
      const { message } = entry;
      return (
        <Row at={at}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-primary">
                {t('testRun.sent', { channel: message.channel })}{' '}
                <code className="font-mono">{message.template}</code>
              </p>
              {message.recipient !== undefined && message.channel !== 'push' && (
                <p className="truncate text-muted">
                  {t('testRun.wouldGo', { to: message.recipient })}
                </p>
              )}
            </div>
            {CHANNELS.includes(message.channel) && (
              <TestSendButton
                channel={message.channel as TemplateChannel}
                templateKey={message.template}
                props={message.props}
              />
            )}
          </div>
        </Row>
      );
    }
    case 'skipped':
      return (
        <Row at={at}>
          <p className="text-muted">
            {t('testRun.skipped', { channel: entry.channel })}{' '}
            <code className="font-mono">{entry.template}</code>
            {' · '}
            {t(`testRun.skip.${entry.reason}`)}
          </p>
        </Row>
      );
    case 'action':
      return (
        <Row at={at}>
          <p className="flex items-center gap-1.5 text-secondary">
            <SquareFunction className="size-3.5" strokeWidth={2} aria-hidden />
            <code className="font-mono">{entry.action}</code>
            <Badge>{t('testRun.mocked')}</Badge>
          </p>
          <p className="mt-0.5 truncate font-mono text-muted">{JSON.stringify(entry.args)}</p>
        </Row>
      );
    case 'emitted':
      return (
        <Row at={at}>
          <p className="text-secondary">
            {t('testRun.emitted')} <code className="font-mono">{entry.event}</code>
          </p>
        </Row>
      );
  }
}

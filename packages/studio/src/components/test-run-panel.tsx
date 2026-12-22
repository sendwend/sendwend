import type { TFunction } from 'i18next';
import {
  Check,
  ChevronsRight,
  CircleAlert,
  Crosshair,
  FlaskConical,
  LoaderCircle,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  SquareFunction,
  StepForward,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import type { ConditionExplanation, SimulatorTraceEntry } from 'sendwend/testing';
import type { TestRunPerson, TestRunResult } from '../server/test-run';
import { cn } from '../utils/cn';
import type { TemplateChannel } from '../utils/template-content';
import { Badge, type BadgeTone } from './badge';
import { Button } from './button';
import { ConditionLine } from './condition';
import { superellipse } from './corner-shape';
import { Input } from './input';
import { layout } from './layout';
import { Select } from './select';
import { findNode } from './template-refs';
import {
  DECIDES,
  type OverrideValue,
  type Overrides,
  RECIPIENT_KEY,
  type TestRun,
  choices,
  offsetLabel,
  stepNode,
} from './test-run-state';
import { TestSendButton } from './test-send';
import { Textarea } from './textarea';

/**
 * A workflow's test run, in one panel and one line, as PostHog's workflow test goes: find the
 * person (their profile and trigger event come back filled in), start, then walk the run a step at
 * a time while the canvas follows, or show it to the end. The dev server runs the journey in
 * memory on a virtual clock (server/test-run.ts) and nothing is written or sent. A decision says
 * why it went its way, and can be sent the other way for this run only, on its own step. Each
 * message the run produced can be really sent to a test address, carrying the props it resolved.
 */

const OUTCOME_TONE: Record<string, BadgeTone> = {
  completed: 'green',
  goal: 'accent',
  exited: 'gray',
  exit_when: 'amber',
};

const CHANNELS: readonly string[] = ['email', 'push', 'slack', 'discord'];

/** Where a real test send goes, said on its button: a test send is not part of the simulation. */
export function realSendLabel(channel: string, t: TFunction): string {
  if (channel === 'email') {
    const to = typeof localStorage === 'undefined' ? null : localStorage.getItem(RECIPIENT_KEY);
    return to === null || to === ''
      ? t('testRun.realSend.emailAny')
      : t('testRun.realSend.email', { to });
  }
  if (channel === 'slack') return t('testRun.realSend.channel', { service: 'Slack' });
  if (channel === 'discord') return t('testRun.realSend.channel', { service: 'Discord' });
  return t('testRun.realSend.push');
}

function choiceLabel(node: NodeIR, value: OverrideValue, t: TFunction): string {
  return choices(node, t).find((choice) => choice.value === value)?.label ?? String(value);
}

/** What a decision came to, in words: the case, the arm, met or timed out, the drawn wait. */
function wentLabel(node: NodeIR, value: OverrideValue, t: TFunction): string {
  if (node.type === 'random_delay') return t('testRun.drew', { wait: offsetLabel(Number(value)) });
  return choiceLabel(node, value, t);
}

export interface TestRunPanelProps {
  ir: WorkflowIR;
  testRun: TestRun;
  /** The node picked on the canvas: its step is marked and scrolled to. */
  selectedId: string | undefined;
  onClose: () => void;
  /** Select a node on the canvas and bring it into view. */
  onLocate: (nodeId: string) => void;
}

function StepHeading({ n, children }: { n: number; children: ReactNode }) {
  return (
    <h3 className="mb-2 flex items-center gap-2 text-xs font-semibold text-primary">
      <span className="flex size-4 items-center justify-center rounded-full bg-primary text-[10px] text-card">
        {n}
      </span>
      {children}
    </h3>
  );
}

export function TestRunPanel({ ir, testRun, selectedId, onClose, onLocate }: TestRunPanelProps) {
  const { t } = useTranslation();
  const ids = useId();
  const { form, setForm, formError, finding, found, query, result, overrides } = testRun;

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
      {/* Outside the scroller: what the run does and does not do stays in sight. */}
      <div className="flex shrink-0 items-start gap-2 border-y border-border bg-hover px-4 py-2 text-xs text-secondary">
        <ShieldCheck className="mt-px size-3.5 shrink-0 text-muted" strokeWidth={2} aria-hidden />
        <p>
          <span className="font-semibold text-primary">{t('testRun.simTitle')}</span>{' '}
          {t('testRun.simNote')}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-4">
        {/* 1. Who: find them, and what they start with comes back filled in. */}
        <section>
          <StepHeading n={1}>{t('testRun.stepWho')}</StepHeading>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              finding.mutate(form.who.trim());
            }}
          >
            <Input
              id={`${ids}-who`}
              size="sm"
              className="min-w-0 flex-1"
              aria-label={t('testRun.who')}
              value={form.who}
              placeholder={t('testRun.whoPlaceholder')}
              onChange={(event) => setForm({ ...form, who: event.target.value })}
            />
            <Button type="submit" size="sm" variant="outline" className="shrink-0 gap-1.5">
              {finding.isPending ? (
                <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
              ) : (
                <Search size={14} strokeWidth={2} aria-hidden />
              )}
              {t('testRun.find')}
            </Button>
          </form>
          {finding.isError && (
            <p role="alert" className="mt-2 text-xs wrap-anywhere text-red-600 dark:text-red-400">
              {finding.error.message}
            </p>
          )}
          {found === undefined ? (
            <p className="mt-2 text-xs text-muted">{t('testRun.findHint')}</p>
          ) : (
            <>
              <PersonCard person={found.person} asked={form.who.trim()} />
              {Object.keys(overrides).length > 0 && (
                <ForcedList ir={ir} testRun={testRun} titles={titles} onLocate={onLocate} />
              )}
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer text-secondary">
                  {trigger.type === 'event'
                    ? t('testRun.startData', { event: trigger.event })
                    : t('testRun.startDataProfile')}
                </summary>
                <div className="mt-2 flex flex-col gap-2">
                  <label htmlFor={`${ids}-profile`} className="font-medium text-secondary">
                    profile
                  </label>
                  <Textarea
                    id={`${ids}-profile`}
                    size="sm"
                    rows={6}
                    className="font-mono text-xs"
                    value={form.profile}
                    onChange={(event) => setForm({ ...form, profile: event.target.value })}
                  />
                  {trigger.type === 'event' && (
                    <>
                      <label htmlFor={`${ids}-payload`} className="font-medium text-secondary">
                        {t('testRun.payload', { event: trigger.event })}
                      </label>
                      <Textarea
                        id={`${ids}-payload`}
                        size="sm"
                        rows={4}
                        className="font-mono text-xs"
                        value={form.payload}
                        onChange={(event) => setForm({ ...form, payload: event.target.value })}
                      />
                    </>
                  )}
                  <p className="text-muted">{t('testRun.startDataNote')}</p>
                </div>
              </details>
              {formError !== undefined && (
                <p role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
                  {formError}
                </p>
              )}
              <Button
                size="sm"
                variant="accent"
                className="mt-3 gap-2"
                onClick={() => testRun.submit()}
              >
                {query.isFetching ? (
                  <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
                ) : (
                  <Play size={14} strokeWidth={2} aria-hidden />
                )}
                {result === undefined ? t('testRun.start') : t('testRun.restart')}
              </Button>
            </>
          )}
        </section>

        {testRun.dropped > 0 && (
          <p
            role="status"
            className="mt-3 rounded-lg bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200"
          >
            {t('testRun.droppedForced', { count: testRun.dropped })}
          </p>
        )}

        {query.isError && (
          <div role="alert" className="mt-4 text-xs wrap-anywhere text-red-600 dark:text-red-400">
            {query.error.message}
          </div>
        )}

        {/* 2. The run, walked a step at a time. */}
        {result !== undefined && (
          <section className="mt-5 border-t border-border pt-4">
            <StepHeading n={2}>{t('testRun.stepRun')}</StepHeading>
            <RunSteps
              ir={ir}
              testRun={testRun}
              result={result}
              titles={titles}
              selectedId={selectedId}
              onLocate={onLocate}
            />
          </section>
        )}
      </div>
      {result !== undefined && <WalkControls testRun={testRun} result={result} />}
    </aside>
  );
}

/** Who the Find step found, or that it found no one and a made-up person stands in. */
function PersonCard({ person, asked }: { person: TestRunPerson; asked: string }) {
  const { t } = useTranslation();
  const facts = [
    ...(person.devices > 0 ? [t('testRun.devices', { count: person.devices })] : []),
    ...(person.events > 0 ? [t('testRun.history', { count: person.events })] : []),
    ...(person.optedOut.length > 0
      ? [t('testRun.optedOut', { list: person.optedOut.join(', ') })]
      : []),
  ];
  return (
    <div
      className={cn(
        'mt-2 rounded-xl border p-3 text-xs',
        person.found
          ? 'border-border'
          : 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40'
      )}
    >
      <p className="flex items-center gap-2">
        <span className="min-w-0 flex-1 font-semibold wrap-anywhere text-primary">
          {person.email ?? person.id}
        </span>
        <Badge tone={person.found ? 'green' : 'amber'}>
          {person.found ? t('testRun.found') : t('testRun.madeUp')}
        </Badge>
      </p>
      {!person.found && (
        <p className="mt-1 text-amber-900 dark:text-amber-200">
          {asked === '' ? t('testRun.madeUpNote') : t('testRun.notFound', { who: asked })}
        </p>
      )}
      {facts.length > 0 && <p className="mt-1 text-secondary">{facts.join(' · ')}</p>}
      {person.dropped !== undefined && person.dropped.length > 0 && (
        <p className="mt-1 text-muted">
          {t('testRun.dropped', { list: person.dropped.join(', ') })}
        </p>
      )}
    </div>
  );
}

/**
 * Every forced choice, in one place: one the run never reached is otherwise nowhere to be seen,
 * yet it still steers the next run that gets there.
 */
function ForcedList({
  ir,
  testRun,
  titles,
  onLocate,
}: {
  ir: WorkflowIR;
  testRun: TestRun;
  titles: Map<string, string>;
  onLocate: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const entries = Object.entries(testRun.overrides);
  return (
    <section
      aria-label={t('testRun.forcedCount', { count: entries.length })}
      className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-800 dark:bg-amber-950/40"
    >
      <div className="flex items-center gap-2">
        <span className="flex-1 font-semibold text-amber-900 dark:text-amber-200">
          {t('testRun.forcedCount', { count: entries.length })}
        </span>
        <button
          type="button"
          className="flex items-center gap-1 font-medium text-amber-900 hover:underline dark:text-amber-200"
          onClick={() => testRun.submit({}, true)}
        >
          <RotateCcw className="size-3" strokeWidth={2} aria-hidden />
          {t('testRun.restoreAll')}
        </button>
      </div>
      <ul className="mt-2 flex flex-col gap-1.5">
        {entries.map(([nodeId, value]) => {
          const node = findNode(ir, nodeId);
          const reached = testRun.result?.trace.some(
            (entry) => entry.kind === 'node' && entry.nodeId === nodeId
          );
          return (
            <li key={nodeId} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="wrap-anywhere text-primary">{titles.get(nodeId) ?? nodeId}</p>
                <p className="text-secondary">
                  → {node === undefined ? String(value) : choiceLabel(node, value, t)}
                  {reached === false && (
                    <span className="text-muted"> · {t('testRun.notReached')}</span>
                  )}
                </p>
              </div>
              <button
                type="button"
                className="shrink-0 text-secondary hover:text-primary hover:underline"
                onClick={() => onLocate(nodeId)}
              >
                {t('testRun.locate')}
              </button>
              <button
                type="button"
                className="shrink-0 text-secondary hover:text-primary hover:underline"
                onClick={() => testRun.force(nodeId, undefined)}
              >
                {t('testRun.restore')}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function RunSteps({
  ir,
  testRun,
  result,
  titles,
  selectedId,
  onLocate,
}: {
  ir: WorkflowIR;
  testRun: TestRun;
  result: TestRunResult;
  titles: Map<string, string>;
  selectedId: string | undefined;
  onLocate: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const { steps, shown, atEnd } = testRun;
  const visible = steps.slice(0, shown);
  const current = visible.at(-1);

  return (
    <>
      <ol className="flex flex-col">
        {visible.map((index) => {
          const entry = result.trace[index] as SimulatorTraceEntry | undefined;
          if (entry === undefined) return null;
          const nodeId = stepNode(entry);
          return (
            <TraceRow
              /* A trace has no ids of its own and is redrawn whole on every run. */
              key={index}
              ir={ir}
              entry={entry}
              startAt={result.startAt}
              titles={titles}
              overrides={testRun.overrides}
              current={!atEnd && index === current}
              selected={nodeId !== undefined && nodeId === selectedId}
              revision={testRun.query.dataUpdatedAt}
              onLocate={onLocate}
              onForce={testRun.force}
            />
          );
        })}
        {atEnd && result.ok && (
          <Row
            at={offsetLabel(result.finalNow - result.startAt)}
            tone="end"
            title={t('testRun.ended', {
              how: t(`testRun.outcome.${result.outcome.status}` as 'testRun.outcome.completed'),
            })}
          >
            {result.outcome.reason !== undefined && (
              <p className="mt-0.5 text-secondary">{result.outcome.reason}</p>
            )}
          </Row>
        )}
      </ol>

      {atEnd && !result.ok && (
        <div
          role="alert"
          className="mt-1 flex gap-2 rounded-xl bg-red-50 p-3 text-xs text-red-700 dark:bg-red-950 dark:text-red-300"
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
    </>
  );
}

/** The walk's controls: outside the scroller, so they sit at the panel's foot however long the run. */
function WalkControls({ testRun, result }: { testRun: TestRun; result: TestRunResult }) {
  const { t } = useTranslation();
  const { steps, shown, atEnd } = testRun;
  return (
    <div className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-4 py-2.5">
      {atEnd ? (
        <Badge tone={result.ok ? (OUTCOME_TONE[result.outcome.status] ?? 'gray') : 'red'}>
          {result.ok
            ? t(`testRun.outcome.${result.outcome.status}` as 'testRun.outcome.completed')
            : t('testRun.failed')}
        </Badge>
      ) : (
        <>
          <span className="mr-auto shrink-0 text-xs whitespace-nowrap text-muted tabular-nums">
            {shown} / {steps.length}
          </span>
          <Button
            size="sm"
            variant="accent"
            className="shrink-0 gap-1.5 whitespace-nowrap"
            onClick={testRun.next}
          >
            <StepForward size={14} strokeWidth={2} aria-hidden />
            {t('testRun.next')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="shrink-0 gap-1.5 whitespace-nowrap"
            onClick={testRun.toEnd}
          >
            <ChevronsRight size={14} strokeWidth={2} aria-hidden />
            {t('testRun.toEnd')}
          </Button>
        </>
      )}
    </div>
  );
}

type RowTone = 'step' | 'skipped' | 'end';

/**
 * One step of the run: its full name (it wraps, never cut) with the time at its right, then
 * what came of it. A step on the canvas is a button that brings its node into view.
 */
function Row({
  at,
  tone = 'step',
  title,
  current = false,
  selected = false,
  revision = 0,
  onLocate,
  children,
}: {
  at: string;
  tone?: RowTone;
  title: ReactNode;
  current?: boolean;
  selected?: boolean;
  /** Changes with each new run: the step in view is brought back into view after a rerun. */
  revision?: number;
  onLocate?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (current || selected) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [current, selected, revision]);
  const heading = cn(
    'font-medium wrap-anywhere',
    tone === 'skipped' ? 'text-secondary' : 'text-primary'
  );
  return (
    <li ref={ref} aria-current={current ? 'step' : undefined} className="text-xs">
      <div className="relative ml-1 min-w-0 border-l border-border pb-2 pl-3">
        <span
          aria-hidden
          className={cn(
            'absolute top-2.5 -left-[4.5px] size-2 rounded-full',
            tone === 'skipped'
              ? 'border border-muted bg-card'
              : tone === 'end'
                ? 'bg-primary'
                : 'bg-[var(--color-accent-text)]'
          )}
        />
        <div
          className={cn(
            'rounded-lg px-2 py-1.5',
            /* Muted words stay legible on the lit step's tint in the dark theme. */
            current && 'bg-[var(--color-accent-badge)] dark:[&_.text-muted]:text-secondary',
            selected && !current && 'bg-hover ring-1 ring-border'
          )}
        >
          {/* The name first and whole; the time after it, on its first line. */}
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              {onLocate === undefined ? (
                <p className={heading}>{title}</p>
              ) : (
                <button
                  type="button"
                  onClick={onLocate}
                  className={cn(
                    'group flex max-w-full items-start gap-1 text-left hover:underline',
                    heading
                  )}
                >
                  <span className="min-w-0">{title}</span>
                  <Crosshair
                    className="mt-px size-3 shrink-0 text-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                    strokeWidth={2}
                    aria-hidden
                  />
                </button>
              )}
            </div>
            <span className="shrink-0 font-medium whitespace-nowrap text-muted tabular-nums">
              {at}
            </span>
          </div>
          {children}
        </div>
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
  current,
  selected,
  revision,
  onLocate,
  onForce,
}: {
  ir: WorkflowIR;
  entry: SimulatorTraceEntry;
  startAt: number;
  titles: Map<string, string>;
  overrides: Overrides;
  current: boolean;
  selected: boolean;
  revision: number;
  onLocate: (nodeId: string) => void;
  onForce: (nodeId: string, value: OverrideValue | undefined) => void;
}) {
  const { t } = useTranslation();
  const at = offsetLabel(entry.at - startAt);
  const title = (nodeId: string) => titles.get(nodeId) ?? nodeId;
  const marks = { current, selected, revision };
  switch (entry.kind) {
    case 'entered':
      return <Row at={at} title={t('testRun.entered')} {...marks} />;
    case 'node':
      return (
        <Row
          at={at}
          title={title(entry.nodeId)}
          onLocate={() => onLocate(entry.nodeId)}
          {...marks}
        />
      );
    case 'decision': {
      const node = findNode(ir, entry.nodeId);
      if (node === undefined) return null;
      const forced = Object.hasOwn(overrides, entry.nodeId);
      return (
        <Row at={at} title={title(entry.nodeId)} onLocate={() => onLocate(entry.nodeId)} {...marks}>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-primary">→ {wentLabel(node, entry.value, t)}</span>
            {node.type !== 'random_delay' && <DecidedBy forced={forced} />}
          </p>
          <Reason node={node} entry={entry} forced={forced} />
          {DECIDES.has(node.type) && (
            <Switch
              node={node}
              forced={forced ? overrides[entry.nodeId] : undefined}
              onForce={(value) => onForce(entry.nodeId, value)}
            />
          )}
        </Row>
      );
    }
    case 'message': {
      const { message } = entry;
      return (
        <Row
          at={at}
          title={t('testRun.wouldSend', { channel: message.channel, template: message.template })}
          onLocate={() => onLocate(entry.nodeId)}
          {...marks}
        >
          {message.recipient !== undefined && message.channel !== 'push' && (
            <p className="mt-0.5 wrap-anywhere text-secondary">
              {t('testRun.wouldGo', { to: message.recipient })}
            </p>
          )}
          {/* Its own line: the name above stays whole, and the button says it really sends. */}
          {CHANNELS.includes(message.channel) && (
            <div className="mt-1.5">
              <TestSendButton
                channel={message.channel as TemplateChannel}
                templateKey={message.template}
                props={message.props}
                label={realSendLabel(message.channel, t)}
              />
            </div>
          )}
        </Row>
      );
    }
    case 'skipped':
      return (
        <Row
          at={at}
          tone="skipped"
          title={t('testRun.skipped', { channel: entry.channel, template: entry.template })}
          onLocate={() => onLocate(entry.nodeId)}
          {...marks}
        >
          <p className="mt-0.5 text-secondary">
            {t('testRun.because', { reason: t(`testRun.skip.${entry.reason}`) })}
          </p>
        </Row>
      );
    case 'action':
      return (
        <Row
          at={at}
          title={
            <span className="inline-flex items-center gap-1.5">
              <SquareFunction className="size-3.5" strokeWidth={2} aria-hidden />
              <code className="font-mono">{entry.action}</code>
            </span>
          }
          onLocate={() => onLocate(entry.nodeId)}
          {...marks}
        >
          <p className="mt-0.5">
            <Badge>{t('testRun.mocked')}</Badge>
          </p>
          <p className="mt-0.5 font-mono wrap-anywhere text-muted">{JSON.stringify(entry.args)}</p>
        </Row>
      );
    case 'emitted':
      return <Row at={at} title={t('testRun.emitted', { event: entry.event })} {...marks} />;
  }
}

/** Whether a decision came from the person's data or was forced for this run. */
function DecidedBy({ forced }: { forced: boolean }) {
  const { t } = useTranslation();
  return forced ? (
    <Badge tone="amber">{t('testRun.forced')}</Badge>
  ) : (
    <span className="text-muted">{t('testRun.byData')}</span>
  );
}

/** Why a decision went its way, in one line, with the conditions it weighed a click away. */
function Reason({
  node,
  entry,
  forced,
}: {
  node: NodeIR;
  entry: Extract<SimulatorTraceEntry, { kind: 'decision' }>;
  forced: boolean;
}) {
  const { t } = useTranslation();
  const byData = naturalChoice(node, entry.explain);
  let line: string | undefined;
  if (forced && byData !== undefined)
    line = t('testRun.reason.forced', { to: choiceLabel(node, byData, t) });
  else if (node.type === 'branch' && byData !== undefined)
    line =
      byData === -1
        ? t('testRun.reason.none')
        : t('testRun.reason.matched', { case: choiceLabel(node, byData, t) });
  else if (node.type === 'filter' && byData !== undefined)
    line = byData ? t('testRun.reason.kept') : t('testRun.reason.dropped');
  if (line === undefined && entry.explain === undefined) return null;
  return (
    <div className="mt-0.5">
      {line !== undefined && <p className="text-secondary">{line}</p>}
      {entry.explain !== undefined && (
        <details className="mt-0.5">
          <summary className="cursor-pointer text-muted hover:text-secondary">
            {t('testRun.why')}
          </summary>
          <Explanation node={node} explain={entry.explain} />
        </details>
      )}
    </div>
  );
}

/** Send a decision another way, on its own step: for this simulation only. */
function Switch({
  node,
  forced,
  onForce,
}: {
  node: NodeIR;
  forced: OverrideValue | undefined;
  onForce: (value: OverrideValue | undefined) => void;
}) {
  const { t } = useTranslation();
  const options = choices(node, t);
  return (
    <div className="mt-1.5 flex flex-col gap-1">
      <Select
        size="xs"
        className="w-full"
        aria-label={t('testRun.goOther')}
        value={forced === undefined ? '' : JSON.stringify(forced)}
        options={[
          { value: '', label: t('testRun.asIs') },
          ...options.map((choice) => ({
            value: JSON.stringify(choice.value),
            label: t('testRun.goTo', { to: choice.label }),
          })),
        ]}
        onChange={(value) =>
          onForce(value === '' ? undefined : (JSON.parse(value) as OverrideValue))
        }
      />
      <span className="text-muted">{t('testRun.onlyThisRun')}</span>
    </div>
  );
}

/** Where the data takes a branch or filter, from its explanation. */
function naturalChoice(
  node: NodeIR,
  explain: ConditionExplanation[] | undefined
): OverrideValue | undefined {
  if (explain === undefined) return undefined;
  if (node.type === 'branch') return explain.findIndex((part) => part.holds);
  if (node.type === 'filter') return explain[0]?.holds;
  return undefined;
}

/** Each condition the node weighed, with whether it held and the value it saw. */
function Explanation({ node, explain }: { node: NodeIR; explain: ConditionExplanation[] }) {
  const { t } = useTranslation();
  const firstHeld = node.type === 'branch' ? explain.findIndex((part) => part.holds) : -1;
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <p className="font-medium text-secondary">{t('testRun.why')}</p>
      {explain.map((part, index) => (
        <div
          key={index}
          className={cn(
            'rounded-lg bg-hover p-2',
            index === firstHeld && 'ring-1 ring-[var(--color-accent-text)]'
          )}
        >
          <p className="mb-1 flex items-start gap-2 font-medium text-primary">
            <span className="min-w-0 flex-1 wrap-anywhere">
              {node.type === 'branch' ? choiceLabel(node, index, t) : t('testRun.condition')}
            </span>
            <Holds holds={part.holds} />
          </p>
          <ExplainTree part={part} />
        </div>
      ))}
    </div>
  );
}

function Holds({ holds }: { holds: boolean }) {
  const { t } = useTranslation();
  return holds ? (
    <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-green-700 dark:text-green-400">
      <Check className="size-3" strokeWidth={3} aria-hidden />
      {t('testRun.holds')}
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-muted">
      <X className="size-3" strokeWidth={3} aria-hidden />
      {t('testRun.fails')}
    </span>
  );
}

function ExplainTree({ part }: { part: ConditionExplanation }) {
  const { t } = useTranslation();
  if (part.kind === 'leaf') {
    return (
      <div className="flex flex-col gap-0.5">
        <ConditionLine condition={part.condition} className="wrap-anywhere" />
        {'actual' in part && (
          <span className="text-muted">
            {t('testRun.actual', {
              value:
                part.actual === null || part.actual === undefined
                  ? t('testRun.empty')
                  : JSON.stringify(part.actual),
            })}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {part.kind === 'segment' && (
        <p className="text-secondary">{t('testRun.inSegment', { segment: part.segment })}</p>
      )}
      {part.kind !== 'segment' && (part.kind === 'not' || part.children.length > 1) && (
        <p className="text-muted">{t(`testRun.group.${part.kind}`)}</p>
      )}
      <ul className="flex flex-col gap-1 border-l border-border pl-2">
        {part.children.map((child, index) => (
          <li key={index} className="flex items-start gap-1.5">
            <span
              aria-label={child.holds ? t('testRun.holds') : t('testRun.fails')}
              className={cn(
                'mt-px font-semibold',
                child.holds ? 'text-green-700 dark:text-green-400' : 'text-muted'
              )}
            >
              {child.holds ? '✓' : '✗'}
            </span>
            <div className="min-w-0 flex-1">
              <ExplainTree part={child} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

import type { TFunction } from 'i18next';
import {
  Check,
  CircleAlert,
  Crosshair,
  FlaskConical,
  LoaderCircle,
  Play,
  RotateCcw,
  ShieldCheck,
  SquareFunction,
  X,
} from 'lucide-react';
import { type ReactNode, useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import type { ConditionExplanation, SimulatorTraceEntry } from 'sendwend/testing';
import type { TestRunResult } from '../server/test-run';
import { cn } from '../utils/cn';
import type { TemplateChannel } from '../utils/template-content';
import { Badge, type BadgeTone } from './badge';
import { Button } from './button';
import { ConditionLine } from './condition';
import { superellipse } from './corner-shape';
import { Input } from './input';
import { layout } from './layout';
import { findNode } from './template-refs';
import {
  DECIDES,
  type NodeRun,
  type OverrideValue,
  type Overrides,
  RECIPIENT_KEY,
  type TestRun,
  choices,
  offsetLabel,
} from './test-run-state';
import { TestSendButton } from './test-send';
import { Textarea } from './textarea';

/**
 * A workflow's test run: who walks it, then where they went. The dev server runs the journey in
 * memory on a virtual clock (server/test-run.ts) and nothing is written or sent. The panel is the
 * whole run at a glance; a decision is switched beside its node on the canvas (`NodeRunDetails`),
 * which reruns the journey with it forced, so each branch can be walked without finding a person
 * who takes it. Each message the run produced can be really sent to a test address, carrying the
 * props the run resolved.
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
  onClose: () => void;
  /** Select a node on the canvas and bring it into view. */
  onLocate: (nodeId: string) => void;
}

export function TestRunPanel({ ir, testRun, onClose, onLocate }: TestRunPanelProps) {
  const { t } = useTranslation();
  const ids = useId();
  const { form, setForm, formError, query, result, overrides, submit } = testRun;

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
              onChange={(event) => setForm({ ...form, who: event.target.value })}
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
              onChange={(event) => setForm({ ...form, profile: event.target.value })}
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
                onChange={(event) => setForm({ ...form, payload: event.target.value })}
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
          </div>
        </form>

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

        {Object.keys(overrides).length > 0 && (
          <ForcedList ir={ir} testRun={testRun} titles={titles} onLocate={onLocate} />
        )}

        {result !== undefined && (
          <RunResult
            ir={ir}
            result={result}
            titles={titles}
            overrides={overrides}
            onLocate={onLocate}
          />
        )}
      </div>
    </aside>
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
      className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs dark:border-amber-800 dark:bg-amber-950/40"
    >
      <div className="flex items-center gap-2">
        <span className="flex-1 font-semibold text-amber-900 dark:text-amber-200">
          {t('testRun.forcedCount', { count: entries.length })}
        </span>
        <button
          type="button"
          className="flex items-center gap-1 font-medium text-amber-900 hover:underline dark:text-amber-200"
          onClick={() => testRun.submit({})}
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

function RunResult({
  ir,
  result,
  titles,
  overrides,
  onLocate,
}: {
  ir: WorkflowIR;
  result: TestRunResult;
  titles: Map<string, string>;
  overrides: Overrides;
  onLocate: (nodeId: string) => void;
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
        <span className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere text-primary">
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
      {person.dropped !== undefined && person.dropped.length > 0 && (
        <p className="mt-1 text-xs text-muted">
          {t('testRun.dropped', { list: person.dropped.join(', ') })}
        </p>
      )}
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
            onLocate={onLocate}
          />
        ))}
        {result.ok && (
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

type RowTone = 'step' | 'skipped' | 'end';

/**
 * One step of the timeline: the time in its own column, then the step's full name (it wraps,
 * never cut), then what came of it. A step on the canvas is a button that brings its node into
 * view.
 */
function Row({
  at,
  tone = 'step',
  title,
  onLocate,
  children,
}: {
  at: string;
  tone?: RowTone;
  title: ReactNode;
  onLocate?: (() => void) | undefined;
  children?: ReactNode;
}) {
  return (
    <li className="relative grid grid-cols-[3rem_1fr] gap-x-3 pb-3 text-xs">
      <span className="pt-px text-right font-medium text-muted tabular-nums">{at}</span>
      <div className="relative min-w-0 border-l border-border pl-4">
        <span
          aria-hidden
          className={cn(
            'absolute top-1 -left-[4.5px] size-2 rounded-full',
            tone === 'skipped'
              ? 'border border-muted bg-card'
              : tone === 'end'
                ? 'bg-primary'
                : 'bg-[var(--color-accent-text)]'
          )}
        />
        {onLocate === undefined ? (
          <p
            className={cn(
              'font-medium wrap-anywhere',
              tone === 'skipped' ? 'text-secondary' : 'text-primary'
            )}
          >
            {title}
          </p>
        ) : (
          <button
            type="button"
            onClick={onLocate}
            className={cn(
              'group flex max-w-full items-start gap-1 text-left font-medium wrap-anywhere hover:underline',
              tone === 'skipped' ? 'text-secondary' : 'text-primary'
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
        {children}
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
  onLocate,
}: {
  ir: WorkflowIR;
  entry: SimulatorTraceEntry;
  startAt: number;
  titles: Map<string, string>;
  overrides: Overrides;
  onLocate: (nodeId: string) => void;
}) {
  const { t } = useTranslation();
  const at = offsetLabel(entry.at - startAt);
  const title = (nodeId: string) => titles.get(nodeId) ?? nodeId;
  switch (entry.kind) {
    case 'entered':
      return <Row at={at} title={t('testRun.entered')} />;
    case 'node': {
      const node = findNode(ir, entry.nodeId);
      /* Messages, decisions and actions say what happened on rows of their own. */
      if (node === undefined || node.type === 'message' || node.type === 'action') return null;
      if (DECIDES.has(node.type) || node.type === 'random_delay') return null;
      return <Row at={at} title={title(entry.nodeId)} onLocate={() => onLocate(entry.nodeId)} />;
    }
    case 'decision': {
      const node = findNode(ir, entry.nodeId);
      if (node === undefined) return null;
      return (
        <Row at={at} title={title(entry.nodeId)} onLocate={() => onLocate(entry.nodeId)}>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-primary">→ {wentLabel(node, entry.value, t)}</span>
            {node.type !== 'random_delay' && (
              <DecidedBy forced={Object.hasOwn(overrides, entry.nodeId)} />
            )}
          </p>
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
        >
          <p className="mt-0.5">
            <Badge>{t('testRun.mocked')}</Badge>
          </p>
          <p className="mt-0.5 font-mono wrap-anywhere text-muted">{JSON.stringify(entry.args)}</p>
        </Row>
      );
    case 'emitted':
      return <Row at={at} title={t('testRun.emitted', { event: entry.event })} />;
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

/* ------------------------------ Beside a node ------------------------------ */

/**
 * What a node did in the test run, inside its details on the canvas: whether the run got there,
 * what it decided and why, and the switch that sends it another way for this run only.
 */
export function NodeRunDetails({
  node,
  run,
  onForce,
}: {
  node: NodeIR;
  run: NodeRun;
  onForce: (value: OverrideValue | undefined) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const options = DECIDES.has(node.type) ? choices(node, t) : [];
  const { decision, message, skipped } = run;
  const forced = run.forced !== undefined;
  /* The explanation is of the data, whatever was forced: it says where the data goes. */
  const byData = naturalChoice(node, decision?.explain);

  return (
    <section
      className="mb-4 rounded-xl border border-border p-3 text-xs"
      aria-label={t('testRun.thisRun')}
    >
      <p className="flex items-center gap-2 font-semibold text-primary">
        <FlaskConical className="size-3.5 text-muted" strokeWidth={2} aria-hidden />
        <span className="flex-1">{t('testRun.thisRun')}</span>
        {run.at === undefined ? (
          <span className="font-normal text-muted">{t('testRun.notReached')}</span>
        ) : (
          <span className="font-normal text-secondary tabular-nums">
            {t('testRun.reachedAt', { at: run.at })}
          </span>
        )}
      </p>

      {decision !== undefined && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-semibold text-primary">→ {wentLabel(node, decision.value, t)}</span>
          {node.type !== 'random_delay' && <DecidedBy forced={decision.forced} />}
        </p>
      )}
      {decision?.explain !== undefined && <Explanation node={node} explain={decision.explain} />}
      {skipped !== undefined && (
        <p className="mt-2 text-secondary">
          {t('testRun.skipped', { channel: skipped.channel, template: skipped.template })}
          {' · '}
          {t(`testRun.skip.${skipped.reason}`)}
        </p>
      )}
      {message !== undefined && CHANNELS.includes(message.message.channel) && (
        <div className="mt-2">
          <p className="mb-1.5 text-secondary">
            {t('testRun.wouldSend', {
              channel: message.message.channel,
              template: message.message.template,
            })}
          </p>
          <TestSendButton
            channel={message.message.channel as TemplateChannel}
            templateKey={message.message.template}
            props={message.message.props}
            label={realSendLabel(message.message.channel, t)}
          />
        </div>
      )}

      {options.length > 0 && (
        <div
          role="group"
          aria-labelledby={`${ids}-choose`}
          className="mt-3 border-t border-border pt-3"
        >
          <p id={`${ids}-choose`} className="mb-1.5 font-medium text-secondary">
            {t('testRun.goOther')}
          </p>
          <div className="flex flex-col gap-1">
            <ChoiceButton active={!forced} onClick={() => onForce(undefined)}>
              {t('testRun.asIs')}
              {byData !== undefined && (
                <span className="text-muted">
                  {' · '}
                  {t('testRun.dataSays', { to: choiceLabel(node, byData, t) })}
                </span>
              )}
            </ChoiceButton>
            {options.map((choice) => (
              <ChoiceButton
                key={String(choice.value)}
                active={run.forced === choice.value}
                tone="forced"
                onClick={() => onForce(choice.value)}
              >
                {t('testRun.goTo', { to: choice.label })}
              </ChoiceButton>
            ))}
          </div>
          <p className="mt-2 text-muted">
            {t('testRun.forceNote')}
            {node.type === 'wait_until' && ` ${t('testRun.forceWaitNote')}`}
          </p>
        </div>
      )}
    </section>
  );
}

function ChoiceButton({
  active,
  tone = 'data',
  onClick,
  children,
}: {
  active: boolean;
  tone?: 'data' | 'forced';
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex items-start gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors',
        active
          ? tone === 'forced'
            ? 'border-amber-400 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-100'
            : 'border-[var(--color-accent-text)] bg-[var(--color-accent-badge)] text-primary'
          : 'border-border text-secondary hover:bg-hover hover:text-primary'
      )}
    >
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-3 shrink-0 items-center justify-center rounded-full border',
          active ? 'border-current' : 'border-muted'
        )}
      >
        {active && <span className="size-1.5 rounded-full bg-current" />}
      </span>
      <span className="min-w-0">{children}</span>
    </button>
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

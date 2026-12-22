import type { TFunction } from 'i18next';
import {
  Check,
  ChevronsRight,
  CircleAlert,
  Crosshair,
  LoaderCircle,
  Pause,
  SquareFunction,
  StepForward,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowIR } from 'sendwend';
import type { SimulatorTraceEntry } from 'sendwend/testing';
import type { TestRunResult } from '../../server/test-run';
import { cn } from '../../utils/cn';
import type { TemplateChannel } from '../../utils/template-content';
import { Badge, type BadgeTone } from '../badge';
import { Button } from '../button';
import { findNode } from '../template-refs';
import { storedRecipient } from '../test-recipient';
import { TestSendButton } from '../test-send';
import { DecisionSelect, Reason } from './decision';
import type { LiveSend } from './live-send';
import {
  DECIDES,
  type OverrideValue,
  type Overrides,
  naturalLabel,
  offsetLabel,
  stepNode,
  wentLabel,
} from './model';
import type { TestRun } from './use-test-run';

/**
 * The run, walked: a row per step on a timeline, each saying what came of it, and the controls
 * that walk it at the panel's foot.
 */

const OUTCOME_TONE: Record<string, BadgeTone> = {
  completed: 'green',
  goal: 'accent',
  exited: 'gray',
  exit_when: 'amber',
};

/** The channels a template's Send test covers, and so a step's Really send. */
const CHANNELS: readonly string[] = ['email', 'push', 'slack', 'discord'];

/** Where a real test send goes, said on its button: a test send is not part of the simulation. */
function realSendLabel(channel: string, t: TFunction): string {
  if (channel === 'email') {
    const to = storedRecipient();
    return to === '' ? t('testRun.realSend.emailAny') : t('testRun.realSend.email', { to });
  }
  if (channel === 'slack') return t('testRun.realSend.channel', { service: 'Slack' });
  if (channel === 'discord') return t('testRun.realSend.channel', { service: 'Discord' });
  return t('testRun.realSend.push');
}

export function RunSteps({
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
              send={testRun.sends[index]}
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
export function WalkControls({ testRun, result }: { testRun: TestRun; result: TestRunResult }) {
  const { t } = useTranslation();
  const { steps, shown, atEnd, playing, live } = testRun;
  const button = 'shrink-0 gap-1.5 whitespace-nowrap';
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
          {playing ? (
            <>
              <Button size="sm" variant="accent" className={button} onClick={testRun.pause}>
                <Pause size={14} strokeWidth={2} aria-hidden />
                {t('testRun.pause')}
              </Button>
              {!live && (
                <Button size="sm" variant="outline" className={button} onClick={testRun.skip}>
                  <ChevronsRight size={14} strokeWidth={2} aria-hidden />
                  {t('testRun.skipToEnd')}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button
                size="sm"
                variant="accent"
                className={button}
                disabled={testRun.sending}
                onClick={testRun.next}
              >
                <StepForward size={14} strokeWidth={2} aria-hidden />
                {t('testRun.next')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className={button}
                disabled={testRun.sending}
                onClick={testRun.play}
              >
                <ChevronsRight size={14} strokeWidth={2} aria-hidden />
                {t('testRun.toEnd')}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );
}

/** What became of a message sent for real, on its row. */
function LiveStatus({ send, channel }: { send: LiveSend; channel: string }) {
  const { t } = useTranslation();
  switch (send.state) {
    case 'sending':
      return (
        <p className="mt-1 flex items-center gap-1 text-muted">
          <LoaderCircle className="size-3 animate-spin" aria-hidden />
          {t('testRun.live.sending')}
        </p>
      );
    case 'sent':
      return (
        <p className="mt-1 flex items-center gap-1 font-medium text-green-700 dark:text-green-400">
          <Check className="size-3" strokeWidth={3} aria-hidden />
          {send.to === undefined
            ? t('testRun.live.sent')
            : t('testRun.live.sentTo', { to: send.to })}
        </p>
      );
    case 'failed':
      return (
        <p className="mt-1 wrap-anywhere text-red-600 dark:text-red-400">
          {t('testRun.live.failed', { reason: send.reason })}
        </p>
      );
    case 'notSetUp':
      return (
        <p className="mt-1 wrap-anywhere text-muted">
          {t(`testRun.live.notSetUp.${send.why}`, { channel })}
          {send.detail !== undefined && ` · ${send.detail}`}
        </p>
      );
  }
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
  send,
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
  /** This message sent for real, when the walk did. */
  send: LiveSend | undefined;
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
          {/* The dropdown is the result: what the data chose, or what was forced. */}
          {DECIDES.has(node.type) ? (
            <DecisionSelect
              node={node}
              forced={forced ? overrides[entry.nodeId] : undefined}
              natural={forced ? naturalLabel(node, entry, t) : wentLabel(node, entry.value, t)}
              onForce={(value) => onForce(entry.nodeId, value)}
            />
          ) : (
            <p className="mt-0.5 font-semibold text-primary">→ {wentLabel(node, entry.value, t)}</p>
          )}
          <Reason node={node} entry={entry} forced={forced} />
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
          {send !== undefined && <LiveStatus send={send} channel={message.channel} />}
          {/* Its own line: the name above stays whole, and the button says it really sends. */}
          {CHANNELS.includes(message.channel) && (
            <div className="mt-1.5">
              <TestSendButton
                channel={message.channel as TemplateChannel}
                templateKey={message.template}
                props={message.props}
                label={realSendLabel(message.channel, t)}
                inline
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

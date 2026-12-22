import {
  FlaskConical,
  LoaderCircle,
  Play,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { type ReactNode, useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowIR } from 'sendwend';
import type { TestRunPerson } from '../../server/test-run';
import { cn } from '../../utils/cn';
import { Badge } from '../badge';
import { Button } from '../button';
import { superellipse } from '../corner-shape';
import { Input } from '../input';
import { layout } from '../layout';
import { Switch } from '../switch';
import { findNode } from '../template-refs';
import { Textarea } from '../textarea';
import { choiceLabel } from './model';
import { RunSteps, WalkControls } from './steps';
import type { TestRun } from './use-test-run';

/**
 * A workflow's test run, in one panel, as PostHog's workflow test goes: find the person (their
 * profile and trigger event come back filled in), start, then walk the run a step at a time while
 * the canvas follows, or play it to the end. The run itself sends nothing; "Send for real" in the
 * header sends each message the walk reaches to the person tested. A decision says why it went
 * its way, and can be forced the other way on its own step.
 *
 * This file is the panel's frame and its first step; the run's steps are in steps.tsx, a
 * decision's switch and reasons in decision.tsx, and the state in use-test-run.ts.
 */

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
  const { query, result } = testRun;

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

  return (
    <aside
      className="flex max-h-full w-96 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_4px_12px_var(--color-card-shadow)]"
      style={superellipse}
      aria-label={t('testRun.title')}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border pr-2.5 pl-4">
        <FlaskConical className="size-4 text-muted" strokeWidth={2} aria-hidden />
        <span className="flex-1 text-sm font-semibold text-primary">{t('testRun.title')}</span>
        {testRun.result?.ok === true && <LiveToggle testRun={testRun} />}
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
      <div className="min-h-0 flex-1 overflow-auto px-4 pt-3 pb-4">
        <RunNotice testRun={testRun} />
        <FindStep ir={ir} testRun={testRun} titles={titles} onLocate={onLocate} />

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

/** Send for real: off unless asked for each time, as a run can be of a real person. */
function LiveToggle({ testRun }: { testRun: TestRun }) {
  const { t } = useTranslation();
  return (
    <label
      className={cn(
        'flex items-center gap-1.5 text-xs whitespace-nowrap',
        /* Once the note above the steps has scrolled away, this still says it is on. */
        testRun.live
          ? 'font-semibold text-amber-900 dark:text-amber-200'
          : 'font-medium text-secondary'
      )}
    >
      {t('testRun.liveToggle')}
      <Switch variant="accent" checked={testRun.live} onChange={testRun.setLive} />
    </label>
  );
}

/** What the run sends, or that it sends nothing, first: it scrolls away with the rest. */
function RunNotice({ testRun }: { testRun: TestRun }) {
  const { t } = useTranslation();
  return testRun.live ? (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
      <Send className="mt-px size-3.5 shrink-0" strokeWidth={2} aria-hidden />
      <p className="wrap-anywhere">
        <span className="font-semibold">{t('testRun.liveTitle')}</span>{' '}
        {testRun.liveTo === undefined
          ? t('testRun.liveNoteNobody')
          : t('testRun.liveNote', { who: testRun.liveTo })}
      </p>
    </div>
  ) : (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-border bg-hover px-3 py-2 text-xs text-secondary">
      <ShieldCheck className="mt-px size-3.5 shrink-0 text-muted" strokeWidth={2} aria-hidden />
      <p>
        <span className="font-semibold text-primary">{t('testRun.simTitle')}</span>{' '}
        {t('testRun.simNote')}
      </p>
    </div>
  );
}

/** 1. Who: find them, and what they start with comes back filled in, to read or change. */
function FindStep({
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
  const ids = useId();
  const { form, setForm, formError, finding, found, query, result, overrides } = testRun;
  const { trigger } = ir;
  return (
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
            className="mt-3 w-full gap-2"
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

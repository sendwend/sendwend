import { Link, type LinkProps } from '@tanstack/react-router';
import { CircleAlert, LayoutTemplate, type LucideIcon, Plug, Shapes, Workflow } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, buttonClass } from '../components/button';
import { Card } from '../components/card';
import { superellipse } from '../components/corner-shape';
import { EmptyState } from '../components/empty-state';
import {
  FirstWorkflow,
  LoadFailed,
  NoPeople,
  NoResults,
  NotConnected,
  NotFound,
} from '../components/illustration/spots';
import type { ResolvedStudioConfig, StatsSource } from '../config';
import { cn } from '../utils/cn';

/*
 * What a page says when it has nothing to show. Four cases that must never look alike: the stats
 * source does not answer this question (`MissingSource`, `SourceNotice`), it answered with nothing
 * (the page's own `EmptyState`), a search matched nothing (`NoMatches`), and it failed
 * (`LoadError`, `LoadFailure`). A failure stays where it happened, with a way to try again; what
 * the page knows from the code stays beside it.
 */

const DOCS = {
  quickstart: 'get-started/quickstart',
  workflows: 'concepts/workflows',
  segments: 'concepts/conditions-and-segments',
  templates: 'concepts/templates-and-channels',
  stats: 'studio/configuration',
  importPeople: 'integrations/sending-events#queue-many',
} as const;

/** A page of the docs, in the Studio's language where the docs have it. */
function docsUrl(page: keyof typeof DOCS, language: string): string {
  const url = new URL(`https://sendwend.com/docs/${DOCS[page]}`);
  if (language.startsWith('zh')) url.searchParams.set('lng', 'zh-CN');
  return url.href;
}

export function DocsLink({
  page,
  size = 'md',
  children,
}: {
  page: keyof typeof DOCS;
  size?: 'xs' | 'md';
  children: ReactNode;
}) {
  const { i18n } = useTranslation();
  return (
    <a
      href={docsUrl(page, i18n.language)}
      target="_blank"
      rel="noreferrer"
      className={buttonClass('outline', size)}
    >
      {children}
    </a>
  );
}

/** Text with its `code` set in mono: copy names functions and files, and each has to stand out. */
function Copy({ children }: { children: string }) {
  return children.split('`').map((part, index) =>
    index % 2 === 1 ? (
      // oxlint-disable-next-line react/no-array-index-key -- the pieces of one string never move
      <code key={index} className="font-mono text-[0.92em] font-medium text-primary">
        {part}
      </code>
    ) : (
      part
    )
  );
}

function Code({ children }: { children: string }) {
  return (
    <pre className="mt-2.5 overflow-x-auto rounded-lg border border-border bg-page px-3.5 py-3 text-left font-mono text-xs leading-relaxed text-secondary">
      {children}
    </pre>
  );
}

/** Numbered steps, read in order; one on its own goes without a number. */
function Steps({
  steps,
}: {
  steps: { title: string; text?: string; code?: string; note?: string }[];
}) {
  return (
    <ol className="mx-auto w-full max-w-xl space-y-5 text-left text-wrap [&_p]:text-wrap">
      {steps.map((step, index) => (
        <li
          key={step.title}
          className={cn(steps.length > 1 && 'grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5')}
        >
          {steps.length > 1 && (
            <span
              aria-hidden
              className="grid size-5 place-items-center rounded-md bg-selected text-xs font-semibold"
            >
              {index + 1}
            </span>
          )}
          <div className="min-w-0">
            <p className="text-sm font-semibold text-primary">{step.title}</p>
            {step.text !== undefined && (
              <p className="mt-0.5 text-sm text-secondary">
                <Copy>{step.text}</Copy>
              </p>
            )}
            {step.code !== undefined && <Code>{step.code}</Code>}
            {step.note !== undefined && (
              <p className="mt-2 text-xs text-secondary">
                <Copy>{step.note}</Copy>
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/**
 * The `postgresStats` the Studio has built in reads every view from this; no file to write. The
 * address is written out: a variable that is not set would reach the command as nothing.
 */
const CONNECT = `npx sendwend dev \\
  --database-url "postgres://user:password@host:5432/database"`;

/**
 * What gives a view its numbers. A project with no source yet starts with its database; one that
 * has a source of its own needs the function it left out, since the built-in one is then not used.
 */
function useHowTo(stats: StatsSource | undefined, functions: readonly (keyof StatsSource)[]) {
  const { t, i18n } = useTranslation();
  const names = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
    functions.map((name) => `\`${name}\``)
  );
  return {
    own: t('empty.ownSource', { names }),
    short: t(stats === undefined ? 'empty.connectOrAdd' : 'empty.addOwn', { names }),
    started: stats !== undefined,
  };
}

const IMPORT_PEOPLE = `await journeys.queue(
  users.map((user) => ({
    userId: user.id,
    profile: { email: user.email, name: user.name },
  }))
);`;

/** The step that brings people in: how a profile gets to the engine, many at a time. */
function useImportStep() {
  const { t } = useTranslation();
  return {
    title: t('empty.importPeople.title'),
    text: t('empty.importPeople.text'),
    code: IMPORT_PEOPLE,
    note: t('empty.importPeople.note'),
  };
}

/** A whole view the stats source has no function for: how to connect one. */
export function MissingSource({
  stats,
  functions,
  title,
  withPeople = false,
}: {
  stats: StatsSource | undefined;
  /** What this view calls; a custom source has to define them. */
  functions: readonly (keyof StatsSource)[];
  title: string;
  /** Also says how people get in, where the view lists them. */
  withPeople?: boolean;
}) {
  const { t } = useTranslation();
  const how = useHowTo(stats, functions);
  const bring = useImportStep();
  const connect = how.started
    ? { title, text: how.short }
    : { title, text: t('empty.postgres'), code: CONNECT, note: how.own };
  return (
    <EmptyState
      art={<NotConnected />}
      actions={
        <>
          <DocsLink page="stats">{t('empty.docs.stats')}</DocsLink>
          {withPeople && <DocsLink page="importPeople">{t('empty.docs.importPeople')}</DocsLink>}
        </>
      }
    >
      <Steps steps={withPeople ? [connect, bring] : [connect]} />
    </EmptyState>
  );
}

/** People's card when the source answered and there is no one: how to bring them in. */
export function ImportPeople() {
  const { t } = useTranslation();
  const bring = useImportStep();
  return (
    <EmptyState
      art={<NoPeople />}
      title={t('people.none.title')}
      actions={<DocsLink page="importPeople">{t('empty.docs.importPeople')}</DocsLink>}
    >
      <p className="mx-auto mb-6 max-w-md text-balance">
        <Copy>{t('people.none.text')}</Copy>
      </p>
      <Steps steps={[bring]} />
    </EmptyState>
  );
}

/** Over a list that still shows its definitions: the numbers beside them have no source. */
export function SourceNotice({
  stats,
  functions,
  title,
}: {
  stats: StatsSource | undefined;
  functions: readonly (keyof StatsSource)[];
  title: string;
}) {
  const { t } = useTranslation();
  const how = useHowTo(stats, functions);
  return (
    <div
      className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-secondary"
      style={superellipse}
    >
      <Plug className="size-4 shrink-0" strokeWidth={2} aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-medium text-primary">{title}</span> <Copy>{how.short}</Copy>
      </p>
      <DocsLink page="stats" size="xs">
        {t('empty.setUp')}
      </DocsLink>
    </div>
  );
}

/** A failed query, as far as these need to know one. */
interface Failed {
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Tries one failed query again; held while it does. */
export function Retry({
  query,
  size = 'xs',
}: {
  query: Omit<Failed, 'error'>;
  size?: 'xs' | 'md';
}) {
  const { t } = useTranslation();
  return (
    <Button
      size={size}
      variant="outline"
      disabled={query.isFetching}
      onClick={() => void query.refetch()}
    >
      {t(query.isFetching ? 'empty.retrying' : 'empty.retry')}
    </Button>
  );
}

/** One part of a page that failed, said in its place, and still there once the toast has gone. */
export function LoadError({
  title,
  query,
  className,
}: {
  title: string;
  query: Failed;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3.5 py-2.5 text-sm',
        'border-red-200 bg-red-50 text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-300',
        className
      )}
      style={superellipse}
    >
      <CircleAlert className="size-4 shrink-0" strokeWidth={2} aria-hidden />
      <p role="alert" className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-medium">{title}</span> {messageOf(query.error)}
      </p>
      <Retry query={query} />
    </div>
  );
}

/** A page that has nothing left to show without the answer that failed. */
export function LoadFailure({ title, query }: { title: string; query: Failed }) {
  return (
    <EmptyState
      art={<LoadFailed />}
      title={<span role="alert">{title}</span>}
      actions={<Retry query={query} size="md" />}
    >
      <span className="wrap-anywhere">{messageOf(query.error)}</span>
    </EmptyState>
  );
}

/** A search or a filter nothing matched, and the way back to the whole list. */
export function NoMatches({
  title,
  searched = true,
  filters = false,
  onClear,
}: {
  title: string;
  /** Something was typed, so its spelling may be why. */
  searched?: boolean;
  /** The page narrows by more than its search, and clearing undoes all of it. */
  filters?: boolean;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  return (
    <EmptyState
      art={<NoResults />}
      title={title}
      actions={
        <Button variant="outline" onClick={onClear}>
          {t(filters ? 'empty.clearAll' : 'empty.clear')}
        </Button>
      }
    >
      {searched ? t('empty.noMatchesHint') : undefined}
    </EmptyState>
  );
}

/** A page whose subject is not there, and the list it would have been in. */
export function Missing({
  title,
  children,
  to,
  back,
}: {
  title: string;
  children?: ReactNode;
  to: NonNullable<LinkProps['to']>;
  back: string;
}) {
  return (
    <div className="px-6 pt-2 pb-6">
      <EmptyState
        art={<NotFound />}
        title={title}
        actions={
          <Link to={to} className={buttonClass('outline', 'md')}>
            {back}
          </Link>
        }
      >
        {children}
      </EmptyState>
    </div>
  );
}

const DEFINE_WORKFLOW = `// src/workflows.ts
export const welcome = workflow({
  id: 'welcome',
  trigger: trigger.event(e.sign_up),
  reentry: { mode: 'never' },
}).email(email.welcome, { name: u.name });`;

const REGISTER_WORKFLOW = `// workflow.config.ts
export default defineConfig({
  contract,
  workflows: [welcome],
  templates,
});`;

/** A project with no workflows yet: how the first one is written, and what else is in place. */
export function FirstRun({ config }: { config: ResolvedStudioConfig }) {
  const { t } = useTranslation();
  const count = (value: number) => (value === 0 ? t('empty.noneYet') : value.toLocaleString());
  const templates = [config.emails, config.pushes, config.slacks, config.discords].reduce(
    (total, registry) => total + Object.keys(registry).length,
    0
  );
  const parts: { icon: LucideIcon; label: string; value: string }[] = [
    { icon: Workflow, label: t('nav.workflows'), value: count(0) },
    { icon: Shapes, label: t('nav.segments'), value: count(config.segments.length) },
    { icon: LayoutTemplate, label: t('nav.templates'), value: count(templates) },
    {
      icon: Plug,
      label: t('empty.statsSource'),
      value: t(config.stats === undefined ? 'empty.notConnected' : 'empty.connected'),
    },
  ];
  return (
    <div className="space-y-6">
      <div
        className="grid items-center gap-8 rounded-2xl border border-border bg-card px-6 py-8 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
        style={superellipse}
      >
        <FirstWorkflow className="mx-auto max-w-md" />
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">{t('empty.first.title')}</h2>
          <p className="mt-1 mb-5 text-sm text-secondary">{t('empty.first.text')}</p>
          <Steps
            steps={[
              { title: t('empty.first.define'), code: DEFINE_WORKFLOW },
              { title: t('empty.first.register'), code: REGISTER_WORKFLOW },
              { title: t('empty.first.save'), text: t('empty.first.saveText') },
            ]}
          />
          <div className="mt-6 flex flex-wrap gap-2">
            <DocsLink page="quickstart">{t('empty.docs.quickstart')}</DocsLink>
            <DocsLink page="workflows">{t('empty.docs.workflows')}</DocsLink>
          </div>
        </div>
      </div>
      <section>
        <h2 className="mb-3 text-sm font-semibold">{t('empty.project')}</h2>
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {parts.map(({ icon: Icon, label, value }) => (
            <li key={label}>
              <Card className="flex items-center gap-3 px-4 py-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-selected text-secondary">
                  <Icon className="size-4" strokeWidth={2} aria-hidden />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{label}</span>
                  <span className="block truncate text-xs text-secondary">{value}</span>
                </span>
              </Card>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

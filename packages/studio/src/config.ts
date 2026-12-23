import type {
  DiscordTemplate,
  EmailConfig,
  EmailTemplate,
  PushTemplate,
  SegmentIR,
  SlackTemplate,
  WorkflowIR,
} from 'sendwend';
import type {
  MessageDetail,
  MessageLogPage,
  MessageLogQuery,
  SearchAnswer,
  SearchKind,
} from './stats-types/messages';
import type {
  BroadcastAudience,
  BroadcastRunReport,
  DeliverabilityReport,
  LinkStat,
  MessageStat,
  MetricPoint,
  MetricsQuery,
  NodeStats,
  PerformanceReport,
  StatsRange,
  WorkflowReport,
} from './stats-types/metrics';
import type {
  DeviceOwner,
  PeoplePage,
  PeopleQuery,
  Person,
  ProfilePage,
  ProfileQuery,
  SegmentReport,
  SegmentStats,
  TimelineItem,
} from './stats-types/people';

/**
 * The studio's own types: the stats source it reads numbers from
 * (`workflow.stats.ts`, `defineStats`) and the shape the app receives from the
 * dev server. The project itself is `sendwend`'s `defineConfig({...})`
 * in workflow.config.ts — the studio reads it, it defines nothing of its own.
 */

export * from './stats-types/messages';
export * from './stats-types/metrics';
export * from './stats-types/people';

/**
 * Where runtime numbers come from. Without one the studio shows what the code
 * defines and says the numbers are not configured: it never makes any up.
 */
export interface StatsSource {
  /** Totals per workflow. */
  reports?: () => Promise<WorkflowReport[]> | WorkflowReport[];
  /** Event volume, latency and failures across the project (Home's Performance cards). */
  performance?: (
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<PerformanceReport> | PerformanceReport;
  /** Bounces, complaints, unsubscribes and the suppression list (Home's Deliverability cards). */
  deliverability?: (
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<DeliverabilityReport> | DeliverabilityReport;
  /** Size per segment. */
  segments?: () => Promise<SegmentReport[]> | SegmentReport[];
  /** One segment's numbers (its page): who can be reached, who is joining, how they respond. */
  segment?: (
    id: string,
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<SegmentStats> | SegmentStats;
  /** Search over the deployed definitions (the Workflows, Segments and Templates pages). */
  search?: (kind: SearchKind, text: string) => Promise<SearchAnswer> | SearchAnswer;
  /** Everyone the engine knows, a page at a time (the People page). */
  people?: (query: PeopleQuery) => Promise<PeoplePage> | PeoplePage;
  /** One person by user id (a person's page); null when there is no such person. */
  person?: (id: string) => Promise<Person | null> | Person | null;
  /** What happened to one person, newest first (a person's page). */
  timeline?: (id: string) => Promise<TimelineItem[]> | TimelineItem[];
  /** Every copy sent, newest first, a page at a time (the Messages page). */
  messageLog?: (query: MessageLogQuery) => Promise<MessageLogPage> | MessageLogPage;
  /** One copy and what it said, by id (a message's page); null when there is no such copy. */
  message?: (id: string) => Promise<MessageDetail | null> | MessageDetail | null;
  /** Who is in one segment right now, a page at a time. */
  profiles?: (segmentName: string, query: ProfileQuery) => Promise<ProfilePage> | ProfilePage;
  /**
   * How many people a launch of broadcast `id` would reach now, counted as the host's preview
   * counts them (its page's Audience card, and the `--confirm` its launch command carries).
   */
  broadcastAudience?: (id: string) => Promise<BroadcastAudience> | BroadcastAudience;
  /** One broadcast's launches, latest first (its page's Launches card). */
  broadcastRuns?: (id: string) => Promise<BroadcastRunReport[]> | BroadcastRunReport[];
  /** Users waiting on each node of one workflow (drives the canvas badges). */
  nodeStats?: (workflowName: string) => Promise<NodeStats> | NodeStats;
  /** Time series behind the Overview's chart cards, bucketed as asked. */
  metrics?: (workflowName: string, query: MetricsQuery) => Promise<MetricPoint[]> | MetricPoint[];
  /** Most-clicked destinations across the whole workflow, any order. */
  links?: (workflowName: string, query: StatsRange) => Promise<LinkStat[]> | LinkStat[];
  /** Per-send funnel, one row per message node. */
  messages?: (workflowName: string, query: StatsRange) => Promise<MessageStat[]> | MessageStat[];
  /**
   * Whoever has exactly this email or user id, with their push devices (a push template's test
   * send). Only the dev server calls it: the page is given a device's last characters, not its
   * token.
   */
  devices?: (emailOrId: string) => Promise<DeviceOwner[]> | DeviceOwner[];
}

/**
 * Identity helper for `workflow.stats.ts` — the studio's optional runtime
 * data source, kept apart from the project: the project describes what is
 * deployed, this is how the studio reads numbers about it. It runs on the
 * studio's dev server (Node), so it can query the project's database or API
 * with credentials from the environment; the page calls it over HTTP, and
 * every answer must be JSON.
 */
export function defineStats(stats: StatsSource): StatsSource {
  return stats;
}

/** Why the studio has nothing to show: the project failed to load, or to compile. */
export interface StudioError {
  /** `compile`: compileConfig refused it (the message names the workflow and node). */
  kind: 'load' | 'compile';
  message: string;
}

/**
 * What the app actually receives from the virtual config module. Everything
 * here is either compiled output (workflow and segment IR, from the same
 * `compileConfig` the Worker deploys) or preview-safe template data — the
 * project object itself never reaches the browser.
 */
export interface ResolvedStudioConfig {
  title?: string;
  /** Compiled workflows, keyed by workflow name (empty when `error` is set). */
  workflows: Record<string, WorkflowIR>;
  /** The project's email templates by id (empty if none). */
  emails: Record<string, EmailTemplate>;
  /** The project's push templates by id (empty if none). */
  pushes: Record<string, PushTemplate>;
  /** The project's Discord webhook templates by id (empty if none). */
  discords: Record<string, DiscordTemplate>;
  /** The project's Slack webhook templates by id (empty if none). */
  slacks: Record<string, SlackTemplate>;
  /** Compiled named segments. */
  segments: SegmentIR[];
  /** The config's `email`: the default unsubscribe link, and how opens and clicks are judged. */
  email: EmailConfig;
  /** Set when the project failed to load or compile; the shell shows it instead of the views. */
  error?: StudioError;
  stats?: StatsSource;
}

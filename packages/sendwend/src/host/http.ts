import * as z from 'zod/mini';
import type { JourneyConfig } from '../config';
import type { Contract } from '../contract';
import { PREVIEW_MESSAGE_ID } from '../email';
import type { EmailRenderer } from '../email-sender';
import type { BundleIR, ScalarIR } from '../ir';
import { type TrackingOptions, handleTracking, recordPushOpen } from '../reporting/tracking';
import {
  type BundleVersion,
  type JourneyStore,
  SchemaMismatchError,
  UserErasedError,
} from '../store/index';
import { TemplateValidationError } from '../templates';
import { isPushServiceEndpoint, subscriptionEndpoint } from '../webpush';
import { type Authorize, authorized } from './auth';
import { identityError, ingestBatch, isNonEmptyString, isPlainObject, parseBatch } from './batch';
import { broadcastStatus, cancelBroadcast, launchBroadcast, previewBroadcast } from './broadcasts';
import { journeyMode } from './channels';
import { type FeedbackRead, readResend, readSes, topicList } from './email-feedback';
import {
  BundleIntegrityError,
  EventPayloadTooLargeError,
  InFlightError,
  type SweepResult,
  deployBundle,
  forgetUser,
  getSubscriptions,
  getSubscriptionsByMessage,
  parseSubscriptionsPatch,
  registerDevice,
  removeDevice,
  setSubscriptions,
  setSubscriptionsByMessage,
  unbindDevice,
} from './ingest';
import type { JourneyEnv } from './platform';
import { changeSubscriptions, parseSubscriptionEntries } from './subscriptions';
import { type TransactionalParts, sendTransactional } from './transactional';

/**
 * The HTTP surface, as one route table: the bare ingest API (`handleRequest`) and the routes
 * the full host adds (`serve` with its parts — the bundle, previews, tracking, the sweep). A
 * route whose part is absent answers 404, so the two share the table, the bearer check, the
 * body validation and the error mapping.
 */

/**
 * How the ingest API applies a contract: 'enforce' refuses an invalid event or
 * patch with a 400 before anything is stored, woken or started; 'report' logs
 * the issues (event id, name, field paths — never the payload) and accepts it,
 * for checking real producers before turning enforcement on.
 */
export interface IngestValidation {
  contract?: Contract | undefined;
  mode?: 'enforce' | 'report' | undefined;
}

/** What the full host serves beyond the ingest API. A route whose part is absent answers 404. */
export interface HostParts {
  /** The bundle compiled into the code: `GET /bundle` shows it, `POST /bundle/deploy` makes it live. */
  bundle?: (() => BundleIR) | undefined;
  /** The code version serving this request, recorded as live by `POST /bundle/deploy`. */
  bundleVersion?: BundleVersion | undefined;
  /** The config the code serves: a deploy checks the templates pinned journeys still send against it. */
  config?: JourneyConfig | undefined;
  /** `GET /preview/:id?props=<JSON>`: the email templates, rendered. */
  preview?: { has(id: string): boolean; render: EmailRenderer } | undefined;
  /** `/t/*`, what recipients open (no bearer): served on a store that keeps reporting. */
  tracking?: TrackingOptions | undefined;
  /** `POST /segments/sweep`. */
  sweep?: (() => Promise<SweepResult>) | undefined;
  /**
   * `POST /messages/email` and `POST /messages/push`: the host's sender, observer and templates,
   * made when such a request arrives.
   */
  transactional?: (() => Omit<TransactionalParts, 'store'>) | undefined;
  /**
   * `POST /feedback/resend` and `POST /feedback/ses`, the email providers' bounce and complaint
   * reports: what the host does once a report stopped a user's email (wakes the waits reading
   * email reachability), and the fetch SNS certificates and confirmations go through.
   */
  feedback?:
    | {
        onSuppressed?: ((subject: string) => Promise<void>) | undefined;
        fetch?: typeof fetch | undefined;
      }
    | undefined;
}

export interface ServeContext {
  env: JourneyEnv;
  store: JourneyStore;
  validation?: IngestValidation | undefined;
  /**
   * The host's parts. Their presence is what makes this a deployed host rather than the bare
   * API: production then refuses to serve without `API_TOKEN` — unless the host authorizes
   * callers itself (`authorize`).
   */
  host?: HostParts | undefined;
  /** The host's own authorization for the API routes; the env's `API_TOKEN` bearer without one. */
  authorize?: Authorize<JourneyEnv> | undefined;
}

interface RouteContext {
  request: Request;
  url: URL;
  env: JourneyEnv;
  store: JourneyStore;
  validation: IngestValidation;
  host: HostParts;
}

interface Route {
  /** '*' takes every method (the tracking routes answer GET, HEAD and POST themselves). */
  method: 'GET' | 'POST' | 'PUT' | '*';
  path: string | RegExp | ((pathname: string) => boolean);
  /** `api`: the caller must be authorized (the host's `authorize`, or the bearer); `none`: public. */
  auth: 'none' | 'api';
  handle(ctx: RouteContext): Promise<Response>;
}

/** `?force=1` on a deploy route: deploy although it breaks in-flight journeys (see `DeployOptions`). */
const breaksInFlight = (url: URL): boolean => url.searchParams.get('force') === '1';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const notFound = () => json({ error: 'not found' }, 404);

/* --------------------------------- bodies ---------------------------------- */

/** The request body is not JSON: the caller's to fix (a 400), not a server fault. */
class InvalidJsonError extends Error {
  override readonly name = 'InvalidJsonError';
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    throw new InvalidJsonError('invalid JSON body', { cause: error });
  }
}

/**
 * Request bodies are untrusted JSON. They are read as unknown fields and
 * checked, never cast into the shape they are supposed to have: a cast only
 * silences the compiler, and what arrives here reaches SQL parameters.
 */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body = await readJson(request);
  return isPlainObject(body) ? body : {};
}

/**
 * The topics the engine knows: the deployed bundle's list (compiled from the contract), or the
 * contract's when the bare API runs without a host — never the caller's.
 */
function declaredTopics(ctx: Pick<RouteContext, 'host' | 'validation'>): readonly string[] {
  return ctx.host.bundle?.().subscriptions?.topics ?? ctx.validation.contract?.topics ?? [];
}

function safeDecodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/** The subject of a user the request names, made on first use: an opt-out set before they arrive holds. */
async function userSubject(store: JourneyStore, userId: string): Promise<string> {
  return (await store.resolveSubject({ userId }, Date.now())).subject;
}

const TRANSACTIONAL = /^\/messages\/(email|push)$/;

/** `/broadcasts/:id` and its actions; the id is a workflow id. */
const BROADCAST = /^\/broadcasts\/([^/]+)(?:\/(preview|launch|cancel))?$/;
const broadcastPath = (url: URL) => {
  const match = BROADCAST.exec(url.pathname);
  const id = match?.[1] === undefined ? undefined : safeDecodeSegment(match[1]);
  return { id, action: match?.[2] };
};

const SUBSCRIPTIONS = /^\/subscriptions\/[^/]+$/;
const subscriptionsUser = (url: URL) =>
  safeDecodeSegment(url.pathname.slice('/subscriptions/'.length));
/**
 * The same record, reached by one of the user's copies instead of their id: for the app's
 * preference page opened from an email's `preferencesUrl?m=<message>` without a sign-in. The
 * message id is the capability (an unguessable UUID, as `/t/u` trusts it); the bearer still
 * guards the route, so the page's own API proxies it, and rate-limits it as it sees fit.
 */
const SUBSCRIPTIONS_BY_MESSAGE = /^\/subscriptions\/by-message\/[^/]+$/;
const subscriptionsMessage = (url: URL) =>
  safeDecodeSegment(url.pathname.slice('/subscriptions/by-message/'.length));

/* --------------------------------- routes ---------------------------------- */

const routes: readonly Route[] = [
  { method: 'GET', path: '/health', auth: 'none', handle: async () => json({ ok: true }) },
  {
    // Opened by recipients, so no bearer: the routes only record, and redirect to recorded URLs
    method: '*',
    path: /^\/t\//,
    auth: 'none',
    async handle({ request, store, host }) {
      if (host.tracking === undefined) return notFound();
      return (await handleTracking(request, store.reporting, host.tracking)) ?? notFound();
    },
  },
  {
    method: 'POST',
    path: '/ingest',
    auth: 'api',
    async handle({ request, env, store, validation }) {
      const parsed = parseBatch(await readJson(request), validation);
      if (!parsed.ok) {
        const { error, issues } = parsed;
        return json({ error, ...(issues === undefined ? {} : { issues }) }, 400);
      }
      return json(await ingestBatch(env, parsed.batch, store));
    },
  },
  {
    method: 'POST',
    path: '/devices',
    auth: 'api',
    async handle({ request, env, store, host }) {
      const { deviceId, userId, visitorId, token, platform } = await readBody(request);
      const refused = identityError(userId, visitorId);
      if (refused !== undefined) return json({ error: refused }, 400);
      if (deviceId !== undefined && !isNonEmptyString(deviceId)) {
        return json({ error: 'deviceId must be a non-empty string' }, 400);
      }
      if (!isNonEmptyString(token)) return json({ error: 'token required' }, 400);
      if (platform !== 'ios' && platform !== 'android' && platform !== 'web') {
        return json({ error: "platform must be 'ios', 'android' or 'web'" }, 400);
      }
      // A browser's subscription names the URL pushes are POSTed to: one that is not a push
      // service's is refused here, where the caller can be told, rather than kept and dropped
      // at its first send
      if (platform === 'web') {
        const endpoint = subscriptionEndpoint(token);
        if (endpoint === undefined) {
          return json({ error: 'token must be a PushSubscription as JSON for platform web' }, 400);
        }
        if (!isPushServiceEndpoint(endpoint, host.config?.push?.web?.pushServices)) {
          return json(
            {
              error:
                "the subscription's endpoint is not a known push service's (https, on FCM, Mozilla, WNS or Apple); other hosts are named in the config's push.web.pushServices",
            },
            400
          );
        }
      }
      const device = {
        deviceId,
        userId: userId as string | undefined,
        visitorId: visitorId as string | undefined,
        token,
        platform,
      };
      return json(await registerDevice(env, device, store));
    },
  },
  {
    method: 'POST',
    path: '/devices/unbind',
    auth: 'api',
    async handle({ request, env, store }) {
      const { token } = await readBody(request);
      if (!isNonEmptyString(token)) return json({ error: 'token required' }, 400);
      return json(await unbindDevice(env, token, store));
    },
  },
  {
    method: 'POST',
    path: '/devices/remove',
    auth: 'api',
    async handle({ request, env, store }) {
      const { token } = await readBody(request);
      if (!isNonEmptyString(token)) return json({ error: 'token required' }, 400);
      return json(await removeDevice(env, token, store));
    },
  },
  {
    method: 'POST',
    path: '/messages/opened',
    auth: 'api',
    async handle({ request, store }) {
      const { userId, messageId } = await readBody(request);
      if (!isNonEmptyString(userId)) return json({ error: 'userId required' }, 400);
      if (!isNonEmptyString(messageId)) return json({ error: 'messageId required' }, 400);
      const subject = await store.findSubject({ userId });
      const recorded =
        subject !== undefined && (await recordPushOpen(store.reporting, subject, messageId));
      return json({ ok: true, recorded });
    },
  },
  {
    method: 'POST',
    path: TRANSACTIONAL,
    auth: 'api',
    async handle({ request, url, store, host }) {
      if (host.transactional === undefined) return notFound();
      const channel = url.pathname === '/messages/email' ? 'email' : 'push';
      const body = await readJson(request);
      if (!isPlainObject(body)) {
        return json({ error: 'the body must be a JSON object', code: 'invalid_request' }, 400);
      }
      try {
        const result = await sendTransactional(
          channel,
          body,
          request.headers.get('idempotency-key'),
          { ...host.transactional(), store }
        );
        return json(result.body, result.status);
      } catch (error) {
        // Every refusal says its code, so a caller can branch on it rather than on the message
        if (error instanceof TemplateValidationError) {
          return json({ error: error.message, code: 'invalid_props', issues: error.issues }, 400);
        }
        if (error instanceof UserErasedError) {
          return json({ error: 'user is erased', code: 'recipient_erased' }, 410);
        }
        throw error;
      }
    },
  },
  {
    method: 'GET',
    path: BROADCAST,
    auth: 'api',
    async handle({ url, store, host }) {
      const { id, action } = broadcastPath(url);
      if (id === undefined || action !== undefined) return notFound();
      const answer = await broadcastStatus(id, host.bundle?.(), store);
      return json(answer.body, answer.status);
    },
  },
  {
    method: 'POST',
    path: BROADCAST,
    auth: 'api',
    async handle({ request, url, store, host }) {
      const { id, action } = broadcastPath(url);
      if (id === undefined || action === undefined) return notFound();
      const bundle = host.bundle?.();
      const answer =
        action === 'preview'
          ? await previewBroadcast(id, bundle, store)
          : action === 'cancel'
            ? await cancelBroadcast(id, bundle, store)
            : await launchBroadcast(id, await readBody(request), bundle, store);
      return json(answer.body, answer.status);
    },
  },
  {
    // Signed by Resend (Svix), not by the bearer: served once `RESEND_WEBHOOK_SECRET` is set
    method: 'POST',
    path: '/feedback/resend',
    auth: 'none',
    async handle({ request, env, store, host }) {
      const secret = env.RESEND_WEBHOOK_SECRET;
      if (secret === undefined || secret.trim() === '') return notFound();
      return recordFeedback(await readResend(request, secret), store, host);
    },
  },
  {
    // Signed by SNS, and heard only from the topics `SES_FEEDBACK_TOPIC_ARN` lists
    method: 'POST',
    path: '/feedback/ses',
    auth: 'none',
    async handle({ request, env, store, host }) {
      const topics = topicList(env.SES_FEEDBACK_TOPIC_ARN);
      if (topics.length === 0) return notFound();
      return recordFeedback(await readSes(request, topics, host.feedback?.fetch), store, host);
    },
  },
  {
    method: 'GET',
    path: SUBSCRIPTIONS,
    auth: 'api',
    async handle(ctx) {
      const userId = subscriptionsUser(ctx.url);
      if (userId === undefined) return json({ error: 'invalid userId encoding' }, 400);
      if (userId === '') return json({ error: 'userId required' }, 400);
      // A read makes nobody: an id never seen is subscribed to everything
      const subject = await ctx.store.findSubject({ userId });
      return json(await getSubscriptions(ctx.store, subject, declaredTopics(ctx)));
    },
  },
  {
    method: 'PUT',
    path: SUBSCRIPTIONS,
    auth: 'api',
    async handle(ctx) {
      const userId = subscriptionsUser(ctx.url);
      if (userId === undefined) return json({ error: 'invalid userId encoding' }, 400);
      if (userId === '') return json({ error: 'userId required' }, 400);
      const topics = declaredTopics(ctx);
      const parsed = parseSubscriptionsPatch(await readJson(ctx.request), topics);
      if (!parsed.ok) return json({ error: 'subscriptions refused', issues: parsed.issues }, 400);
      const subject = await userSubject(ctx.store, userId);
      return json(await setSubscriptions(ctx.env, ctx.store, subject, parsed.patch, topics));
    },
  },
  {
    method: 'GET',
    path: SUBSCRIPTIONS_BY_MESSAGE,
    auth: 'api',
    async handle(ctx) {
      const messageId = subscriptionsMessage(ctx.url);
      if (messageId === undefined) return json({ error: 'invalid messageId encoding' }, 400);
      const found = await getSubscriptionsByMessage(ctx.store, messageId, declaredTopics(ctx));
      return found === undefined ? json({ error: 'unknown message' }, 404) : json(found);
    },
  },
  {
    method: 'PUT',
    path: SUBSCRIPTIONS_BY_MESSAGE,
    auth: 'api',
    async handle(ctx) {
      const messageId = subscriptionsMessage(ctx.url);
      if (messageId === undefined) return json({ error: 'invalid messageId encoding' }, 400);
      const topics = declaredTopics(ctx);
      const parsed = parseSubscriptionsPatch(await readJson(ctx.request), topics);
      if (!parsed.ok) return json({ error: 'subscriptions refused', issues: parsed.issues }, 400);
      const found = await setSubscriptionsByMessage(
        ctx.env,
        ctx.store,
        messageId,
        parsed.patch,
        topics
      );
      return found === undefined ? json({ error: 'unknown message' }, 404) : json(found);
    },
  },
  ...(['unsubscribe', 'subscribe'] as const).map((direction): Route => ({
    method: 'POST',
    path: `/subscriptions/${direction}`,
    auth: 'api',
    async handle(ctx) {
      const topics = declaredTopics(ctx);
      const parsed = parseSubscriptionEntries(await readJson(ctx.request), direction, topics);
      if (!parsed.ok) return json({ error: `${direction} refused`, issues: parsed.issues }, 400);
      return json(await changeSubscriptions(ctx.env, ctx.store, direction, parsed.entries, topics));
    },
  })),
  {
    method: 'POST',
    path: '/users/forget',
    auth: 'api',
    async handle({ request, env, store }) {
      const { userId, visitorId } = await readBody(request);
      const hasUser = isNonEmptyString(userId);
      const hasVisitor = isNonEmptyString(visitorId);
      if (hasUser && hasVisitor) {
        return json({ error: 'pass either userId or visitorId, not both' }, 400);
      }
      if (!hasUser && !hasVisitor) return json({ error: 'userId or visitorId required' }, 400);
      // Made if unknown: the tombstone refuses the id from here on, seen or not
      const ids = hasUser ? { userId } : { visitorId: visitorId as string };
      const now = Date.now();
      const { subject, anonymous } = await store.resolveSubject(ids, now);
      // A visitor who signed in is that user now: erasing them goes by the user id, on purpose.
      // Asked again with the tombstone, under the lock a sign-in takes, so one that lands in
      // between cannot turn this into the erasure of a user.
      if (
        hasVisitor &&
        (!anonymous || !(await store.requestErasure(subject, now, { anonymous: true })))
      ) {
        return json({ error: 'this visitor signed in: forget the user by userId' }, 409);
      }
      return json(await forgetUser(env, subject, store, now));
    },
  },
  {
    method: 'POST',
    path: '/deploy',
    auth: 'api',
    async handle({ request, url, env, store, host }) {
      // A host that carries its bundle deploys it by publishing a version (the new version applies
      // its own on its first request, `POST /bundle/deploy` re-applies it after a rollback): in
      // production a bundle posted by hand is never legitimate, only what a leaked bearer would
      // do with the routing table. The bare API, which carries none, has no other way to deploy.
      if (host.bundle !== undefined && journeyMode(env) === 'production') {
        return json(
          { error: 'deploy by publishing a version (POST /bundle/deploy applies its own bundle)' },
          409
        );
      }
      const options = { config: host.config, breakInFlight: breaksInFlight(url) };
      return json(await deployBundle(env, await readJson(request), store, options));
    },
  },
  {
    method: 'GET',
    path: '/bundle',
    auth: 'api',
    async handle({ host }) {
      return host.bundle === undefined ? notFound() : json(host.bundle());
    },
  },
  {
    method: 'POST',
    path: '/bundle/deploy',
    auth: 'api',
    async handle({ url, env, store, host }) {
      if (host.bundle === undefined) return notFound();
      // Forced, and recording the serving version: otherwise an older version still serving
      // during a rollout would put its routes live while the row kept naming the newer one —
      // which then never re-applies its own bundle
      const options = {
        version: host.bundleVersion,
        force: true,
        config: host.config,
        breakInFlight: breaksInFlight(url),
      };
      return json(await deployBundle(env, host.bundle(), store, options));
    },
  },
  {
    method: 'POST',
    path: '/segments/sweep',
    auth: 'api',
    async handle({ host }) {
      return host.sweep === undefined ? notFound() : json(await host.sweep());
    },
  },
  {
    method: 'GET',
    path: /^\/preview\//,
    auth: 'api',
    async handle({ url, host }) {
      const { preview } = host;
      if (preview === undefined) return notFound();
      const key = safeDecodeSegment(url.pathname.slice('/preview/'.length));
      if (key === undefined) return json({ error: 'invalid template id encoding' }, 400);
      if (!preview.has(key)) return json({ error: `unknown email template: ${key}` }, 404);
      // `?props=<JSON object>`: JSON keeps numbers and booleans typed, which query strings cannot
      let props: unknown;
      try {
        props = JSON.parse(url.searchParams.get('props') ?? '{}');
      } catch {
        return json({ error: 'props must be a JSON object' }, 400);
      }
      if (!isPlainObject(props)) return json({ error: 'props must be a JSON object' }, 400);
      // A preview is no copy, but it shows the footer a sent one has: the preferences link
      // renders with a placeholder message id
      const { subject, html } = await preview.render(key, props as Record<string, ScalarIR>, {
        messageId: PREVIEW_MESSAGE_ID,
      });
      // A header holds bytes, not text: a subject with a non-Latin-1 character would throw
      // here, so it travels percent-encoded (the reader `decodeURIComponent`s it)
      return new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'x-subject': encodeURIComponent(subject),
        },
      });
    },
  },
];

/**
 * How long after the provider saw it a report of a copy not on record is answered 503: the
 * provider's id is written once the send returns, and a fast bounce (an address on the provider's
 * suppression list bounces at once) can arrive before that. A retry then finds the copy.
 */
const UNSETTLED_REPORT_MS = 10 * 60 * 1000;

/**
 * A verified provider report, recorded: each bounce or complaint for a copy on record stops the
 * owner's email, then the host hears of it. A report of a copy not on record answers 503 while it
 * is recent enough to have overtaken its send's settling, so the provider delivers it again; an
 * older one answers 200 and records nothing (an email sent by another system on the same
 * account). A failure to record answers 500, which the provider retries too.
 */
async function recordFeedback(
  read: FeedbackRead,
  store: JourneyStore,
  host: HostParts
): Promise<Response> {
  if (!read.ok) return json({ error: read.error }, read.status);
  const record = store.reporting.recordEmailFeedback?.bind(store.reporting);
  if (record === undefined) return notFound();
  let recorded = 0;
  let unsettled = false;
  for (const report of read.reports) {
    const stopped = await record(report);
    if (stopped === undefined) {
      if (Date.now() - report.at < UNSETTLED_REPORT_MS) unsettled = true;
      continue;
    }
    recorded++;
    try {
      await host.feedback?.onSuppressed?.(stopped.subject);
    } catch (error) {
      // The suppression is recorded; waking the user's waits is the host's extra
      console.error('[workflow] acting on an email provider report failed', error);
    }
  }
  if (unsettled) return json({ error: 'the email is not on record yet', recorded }, 503);
  return json({ ok: true, recorded });
}

function matches(path: Route['path'], pathname: string): boolean {
  if (typeof path === 'string') return path === pathname;
  if (path instanceof RegExp) return path.test(pathname);
  return path(pathname);
}

/** The modes that run open without being named anywhere: local work and test runs. */
const OPEN_MODES: ReadonlySet<string> = new Set(['development', 'test']);

/**
 * Whether `ENVIRONMENT` names a mode that may serve without a token: only `development` and
 * `test`. Every other value — `production`, an unset var, `staging`, or a custom `config.runtime`
 * mode — requires `API_TOKEN` or a custom `authorize` callback.
 */
function runsOpen(ctx: ServeContext): boolean {
  return OPEN_MODES.has(journeyMode(ctx.env));
}

/**
 * Without a non-empty bearer token (and no authorizer of the host's own) a mode that does not run
 * open is not an open instance, it is a mistake: anyone could ingest, identify and deploy. Only
 * what recipients open (`/t/*`) and the health check stay up.
 */
function refusesOpen(request: Request, ctx: ServeContext, pathname: string): boolean {
  const hasToken = typeof ctx.env.API_TOKEN === 'string' && ctx.env.API_TOKEN.trim().length > 0;
  return (
    ctx.authorize === undefined &&
    !hasToken &&
    !runsOpen(ctx) &&
    !pathname.startsWith('/t/') &&
    !(request.method === 'GET' && pathname === '/health')
  );
}

/**
 * Whether the caller may use an API route: the host's authorizer on a copy of the request (so a
 * body it verifies is still there for the route), or the env's `API_TOKEN` as a bearer. An
 * authorizer that throws is a failure, never an admission.
 */
async function allowed(request: Request, ctx: ServeContext): Promise<boolean> {
  if (ctx.authorize === undefined) return authorized(request, ctx.env);
  return ctx.authorize(request.clone(), ctx.env);
}

/**
 * What a failed request answers. Validation problems are the caller's to fix (a 400, saying
 * what); anything else stays out of the response body (internals are logged, not leaked).
 */
function failure(error: unknown): Response {
  if (error instanceof InvalidJsonError) return json({ error: 'invalid JSON body' }, 400);
  if (error instanceof z.core.$ZodError) {
    return json({ error: `invalid payload: ${error.message}` }, 400);
  }
  // The caller sent a self-inconsistent bundle: their problem to fix, so say what is wrong
  if (error instanceof BundleIntegrityError) return json({ error: error.message }, 400);
  // The bundle would break journeys still running: the deploy is refused until the bundle keeps
  // them (or the caller says `?force=1`), and the answer lists which ones and why
  if (error instanceof InFlightError) {
    return json({ error: error.message, problems: error.problems }, 409);
  }
  // The query string is the props: a refusal is the caller's to fix, with the field paths
  if (error instanceof TemplateValidationError) {
    return json({ error: error.message, issues: error.issues }, 400);
  }
  // The user has an erasure tombstone: gone, and nothing about them is taken, now or later
  if (error instanceof UserErasedError) return json({ error: 'user is erased' }, 410);
  if (error instanceof EventPayloadTooLargeError) return json({ error: error.message }, 413);
  // The operator's to fix (run the migrations), so the response says what is missing
  if (error instanceof SchemaMismatchError) {
    return json({ error: error.message, problems: error.problems }, 503);
  }
  console.error('[workflow http]', error);
  return json({ error: 'internal error' }, 500);
}

/** One request through the table: the production gate, the bearer, the route, the error mapping. */
export async function serve(request: Request, ctx: ServeContext): Promise<Response> {
  const url = new URL(request.url);
  if (refusesOpen(request, ctx, url.pathname)) {
    const mode = journeyMode(ctx.env);
    return json(
      {
        error:
          mode === 'production'
            ? 'API_TOKEN is not set: production refuses to serve without it (set ENVIRONMENT=development to run open)'
            : `API_TOKEN is not set, and ENVIRONMENT=${JSON.stringify(mode)} is not a mode that runs open: set API_TOKEN, or use 'development' or 'test'`,
      },
      503
    );
  }
  const candidates = routes.filter((route) => matches(route.path, url.pathname));
  if (candidates.length === 0) return notFound();
  // Every API route asks the authorizer; the health check and the recipients' routes never do.
  // An unset token and no authorizer means an open dev instance (see JourneyEnv.API_TOKEN);
  // production refuses to run that way
  if (candidates.some((route) => route.auth === 'api')) {
    let ok: boolean;
    try {
      ok = await allowed(request, ctx);
    } catch (error) {
      console.error('[workflow http] authorize failed', error);
      return json({ error: 'internal error' }, 500);
    }
    if (!ok) return json({ error: 'unauthorized' }, 401);
  }
  const route = candidates.find((r) => r.method === '*' || r.method === request.method);
  if (route === undefined) return json({ error: 'method not allowed' }, 405);
  try {
    return await route.handle({
      request,
      url,
      env: ctx.env,
      store: ctx.store,
      validation: ctx.validation ?? {},
      host: ctx.host ?? {},
    });
  } catch (error) {
    return failure(error);
  }
}

/** The bare ingest API over one store: `/health`, `/ingest`, `/devices*`, `/messages/opened`, `/subscriptions/:userId`, `/subscriptions/by-message/:messageId`, `/subscriptions/unsubscribe`, `/subscriptions/subscribe`, `/users/forget`, `/deploy`. */
export function handleRequest(
  request: Request,
  env: JourneyEnv,
  store: JourneyStore,
  validation: IngestValidation = {}
): Promise<Response> {
  return serve(request, { env, store, validation });
}

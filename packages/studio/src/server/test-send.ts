import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { type EmailTemplate, PREVIEW_MESSAGE_ID, isConfig, isEmailTemplate } from 'sendwend';
import { registryRenderer } from 'sendwend/react-email';
import {
  type EmailTransport,
  cloudflareEmailTransport,
  resendEmailTransport,
  sesEmailTransport,
  unsubscribeHeaders,
} from 'sendwend/transports';
import { type Plugin, type ViteDevServer, loadEnv } from 'vite';
import { parseDevVars } from '../cloudflare-config';
export { TestSendError } from './test-send-request';
import { findTestPerson, parseTestRunRequest, runWorkflowTest } from './test-run';
import {
  PUSH_WORKER,
  WEBHOOK_CHANNELS,
  findDevices,
  isWebhookChannel,
  parseDevicesRequest,
  parsePushRequest,
  parseWebhookRequest,
  pushStatus,
  sendTestPush,
  sendTestWebhook,
  studioVapidKeys,
  webhookStatus,
} from './test-send-channels';
import { type Env, TestSendError, isValidationError, parseBody } from './test-send-request';

/**
 * Test send: one email template, rendered on the dev server exactly as the Worker renders it
 * (`registryRenderer`), sent to one address through a real provider, so the developer sees it in
 * a real inbox. The only studio endpoint with an effect outside the project, so it is held to
 * more than the read-only ones: a JSON POST from the studio's own page, one recipient, and only
 * a template the project registers — the page never hands the server HTML or a sender to use.
 *
 * The provider comes from the environment the project already keeps beside its code — the
 * process, `.env` / `.env.local` and the Worker's `.dev.vars`, read on every request so an edit
 * applies without a restart. The credentials never reach the page; it only learns which provider
 * a send would use. With none configured, react.email's free relay sends it (see
 * `TestSendProvider`).
 */

/**
 * `react-email` is react.email's own relay (`https://react.email/api/send/test`, what react-email's
 * preview uses): no key, but its sender, rate limits, and the copy stored on its servers. It is
 * the fallback when no provider of the project's own is configured, and
 * `SENDWEND_TEST_RELAY=off` turns it off.
 */
export type TestSendProvider = 'resend' | 'cloudflare' | 'ses' | 'react-email';

/** What the page may know before a send: which provider, never its credentials. */
export interface TestSendStatus {
  provider: TestSendProvider | null;
  /** With no provider: why, and what to change. */
  reason?: string;
}

export interface TestSendResult {
  provider: TestSendProvider;
  to: string;
  subject: string;
  providerMessageId?: string;
}

/** `SENDWEND_TEST_TRANSPORT` picks one when several are configured; otherwise the first here. */
const PROVIDERS = ['resend', 'cloudflare', 'ses'] as const;
type OwnProvider = (typeof PROVIDERS)[number];

/** react.email's relay, the endpoint react-email's preview posts `{ to, subject, html }` to. */
export const REACT_EMAIL_RELAY = 'https://react.email/api/send/test';

const OFF = new Set(['0', 'off', 'false', 'no']);

const has = (env: Env, name: string): boolean => (env[name] ?? '').trim() !== '';

function configured(provider: OwnProvider, env: Env): boolean {
  switch (provider) {
    case 'resend':
      return has(env, 'RESEND_API_KEY');
    case 'cloudflare':
      return has(env, 'CLOUDFLARE_ACCOUNT_ID') && has(env, 'CLOUDFLARE_API_TOKEN');
    case 'ses':
      return (
        (has(env, 'AWS_REGION') || has(env, 'AWS_DEFAULT_REGION')) &&
        has(env, 'AWS_ACCESS_KEY_ID') &&
        has(env, 'AWS_SECRET_ACCESS_KEY')
      );
  }
}

/** The provider a send would use, or null when none is configured. */
export function testSendProvider(env: Env): TestSendProvider | null {
  const wanted = env.SENDWEND_TEST_TRANSPORT?.trim().toLowerCase();
  const relayOff = OFF.has((env.SENDWEND_TEST_RELAY ?? '').trim().toLowerCase());
  if (wanted !== undefined && wanted !== '') {
    if (wanted === 'react-email') return relayOff ? null : 'react-email';
    const named = PROVIDERS.find((provider) => provider === wanted);
    return named !== undefined && configured(named, env) ? named : null;
  }
  const own = PROVIDERS.find((provider) => configured(provider, env));
  if (own !== undefined) return own;
  return relayOff ? null : 'react-email';
}

/** Why `testSendProvider` found none, in words that say what to change; undefined when it found one. */
export function testSendUnavailable(env: Env): string | undefined {
  if (testSendProvider(env) !== null) return undefined;
  const wanted = env.SENDWEND_TEST_TRANSPORT?.trim().toLowerCase();
  if (wanted !== undefined && wanted !== '') {
    if (wanted === 'react-email') {
      return 'SENDWEND_TEST_TRANSPORT is react-email, but SENDWEND_TEST_RELAY turns the relay off';
    }
    if (!(PROVIDERS as readonly string[]).includes(wanted)) {
      return `SENDWEND_TEST_TRANSPORT is '${wanted}', which is none of resend, cloudflare, ses or react-email`;
    }
    return `SENDWEND_TEST_TRANSPORT is '${wanted}', but its variables are not set`;
  }
  return 'no email provider is configured and SENDWEND_TEST_RELAY turns the react.email relay off';
}

/**
 * react.email's relay as a transport. It sends from its own address, so the template's from,
 * reply-to and headers are dropped. Its answer says only whether it took the request (it does
 * not pass on Resend's), and a 429 is its rate limit.
 */
export function reactEmailRelayTransport(fetchImpl: typeof fetch = fetch): EmailTransport {
  return {
    async send(message) {
      let response: Response;
      try {
        response = await fetchImpl(REACT_EMAIL_RELAY, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ to: message.to, subject: message.subject, html: message.html }),
        });
      } catch (error) {
        throw new Error(
          `react.email relay: no answer (${error instanceof Error ? error.message : String(error)})`,
          { cause: error }
        );
      }
      if (response.status === 429) {
        throw new Error('react.email relay: too many test sends, try again in about a minute');
      }
      if (!response.ok) {
        throw new Error(`react.email relay refused the email (${response.status})`);
      }
      return {};
    },
  };
}

export function testSendTransport(provider: TestSendProvider, env: Env): EmailTransport {
  const value = (name: string): string => (env[name] ?? '').trim();
  switch (provider) {
    case 'react-email':
      return reactEmailRelayTransport();
    case 'resend':
      return resendEmailTransport({ apiKey: value('RESEND_API_KEY') });
    case 'cloudflare':
      return cloudflareEmailTransport({
        accountId: value('CLOUDFLARE_ACCOUNT_ID'),
        apiToken: value('CLOUDFLARE_API_TOKEN'),
      });
    case 'ses': {
      const sessionToken = value('AWS_SESSION_TOKEN');
      return sesEmailTransport({
        region: value('AWS_REGION') || value('AWS_DEFAULT_REGION'),
        credentials: {
          accessKeyId: value('AWS_ACCESS_KEY_ID'),
          secretAccessKey: value('AWS_SECRET_ACCESS_KEY'),
          ...(sessionToken === '' ? {} : { sessionToken }),
        },
      });
    }
  }
}

/**
 * The environment a send reads: `.dev.vars`, then `.env` files, then the process — later wins,
 * so a variable exported in the shell overrides one in a file, as with Vite and Wrangler.
 */
export function readProjectEnv(dirs: readonly string[], processEnv: Env = process.env): Env {
  const env: Env = {};
  for (const dir of new Set(dirs)) {
    const devVars = resolve(dir, '.dev.vars');
    if (existsSync(devVars)) Object.assign(env, parseDevVars(readFileSync(devVars, 'utf8')));
  }
  for (const dir of new Set(dirs)) Object.assign(env, loadEnv('development', dir, ''));
  return { ...env, ...processEnv };
}

/** One address, plainly: `name@domain`, no display name, no list. */
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function isRecipient(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && ADDRESS.test(value);
}

interface SendRequest {
  key: string;
  to: string;
  /** The provider the page said it would use: another one now is refused, not used. */
  provider: string;
  props?: Record<string, unknown>;
}

function parseRequest(body: string): SendRequest {
  const { rest, ...common } = parseBody(body);
  const { to, provider } = rest;
  if (!isRecipient(to)) throw new TestSendError(400, 'expected one email address to send to');
  if (typeof provider !== 'string' || provider === '')
    throw new TestSendError(400, 'expected the provider the page shows');
  return { ...common, to, provider };
}

type RendererFactory = typeof registryRenderer;

/**
 * The project's own `registryRenderer`. The studio's cannot render the project's templates: the
 * dev server evaluates the project apart from the studio's imports, so a linked `sendwend` is two
 * module instances, and a layout's `useEmailContext()` reads another React context than the one the
 * studio's renderer provides. This module sits (in name only) beside the config, so its import
 * resolves, and is inlined or left to Node, exactly as one in the project does.
 */
const rendererModule = (configPath: string): string =>
  resolve(dirname(configPath), '__sendwend-test-send.mjs');

export async function projectRenderer(
  dev: ViteDevServer,
  configPath: string
): Promise<RendererFactory> {
  const mod = await dev.ssrLoadModule(rendererModule(configPath));
  return mod.registryRenderer as RendererFactory;
}

/** Render and send one test copy. Throws TestSendError with what to fix. */
export async function sendTestEmail(options: {
  config: unknown;
  request: SendRequest;
  env: Env;
  /** The project's renderer (`projectRenderer`); the studio's own when absent, for tests. */
  renderer?: RendererFactory;
  /** Only for tests: the transport a provider would get. */
  transport?: (provider: TestSendProvider, env: Env) => EmailTransport;
}): Promise<TestSendResult> {
  const { config, request, env } = options;
  if (!isConfig(config)) throw new TestSendError(500, 'the project config did not load');
  const provider = testSendProvider(env);
  if (provider === null) {
    throw new TestSendError(
      412,
      `test sends are off: ${testSendUnavailable(env) ?? 'no email provider'}. Set RESEND_API_KEY, ` +
        'CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, or the AWS SES variables in .env or .dev.vars'
    );
  }
  /* `.env` changed since the page read it: above all, never hand an email to the relay unsaid. */
  if (provider !== request.provider) {
    throw new TestSendError(
      409,
      `the email provider is now ${provider}, not ${request.provider}: check it and send again`
    );
  }
  /* By id, as the page keys its registries (`byId` in server/project.ts) and the Worker renders. */
  const registry = (config.templates?.email ?? {}) as Record<string, unknown>;
  const template = Object.values(registry).find(
    (entry): entry is EmailTemplate => isEmailTemplate(entry) && entry.id === request.key
  );
  if (template === undefined) {
    throw new TestSendError(404, `no email template '${request.key}' is registered`);
  }
  const render = (options.renderer ?? registryRenderer)({ [template.id]: template }, config.email);
  let rendered: Awaited<ReturnType<typeof render>>;
  try {
    /* The placeholder id the preview has: a layout's preferences link renders in both. */
    rendered = await render(template.id, (request.props ?? { ...template.preview }) as never, {
      messageId: PREVIEW_MESSAGE_ID,
    });
  } catch (error) {
    if (isValidationError(error)) {
      throw new TestSendError(422, 'the props do not match the template', error.issues);
    }
    throw new TestSendError(
      422,
      `the template failed to render: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const { subject } = rendered;
  const headers = unsubscribeHeaders(rendered.unsubscribeUrl, undefined);
  const transport = (options.transport ?? testSendTransport)(provider, env);
  let sent: { providerMessageId?: string };
  try {
    sent = await transport.send({
      from: rendered.from,
      to: request.to,
      ...(rendered.replyTo === undefined ? {} : { replyTo: rendered.replyTo }),
      subject,
      html: rendered.html,
      ...(headers === undefined ? {} : { headers }),
      /* Every click is its own copy: a provider that de-duplicates must not drop the second one. */
      idempotencyKey: `studio-test:${randomUUID()}`,
    });
  } catch (error) {
    throw new TestSendError(502, error instanceof Error ? error.message : String(error));
  }
  return {
    provider,
    to: request.to,
    subject,
    ...(sent.providerMessageId === undefined ? {} : { providerMessageId: sent.providerMessageId }),
  };
}

function readBody(req: IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > limit) reject(new TestSendError(413, 'the body is too large'));
    });
    req.on('end', () => resolveBody(body));
    req.on('error', reject);
  });
}

/**
 * `GET /__studio/test-send` answers which provider an email would go through; with `?channel=&key=`,
 * what a push, Slack or Discord template can be sent to. `POST /__studio/test-send/<channel>`
 * sends. `rejection` is the studio's own-origin check (`studioRequestRejection`), passed in so this
 * module does not import the server's.
 */
export function testSendPlugin(options: {
  cwd: string;
  configPath: string;
  rejection: (req: IncomingMessage) => string | undefined;
  /** The studio's stats source, if it has one: who has which devices. */
  stats: (dev: ViteDevServer) => Promise<object | undefined>;
}): Plugin {
  const { cwd, configPath, rejection, stats } = options;
  const envDirs = [cwd, dirname(configPath)];
  const sendJson = (res: ServerResponse, status: number, body: unknown): void => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(body));
  };
  let server: ViteDevServer | undefined;

  /** One request's work: its answer, or the reason and the field paths of what it refused. */
  const answer = async (res: ServerResponse, work: (dev: ViteDevServer) => Promise<unknown>) => {
    try {
      if (server === undefined) throw new TestSendError(503, 'the studio is starting');
      sendJson(res, 200, await work(server));
    } catch (error) {
      const failure =
        error instanceof TestSendError
          ? error
          : new TestSendError(500, error instanceof Error ? error.message : String(error));
      server?.config.logger.error(`[sendwend] test send failed: ${failure.message}`);
      sendJson(res, failure.status, {
        error: failure.message,
        ...(failure.issues === undefined ? {} : { issues: failure.issues }),
      });
    }
  };
  const projectConfig = async (dev: ViteDevServer): Promise<unknown> =>
    (await dev.ssrLoadModule(configPath)).default;

  const senders: Record<string, (dev: ViteDevServer, body: string) => Promise<unknown>> = {
    '/email': async (dev, body) => {
      const request = parseRequest(body);
      const result = await sendTestEmail({
        config: await projectConfig(dev),
        request,
        env: readProjectEnv(envDirs),
        renderer: await projectRenderer(dev, configPath),
      });
      dev.config.logger.info(
        `[sendwend] test email '${request.key}' sent to ${result.to} via ${result.provider}`
      );
      return result;
    },
    '/push': async (dev, body) => {
      const request = parsePushRequest(body);
      const result = await sendTestPush({
        config: await projectConfig(dev),
        request,
        env: readProjectEnv(envDirs),
        vapid: studioVapidKeys,
        stats: () => stats(dev),
      });
      dev.config.logger.info(
        `[sendwend] test push '${request.key}' sent to one ${request.platform} device`
      );
      return result;
    },
  };
  /*
   * A workflow's test run (server/test-run.ts): it sends nothing, so it needs no provider, but it
   * reads a person and runs the project's code, so it takes the same own-origin JSON POST.
   */
  senders['/workflow'] = async (dev, body) => {
    const request = parseTestRunRequest(body);
    const result = await runWorkflowTest({
      config: await projectConfig(dev),
      request,
      stats: await stats(dev),
    });
    dev.config.logger.info(
      `[sendwend] test run of '${request.workflow}': ${result.ok ? result.outcome.status : 'failed'}`
    );
    return result;
  };
  /* Who a test run would start from, and with what: the Find step, before anything runs. */
  senders['/workflow/person'] = async (dev, body) =>
    findTestPerson({
      config: await projectConfig(dev),
      request: parseTestRunRequest(body),
      stats: await stats(dev),
    });
  /* A POST, though it only reads: an email address does not belong in a URL. */
  senders['/devices'] = async (dev, body) => {
    const { who, platform } = parseDevicesRequest(body);
    return findDevices(await stats(dev), who, platform);
  };
  for (const channel of WEBHOOK_CHANNELS) {
    senders[`/${channel}`] = async (dev, body) => {
      const request = parseWebhookRequest(channel, body);
      const result = await sendTestWebhook({
        channel,
        config: await projectConfig(dev),
        request,
        env: readProjectEnv(envDirs),
      });
      dev.config.logger.info(`[sendwend] test ${channel} message '${request.key}' posted`);
      return result;
    };
  }

  return {
    name: 'sendwend-studio:test-send',
    resolveId: (id) => (id === rendererModule(configPath) ? id : undefined),
    load: (id) =>
      id === rendererModule(configPath)
        ? "export { registryRenderer } from 'sendwend/react-email';"
        : undefined,
    configureServer(dev) {
      server = dev;
      dev.middlewares.use('/__studio/test-send', (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://studio');
        const refused = rejection(req);
        if (refused !== undefined) {
          sendJson(res, 403, { error: refused });
          return;
        }
        if (url.pathname === '/push-worker.js') {
          res.setHeader('content-type', 'text/javascript');
          res.setHeader('cache-control', 'no-store');
          res.end(PUSH_WORKER);
          return;
        }
        if (url.pathname === '/') {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.setHeader('allow', 'GET, HEAD');
            sendJson(res, 405, { error: 'GET only' });
            return;
          }
          const channel = url.searchParams.get('channel') ?? 'email';
          const key = url.searchParams.get('key') ?? '';
          void answer(res, async (dev) => {
            const env = readProjectEnv(envDirs);
            if (channel === 'email') {
              const reason = testSendUnavailable(env);
              const status: TestSendStatus = {
                provider: testSendProvider(env),
                ...(reason === undefined ? {} : { reason }),
              };
              return status;
            }
            const config = await projectConfig(dev);
            if (channel === 'push')
              return pushStatus(config, env, studioVapidKeys, () => stats(dev));
            if (isWebhookChannel(channel)) return webhookStatus(channel, config, key, env);
            throw new TestSendError(404, `no test send for '${channel}'`);
          });
          return;
        }
        const send = Object.hasOwn(senders, url.pathname) ? senders[url.pathname] : undefined;
        if (send === undefined) {
          next();
          return;
        }
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          sendJson(res, 405, { error: 'a test send is a POST' });
          return;
        }
        /* A form on another page cannot send JSON without a preflight the server never answers. */
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
          sendJson(res, 415, { error: 'the body must be application/json' });
          return;
        }
        void answer(res, async (dev) => send(dev, await readBody(req)));
      });
    },
  };
}

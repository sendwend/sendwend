# @sendwend/studio

Review the workflows, message templates and reports of a `sendwend`
project — from a local server, the way `react-email` previews emails.

```bash
pnpm add -D @sendwend/studio
pnpm exec sendwend dev
```

The package installs one command, `sendwend`: `sendwend dev` starts the studio, and
[`generate`](#generate) and [`plan`](#plan) are for migrations and deploys.

## workflow.config.ts

The studio reads the project — the same `defineConfig({...})` object from
`sendwend` that the compiler and the Worker read, so a workflow or a
template is listed once:

```ts
import { defineConfig } from 'sendwend';
import { templates } from './src/templates';
import { onboarding } from './src/workflows/onboarding';
import { contract } from './src/workflows/schema';

export default defineConfig({
  title: 'Workflow Studio · Acme',
  contract,
  workflows: [onboarding],
  templates,
  email: { unsubscribeUrl: 'https://acme.io/unsubscribe' },
});
```

```ts
// src/templates.ts — what the config registers; the workflows send email.welcome
import { email } from './email'; // export const email = { welcome, ... }
import { push } from './push'; // export const push = { nudge, ... }

export const templates = { email, push };
```

- The studio compiles it with `compileConfig` — the bundle the Worker
  deploys — so the lists are exactly what would ship. A config that does not
  compile (an unregistered or cross-channel template, a literal prop the
  template refuses) shows the compile error, naming the workflow and node,
  instead of the views. So does a default export that is not
  `defineConfig({...})`, and a registry entry that is not an
  `emailTemplate({...})` / `pushTemplate({...})`.
- `title` names the project in the browser tab. Each email template's own
  `from` / `replyTo` and its unsubscribe link (its `unsubscribeUrl`, else the
  config's `email.unsubscribeUrl`) are shown above its preview, and the
  preview renders inside the same `EmailProvider` a send does, so a layout's
  `useEmailContext()` works there too.
- Nothing is scanned: the workflows and registries are the ones registered.
  Adding or removing one updates the studio over HMR.
- The config is evaluated on the dev server, never in the browser. The
  browser receives the compiled IR as data and imports only the two template
  registries (the code a preview runs) from the modules that export them —
  so each registry has to be exported from a module of its own, not written
  inline in workflow.config.ts. A module exporting the registries as one
  `{ email, push }` object (with the email and push templates written in it)
  works too: each channel is imported as a property of that export.
- The Templates page lists every registered template, whether a workflow
  uses it yet or not; the IR adds where each one is used, and a template a
  workflow references without registering it shows as missing.
- Email, push, Discord, and Slack templates all render live previews in the studio.
  Messages on other custom channels appear on the canvas without a preview.

`--config` names a different file, and it is that file the studio loads.

### workflow.stats.ts

The numbers are the studio's own concern, not the project's: an optional
`workflow.stats.ts` (or `--stats <path>`) default-exports the source. It runs
on the studio's dev server, in Node — so it can query the project's database
or API directly, with credentials from the environment that the page never
sees. The page calls each method over HTTP (`POST /__studio/stats/<method>`),
so every answer must be JSON.

```ts
import { defineStats } from '@sendwend/studio/config';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL!);

export default defineStats({
  reports: () => sql`select workflow as id, count(*)::int as entered … group by workflow`,
  nodeStats: async (name) => Object.fromEntries((await sql`…`).map((r) => [r.node_id, r.count])),
});
```

Every key is optional. Without a source the canvas has no badges and the
metrics view says none is configured; the studio never passes mock data off
as real numbers.

A journeyWorker on Postgres keeps the reporting itself, and
`@sendwend/studio/postgres` reads it: every view, human and machine opens
and clicks included, on the journey's clock when the environment runs in
fast-forward. `environment` names the `runtime` entry the database was written
under — `production` by default, so a production database is read at its real
pace; pass the fast-forwarded one (`development`) to read a local run.

```ts
import { postgresStats } from '@sendwend/studio/postgres';
import config from './workflow.config';

export default postgresStats({
  config,
  connectionString: process.env.STATS_DATABASE_URL!,
  environment: process.env.ENVIRONMENT ?? 'production',
});
```

The dev server reads only the project (the directory it is started from, and the
config's directory), the workspace packages it links in, the studio package and
the dependency store (`node_modules`, including pnpm's `node_modules/.pnpm`);
the rest of the workspace, such as a sibling app, is never served. It serves the
project's source to the page (Vite's `/@fs/`), except
`workflow.config.ts` and the stats file, which the page never imports, and the
credential files a project keeps beside its code (`.env*`, `.dev.vars*`, `*.p8`,
`*.plist`, `google-services.json`, `*.pfx`, `*.pem`, `*.key`). It sends no CORS
headers, so no other origin can read it. Still, keep credentials in environment
variables rather than literals.

## generate

`sendwend generate --out <file>` writes the engine's Postgres tables as one
drizzle file on the config's `database.schema` (`workflow` by default), for
your drizzle-kit to migrate. `--check` writes nothing and fails when the file
is out of date; formatting differences do not count.

## plan

`sendwend plan --database-url <url>` (or `DATABASE_URL`) is the deploy-time
check run before the deploy. It compiles the project, reads from the database
which workflow versions journeys are still running on, and holds the bundle —
with the templates this code would serve — against them: a segment or action a
pinned journey names that the bundle drops, a template gone or moved to another
channel, a new required prop the pinned props never supplied. It prints the
pinned versions, what the database still lacks (migrations), and what would
break, and exits non-zero on a problem. Run it in CI ahead of `cf deploy`:
on Cloudflare a new version's code serves the moment it is published, so the
host's own refusal (`409` on deploy) comes too late to protect a running
journey from a template change. See `sendwend`'s README, "Versioning".

## Read-only

The studio views your project; it never changes it. Edit workflows, templates
and `workflow.config.ts` in your editor — Vite picks the change up and the
canvas and previews refresh in place. There is no write-back and no publish
button.

## Test send

Every template's page has **Send test** at the top right, the way react-email's
preview does. The dev server renders the template with the props on the page,
exactly as a deployed journey would, and sends that one copy. The page never
hands the server content or a sender: it names a registered template and who
receives it. What a send needs comes from the environment beside the project,
read again on every send (no restart): the process, `.env` / `.env.local` and
`.dev.vars`. The credentials stay on the dev server, and the endpoints take a
JSON POST from the studio's own page only. A test copy is not tracked and not
recorded in reporting.

### Email

Give a recipient (remembered in the browser). The template's own from, reply-to
and unsubscribe header go out with it.

| Provider         | Variables                                                                       |
| ---------------- | ------------------------------------------------------------------------------- |
| Resend           | `RESEND_API_KEY`                                                                |
| Cloudflare Email | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (allowed to send email)         |
| Amazon SES       | `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` |

With several configured the first in this order is used;
`SENDWEND_TEST_TRANSPORT=resend|cloudflare|ses|react-email` picks one, and only
that one: unconfigured, nothing is sent. Cloudflare Email
goes through its REST API, not a Worker's `send_email` binding, so the copy is
really delivered (the sender's domain must be onboarded in Cloudflare Email).

With none configured, the copy goes through react.email's free relay
(`https://react.email/api/send/test`, what react-email's preview uses), so a
new project can send a test with no setup. The popover says so, and what it
costs: the copy comes from `preview@react.email`, without the template's
sender, reply-to or unsubscribe header; the recipient, subject and HTML are
kept on react.email's servers; "sent" only means the relay took it; and it
allows a few sends a minute. `SENDWEND_TEST_RELAY=off` turns it off.

A send uses the provider the popover named: if `.env` changed since, it is
refused and the popover shows the new one.

### Slack and Discord

The message goes to the template's own `webhook(env)`; the popover names the
variable it reads, never the URL. Without one, or with **Use another webhook**, paste
an incoming webhook (`https://hooks.slack.com/…`,
`https://discord.com/api/webhooks/…`): it is used for that send and not stored.
It is a real message, so everyone in the channel sees it.

### Push

- **This browser** needs no setup. The studio registers a small service worker
  of its own, subscribes with the browser's push service and sends a real Web
  Push, signed with the project's VAPID pair (`push.web`, `VAPID_PUBLIC_KEY`,
  `VAPID_PRIVATE_KEY`) or, without one, with a pair kept in
  `~/.cache/sendwend-studio`. Where the push service cannot be reached, the
  browser shows the notification itself and the page says so.
- **iOS** and **Android** go to a device you find by its owner's email or user
  id, the latest registered first; or give a device token yourself. The lookup
  needs a database (`sendwend dev --database-url`), or `devices` in a
  `workflow.stats.ts` of your own; `postgresStats` has it. The page sees the
  last characters of a token, never the token. It is a real push to a real
  device. They go through APNs and FCM as configured: `push.apns` with `APNS_PRIVATE_KEY_BASE64`, `push.fcm` with
  `GOOGLE_APPLICATION_CREDENTIALS_BASE64`. The popover names what is missing.
  An iOS token is offered to both APNs environments, sandbox and production, until
  one knows it.

## Views

- **Workflows** (`/workflows`, `/workflows/$name`) — the canvas rendered from
  compiled IR, and per-workflow metrics beside it. Message cards link straight
  to their template, and the inspector shows a node's parameters and the line
  that built it.
- **Home** (`/`) — totals across every workflow, the engine's performance, and
  **Deliverability**: bounce, spam complaint and unsubscribe rates, the
  suppression list, a sender standing against the providers' published limits
  (SES reviews an account from 5% hard bounces; Gmail's complaint limit is
  0.3%), and the SPF, DKIM and DMARC records of every domain the email
  templates send from. The standing is a button at the page's top right that
  opens the numbers and records behind it. A rate past its mark is an alert
  above the cards; a missing record, or a key that cannot read the suppression
  list, is a strip across the very top of Home, counted on the button, until
  it is fixed. The DNS is looked up by the dev server; it needs no
  stats source. Sendwend never hears bounces or complaints, so with
  `postgresStats` the studio reads them from the provider's suppression list,
  with the key the test send uses (`RESEND_API_KEY`, `CLOUDFLARE_ACCOUNT_ID` +
  `CLOUDFLARE_API_TOKEN`, or the AWS variables; `SENDWEND_FEEDBACK_PROVIDER`
  picks one, `off` turns it off). The key has to be allowed to read the list:
  a Resend key with full access, a Cloudflare token with Email Sending Read or
  Write, AWS credentials with `ses:ListSuppressedDestinations`. One that is
  not gets a banner saying what to change. The list is the provider account's,
  so mail sent without Sendwend counts too, and each address is counted on the
  day it was added.
- **Templates** (`/templates`, `/templates/$key`) — every email and push
  template your workflows reference, derived from IR and found by id; an
  email and a push sharing an id stay two templates. Each renders
  from its `preview` props, validated against its schema exactly as a send
  would be; a props editor tries other values in memory, and a refusal lists
  the failing fields. A template whose `locale` prop is an enum
  gets a menu of its languages there. Emails render through `@react-email/render`, pushes as
  iOS and Android notifications. Known difference: the
  studio renders with `@react-email/render`, while the Worker's
  `registryRenderer` uses react-dom's static markup, so whitespace and
  attribute order in the HTML can differ slightly — what the email says and
  how it is laid out does not. The template's from, reply-to, subject and
  unsubscribe link are shown above the preview. The dark preview shows the
  email's own `prefers-color-scheme: dark` styles; one that has none is
  inverted, roughly as clients that force dark do.
- **Segments** (`/segments`, `/segments/$name`) — the discovered segments, with
  size and membership when `stats` provides them.

The interface's language and theme are at the foot of the sidebar.

## Options

```
dev
-p, --port <port>    Port to listen on (default 4321)
-c, --config <path>  Project file (default ./workflow.config.ts)
-s, --stats <path>   Stats source (default ./workflow.stats.ts, if present)
    --open           Open the browser on start

generate
-o, --out <file>     Where the drizzle schema file goes
    --check          Fail when the file is out of date, write nothing

plan
-d, --database-url   The engine's database (default $DATABASE_URL)
```

## How it is built

- **TanStack Router** drives the studio, so every view is a shareable URL.
  Routes are defined in code rather than by file convention — the studio ships
  inside a package, and a generated `routeTree.gen.ts` would have to be written
  into a consumer's `node_modules`.
- **TanStack Query** owns every read from your `stats` source and the email
  rendering, with `QueryCache.onError` wired to a toast: a failing stats call
  looks nothing like "no data configured".
- **sonner** for toasts, styled to match the canvas.
- The one dev-server endpoint (`GET /__studio/node`, which maps a node back to
  its line on disk) only answers same-origin requests: it reads your source, so
  a page you merely visit must not be able to reach it. Everything else under
  `/__studio` answers 404.

## Embedding

Routes fetch, components render — so the exported components carry no router
and no query client, and a host app can mount them directly:

```tsx
import { WorkflowCanvas, TemplatesPage, WorkflowList, MetricCard } from '@sendwend/studio';
```

The host keeps ownership of its own URL and data fetching.

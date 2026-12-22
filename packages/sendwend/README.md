# sendwend

Code-first customer journeys. Workflows are written as TypeScript, compiled to a
versioned IR, and executed by a single generic runner: the IR is data, so one
deployed host runs every journey. Events and profile fields are typed by a
shared Zod contract, messages are typed templates (React email, push, Slack,
Discord), and the host is a Cloudflare Worker on Cloudflare Workflows, an AWS
Lambda durable function or a plain Node process, with its data in your own
Postgres.

**[Documentation](https://sendwend.com/docs)** ·
[Quickstart](https://github.com/sendwend/sendwend/tree/main/examples/node-quickstart) ·
[Example journeys](https://sendwend.com/workflows) ·
[GitHub](https://github.com/sendwend/sendwend)

This README is the package reference. The guides on sendwend.com cover the same
ground step by step.

```ts
const welcome = workflow({
  id: 'welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
})
  .email(email.getting_started, { name: u.name })
  .delay('3 days')
  .waitUntil(performed(e.activated), {
    timeout: '7 days',
    onTimeout: (w) => w.email(email.nudge, { name: u.name }),
  });
```

## Install

```bash
pnpm add sendwend zod
```

The peer dependencies are optional; install the ones the subpaths you use need:

| Peer                 | Needed by                                                        |
| -------------------- | ---------------------------------------------------------------- |
| `react`, `react-dom` | `sendwend/react-email`, and `sendwend/cloudflare`, which uses it |
| `postgres`           | `sendwend/postgres-js`                                           |

Email components are usually written with `@react-email/components`, and the
Worker is developed and deployed with Cloudflare's [`cf` CLI](https://www.npmjs.com/package/cf)
(`cf dev`, `cf deploy`), configured in `cloudflare.config.ts`.

## Quick start

A project has one contract, a set of templates, the workflows, and one
`workflow.config.ts` that registers all of it. The compiler, the Worker and the
Workflow Studio (`@sendwend/studio`) all read that one object.

### 1. The contract

The events journeys react to and the profile fields they read, as Zod schemas.
Put it in a module both the producer (your api) and the Worker can import.

```ts
import { defineContract } from 'sendwend';
import { email, looseObject, number, optional, strictObject, string } from 'zod/mini';

export const contract = defineContract({
  events: {
    login: looseObject({ method: string() }),
    purchase: looseObject({ transaction_id: string(), currency: string(), value: number() }),
  },
  profile: strictObject({ email: optional(email()), name: string() }),
  subscriptions: { topics: ['promotions', 'newsletter', 'tips'] },
});

/** The DSL's reference tables: `e.login`, `u.name`. */
export const e = contract.events;
export const u = contract.user;
```

Event payloads are object schemas (`looseObject` keeps extra analytics fields).
The profile is a flat object of string, number, boolean, enum and literal
fields. Defaults, transforms, coercion and custom refinements are refused when
the contract is defined, because input and output must mean the same JSON.

**A profile field's schema checks what is written, not that it was written.**
The profile is merged a patch at a time (`identify`), so `name: string()` means
"a name, when there is one, is a string": a user nobody has sent a name for has
none, and `null` removes one. The DSL takes the declaration at its word and
types `u.name` as a `string`, which holds only if your app writes the field for
every user a journey can reach (at sign-up, say). Where it does not — a sign-in
that gives no name, an event that arrives before the first `identify`, a
visitor — declare the field `optional(string())`: `u.name` is then
`string | undefined`, a template whose prop is required no longer compiles with
it, and the template says what to show instead. The engine fills no defaults.

`subscriptions.topics` lists the subscription topics: content categories
("offers", "tips"), not channels — ids only (a plain token; the app's i18n gives
them names). A plain array literal is enough: `defineContract` keeps the
literals, and the union they form types every email and push template's
`topic`, the config and `JourneyClient.subscriptions`. A user opts out of a
topic per channel (the preference page is topic × channel), or of a whole
channel; the engine keeps that record and is the one source of truth for it
(see [Email](#email), [Push](#push) and [`JourneyClient`](#journeyclient)).
Leave the field out when every email and push is transactional.

#### Preset profile fields

A profile is your own schema, but a few names have a meaning here. None is required; use these names
for these things.

| Field                                           | What reads it                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `email`                                         | The engine: where emails go. The Studio shows it beside the name.                                                                           |
| `time_zone`                                     | The engine: an IANA id (`Asia/Shanghai`) for `timeWindow({ tz: 'user' })`; UTC without one.                                                 |
| `locale`                                        | The language to write to the person in, such as `zh-CN`: what your app has as `user.locale`. The Studio shows it with their name and email. |
| `name`, or `first_name` and `last_name`         | The Studio: what a person is called.                                                                                                        |
| `picture`                                       | The Studio: the URL of their avatar.                                                                                                        |
| `company`, `country`, `region`, `city`, `utm_*` | The Studio: their place in the profile; a two-letter `country` gets its flag.                                                               |

`locale` is the one name for a person's language: nothing reads `language` or `lang`. Declare it as an
enum of the languages your templates are written in, and pass it to each template that has more than
one:

```ts
import { enum as _enum, optional, strictObject, string } from 'zod/mini';

profile: strictObject({ name: string(), locale: optional(_enum(['en-US', 'zh-CN'])) }),

// in the workflow
.email(welcome, { name: u.name, locale: u.locale })
```

**Map the language to one of these before you report it**, or leave it out: a value outside the enum is
refused, and with it the whole `ingest` call, its events included, so a sign-up in `fr-FR` would start
no journey at all.

The engine never passes `locale` by itself. A template that takes a `locale` prop of that enum gets a menu of
its languages in the Studio's preview.

### 2. Templates

One object per template, identified by its own `id` (unique per channel): the
IR, the manifest, every send and the studio name it by that id, so keep it
stable and rename `title` instead. Its strict Zod `props` schema is the only
source of the props type: the DSL's arguments, the `preview` and the component
are all derived from it, and every send parses the props against it first.

```ts
// src/contract.ts (continued): the template factories bound to the contract
export const { emailTemplate, pushTemplate } = templatesFor(contract);
```

```tsx
// src/email/welcome.tsx
import { Html, Text } from '@react-email/components';
import { strictObject, string } from 'zod/mini';
import { emailTemplate } from '../contract';

export default emailTemplate({
  id: 'welcome',
  transactional: true,
  from: { email: 'noreply@acme.test', name: 'Acme' },
  title: 'Welcome',
  props: strictObject({ name: string() }),
  subject: 'Welcome aboard',
  preview: { name: 'John Doe' },
  component: ({ name }) => (
    <Html>
      <Text>Welcome, {name}! Create your first project; it takes a minute.</Text>
    </Html>
  ),
});
```

Every email and push template says what it is: `topic: 'tips'` (a topic the
contract declares, which the user can opt out of on that channel) or
`transactional: true` (a receipt, a code, an invite: sent whatever they opted
out of; for an email, with no unsubscribe link). Leaving both out, or giving
both, is a type error and a compile error, and the error says so in words.
`templatesFor(contract)` gives the factories with the topic typed by the
contract, so a topic it does not declare is an error at the template's own
`topic` line, in the editor and when the module loads; the bare `emailTemplate`
/ `pushTemplate` from `sendwend` are for a project without a contract
(transactional templates only), and the compile checks every template again.

Gather them per channel; the workflows send the definitions and the config
registers the whole:

```ts
// src/email/index.ts
import tip from './tip';
import welcome from './welcome';

export const email = { welcome, tip };
```

```ts
// src/templates.ts
import { email } from './email';

export const templates = { email };
```

`tip.tsx` is written the same way, with `topic: 'tips'`, and so is a
`pushTemplate`. The property names are JavaScript names only. `.email(email.welcome, props)` checks `props`
against that template's schema, and a push template is not accepted where an
email is. The compile refuses an id registered twice in a channel, a workflow
sending a definition other than the one registered under its id, and a topic
the contract does not declare (with a `contract` in the config, the editor
refuses it first).

### 3. A workflow

```ts
// src/workflows/welcome.ts
import { not, performed, trigger, workflow } from 'sendwend';
import { e, u } from '../contract';
import { email } from '../email';

export const welcomeSeries = workflow({
  id: 'welcome_series',
  reentry: { mode: 'never' },
  name: 'Welcome series',
  trigger: trigger.event(e.login),
  goal: { condition: performed(e.purchase), within: '7 days' },
})
  .email(email.welcome, { name: u.name })
  .delay('2 days')
  .branch([not(performed(e.purchase)), (w) => w.email(email.tip, { name: u.name })]);
```

`id` is wire identity (instances, the entry ledger and stats are keyed on it),
so rename `name` instead.

### 4. The config

```ts
// workflow.config.ts
import { defineConfig } from 'sendwend';
import { contract } from './src/contract';
import { templates } from './src/templates';
import { welcomeSeries } from './src/workflows/welcome';

export default defineConfig({
  title: 'Workflow Studio · Acme',
  contract,
  workflows: [welcomeSeries],
  templates,
  email: { unsubscribeUrl: 'https://acme.test/unsubscribe' },
  runtime: {
    development: { timeScale: 600, logMessages: true },
    production: { timeScale: 1, logMessages: false },
  },
});
```

### 5. The Worker

```ts
// src/index.ts
import { type JourneyEnv, emailTransport, journeyWorker } from 'sendwend/cloudflare';
import { postgresJsStore } from 'sendwend/postgres-js';
import config from '../workflow.config';

interface Env extends JourneyEnv {
  HYPERDRIVE: { connectionString: string };
  EMAIL: NonNullable<JourneyEnv['EMAIL']>;
}

const journeys = journeyWorker<Env>({
  config,
  store: (env, database) => postgresJsStore(env.HYPERDRIVE.connectionString, database),
  email: (env) => emailTransport({ binding: env.EMAIL }),
});

/** The Workflow class that `cloudflare.config.ts` exports and binds as `JOURNEY`. */
export const AcmeJourneyRunner = journeys.Runner;

export default { fetch: journeys.fetch, scheduled: journeys.scheduled };
```

`store` names the engine's Postgres (here through Hyperdrive); create its tables
first (see [Postgres](#postgres)).

```ts
// cloudflare.config.ts
import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'acme-workflow',
    compatibilityDate: '2026-09-12',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    triggers: [triggers.scheduled({ schedule: '*/15 * * * *' })],
    env: {
      JOURNEY: bindings.workflow({
        name: 'acme-journey',
        worker: 'acme-workflow',
        exportName: 'AcmeJourneyRunner',
      }),
      HYPERDRIVE: bindings.hyperdrive({ id: '<hyperdrive id>' }),
      EMAIL: bindings.sendEmail(),
      ENVIRONMENT: bindings.text('production'),
      WORKFLOW_ORIGIN: bindings.text('https://workflow.acme.test'),
      API_TOKEN: bindings.secret(),
    },
    exports: { AcmeJourneyRunner: exports.workflow({ name: 'acme-journey' }) },
  },
});
```

`cf dev` and `cf build` run Vite with `@cloudflare/vite-plugin` (a `vite.config.ts` with
`plugins: [cloudflare()]`); `npx cf migrate` converts an existing `wrangler.jsonc`.

### 6. Deploy

```bash
cf deploy --secrets-file .secrets.production   # holds API_TOKEN=…; keep it out of git
curl -X POST https://workflow.acme.test/bundle/deploy -H "authorization: Bearer $API_TOKEN"
```

Later deploys keep the secret; change it with `cf workers secrets update API_TOKEN`.
`POST /bundle/deploy` compiles the config the Worker was built with and swaps
the routing table. Run it after every deploy that changes a journey. Before
`cf deploy`, `sendwend plan --database-url $DATABASE_URL` checks the
bundle against the journeys still running (see [Versioning](#versioning)).

### 7. Send events

From the service that knows what users do:

```ts
import { contract } from '@acme/workflow-contract';
import { JourneyClient } from 'sendwend/client';

export const journeys = new JourneyClient({
  contract,
  origin: 'https://workflow.acme.test',
  token: process.env.WORKFLOW_API_TOKEN,
});

await journeys.ingest({
  userId: user.id,
  profile: { email: user.email, name: user.name },
  events: [{ event: 'login', payload: { method: 'google' }, id: `login-${session.id}` }],
});
```

Identify the properties a journey reads before the event that starts it.

## The three planes

| Plane     | What it is                                 | Where it lives        |
| --------- | ------------------------------------------ | --------------------- |
| Authoring | The DSL, compiled to IR by `compileBundle` | `sendwend`            |
| Execution | The interpreter, over abstract ports       | `sendwend/engine`     |
| Adapter   | Cloudflare bindings, ingest, runner        | `sendwend/cloudflare` |

The interpreter never touches a database or a network. Everything it needs
arrives through the ports in `engine/ports.ts`, which is what makes a journey
testable without deploying one.

## Authoring

Chained calls and condition expressions build a serializable graph, never
runtime code. Sub-flow callbacks run exactly once, while the workflow is
defined, and runtime values are always references (`u.xxx`), not closures.

### Reference tables

`contract.events` and `contract.user` are the typed reference tables: `e.purchase`
is an event reference, `u.name` a profile reference (`u.userId` is always
there). Without a contract, build them from TypeScript types:

```ts
import { event, user } from 'sendwend';

const e = event<{ demo_signup: Record<never, never>; demo_purchase: { value: number } }>();
const u = user<{ userId: string; email: string; plan: string }>();
```

### `workflow(definition)`

| Option        | Meaning                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`          | Wire identity; never rename it for readability                                                                      |
| `trigger`     | A `trigger.xxx()` asset                                                                                             |
| `reentry`     | Required: whether a user may enter again — see [Re-entry](#re-entry)                                                |
| `goal`        | A condition, or `{ condition, within?, exitOnMatch? }`; exits on match by default                                   |
| `exitWhen`    | Leave without counting as a conversion (unsubscribed, no longer eligible)                                           |
| `status`      | `'running'` (the default), `'draft'`, `'stopped'` or `'archived'` — see [Drafts and stopping](#drafts-and-stopping) |
| `name`        | Studio label; metadata, outside the hash                                                                            |
| `description` | One line on what the flow does; metadata, outside the hash                                                          |

The goal is checked before each node runs. A `performed()` inside a goal counts
from workflow entry, so earlier history cannot satisfy it.

### Drafts and stopping

`status: 'draft'` is a workflow not live yet: the Studio shows its graph,
numbers and previews, and a deploy carries its IR without a trigger route, so
nobody enters. Removing the line (or writing `'running'`) and deploying puts it
live.

`status: 'stopped'` keeps a workflow deployed but takes it off its trigger:
nobody new enters, and the journeys already in it run on to their end, on the
version they entered on. It is the same in every trigger: an event, a segment
entry or a date starts nothing while it is stopped.

```ts
workflow({ id: 'checkout_recovery', trigger, reentry: { mode: 'never' }, status: 'stopped' });
```

- **Starting it again** is removing the line (or writing `'running'`) and
  deploying. Nobody who qualified while it was stopped enters then: an event
  that arrived meanwhile is not replayed (though one the producer retries
  after the restart is routed like a new one), a segment member who joined meanwhile
  is already a member. A date that passed meanwhile is not run either, with
  one exception: when the workflow was deployed running before that date and
  starts again within a day of it, the date runs late, as it would for a sweep
  that missed it.
- **The hash.** `'running'` leaves the IR as it was, so adding the option to a
  running workflow changes nothing. `'stopped'` is part of the content, so
  `plan` reports the workflow `changed` with `fields: ['status']`, and starting
  it again returns it to the hash it had.
- **Retiring it** for good is `status: 'archived'`: stopped like `'stopped'`,
  and kept in the code for its history. The Studio's list leaves archived
  workflows out unless its status filter asks for them, and shows a stopped
  one as Stopping while anyone is still in it, then Stopped. Removing a
  workflow from the config also stops it, but the Studio no longer shows it.

There is no stop that ends the journeys in it at once yet.

### Triggers

```ts
trigger.event(e.login);
trigger.event(e.purchase_failed, (p) => notInArray(p.code, ['CHECKOUT_CANCELED']));
trigger.event(e.sign_up, { filter: exists(u.email) });
trigger.enters(dormant7d);
trigger.date('2026-12-25 09:00:00', { filter: purchaser });
trigger.webhook();
```

- `event` takes an optional payload `where` (typed by the event) and a profile
  `filter`; the user enters only when the event fired and both hold.
- `enters` starts the journey when a user goes from not matching a named
  segment to matching it. Every write about a user (an event, an identify, a
  device, a subscription) re-evaluates, in the same transaction, the segments
  whose conditions read what it changed; a user's first write evaluates them
  all. A condition that can turn by the clock alone (`within`, an inactivity
  window) records when it next can, and the segment sweep (the cron trigger)
  re-checks it then. (`trigger.segment` is its earlier name, still accepted.)
- `date` starts a journey, once, for every known user its `filter` holds for
  when the time comes (below).
- `webhook` compiles and deploys, but is not routed by the runtime yet: deploy
  lists it in `unrouted`.

#### A send at a time

```ts
workflow({
  id: 'black_friday',
  reentry: { mode: 'never' },
  trigger: trigger.date('2026-11-27 09:00:00', { filter: purchaser }),
}).email(email.black_friday, { name: u.name });
```

At that time (UTC) every known user the `filter` holds for enters — asked when
the sweep reaches them, not from a membership kept beforehand, so someone who has been a purchaser for three years enters like
one who became one yesterday. Without a `filter`, every known user does.
Visitors do not.

- **The sweep does the starting.** The send begins at the first sweep (the cron
  trigger) at or after the time, so a 15-minute cron starts it within 15
  minutes. It goes through the audience a page of 500 at a time and keeps its
  place in the store: a sweep spends about 30 seconds on it and the next one
  carries on, and one that is cut off loses nobody and repeats nobody. A large
  audience therefore takes several sweeps; run the cron more often around a
  big send if that matters.
- **A time runs once.** The run is identified by the workflow and the time.
  Redeploying does not repeat it, and a deploy that lands just after the time
  does not cancel it. Changing the time is another run, and who enters again
  is the workflow's `reentry` policy.
- **A time already past when the trigger is first deployed is not run**, and
  neither is one that no sweep picked up within a day (a cron that was off):
  a send that is that late is not the one that was scheduled.
- **A start that fails is retried.** The page it was on is done again by the
  next sweep (whoever already entered is skipped), other date triggers that
  are due go on meanwhile, and a user who still cannot be started a day after
  the time is passed over.
- **The filter is checked before an instance exists.** A user it turns away
  has not entered: no Workflow instance, nothing held against `reentry`,
  nothing in the entry counts. That is the difference from a `filter` step.
- The journey's entry time is the trigger's, and its trigger carries no
  payload.

#### A send someone launches

```ts
// src/broadcasts/product-update.ts
export const productUpdate = broadcast({
  id: 'product_update',
  audience: purchaser, // every known user without one
}).email(email.product_update, { name: u.name, code: 'XMAS25' });

// sendwend.config.ts
defineConfig({ workflows: [welcomeSeries], broadcasts: [productUpdate], segments: [purchaser] });
```

A broadcast is defined like a workflow, with the same steps after it, but it has no trigger: a
person starts it. It goes under the config's `broadcasts`, not `workflows` (the compile refuses
one in the other's list), and its id is unique across both. Its `reentry` is `{ mode:
'after_exit' }` unless it says otherwise: each launch reaches everyone again, except someone
still on the journey of an earlier one. Underneath, a launch runs as a `trigger.date` whose time
is chosen after the deploy. Deploying it sends nothing. The content and the audience stay in the code, reviewed like any other change; when to
send is an operation:

```ts
const { data } = await journeys.broadcasts.preview('product_update'); // { audience: 12345 }
await journeys.broadcasts.launch('product_update', {
  confirm: data.audience, // what the preview said
  at: '2026-12-02T09:00:00Z', // optional: now when absent, at most 90 days ahead
});
await journeys.broadcasts.get('product_update'); // every launch: scheduled, sending, done, canceled
await journeys.broadcasts.cancel('product_update'); // the launch under way stops
```

or from the Studio and a terminal: the broadcast's Studio page shows its audience now, per time
zone, and the command that launches it with that count, `sendwend broadcast launch
product_update --confirm 12345` (the host is `--origin` or `$WORKFLOW_ORIGIN`, the bearer
`$API_TOKEN`; without `--confirm` it prints the count and launches nothing).

- **A launch confirms the audience.** It counts the audience again and is refused
  (`audience_changed`) when it differs from `confirm` by more than a tenth, so a filter that
  went wrong between the preview and the launch cannot reach far more people than agreed to.
  The count is everyone the filter holds for, before opt-outs. It is refused too
  (`broadcast_changed`) when the workflow live in the database, or a segment its filter reads,
  is not the one counted: a deploy came between, or this instance still serves an older
  bundle during a rollout.
- **From its time it runs as a date trigger does**: the sweep starts a journey for each user
  the filter holds for then, a page at a time, and the entry ledger starts each person once per
  launch. A deploy while a launch is scheduled or sending keeps it. A run the workflow had
  before it was a broadcast (a date trigger's) is closed when it is deployed as one, so it
  sends nothing.
- **One launch at a time.** Another is refused (`broadcast_running`) until the one under way
  is done or cancelled. A cancel stops the pages still to come; journeys already started run on.
- **Each launch is a new occurrence for `reentry`**: `{ mode: 'never' }` sends each person one
  launch ever, `after_exit` or `concurrent` reaches them at every launch.
- Launches are kept in the date trigger's run table, so this needs no migration. A launch takes
  no data of its own yet: what it sends is what the code says.

#### Entering a segment is not being in it

`trigger.enters(s)` looks forward. Whoever already matches `s` when it is first
deployed — or when its condition changes, or that of a segment it is built on —
is recorded as a member and starts nothing: they did not enter, they were
there. The sweep after the deploy does the recording, in a pass over every
user (one sweep for most audiences, several for a large one: below); from the
moment that pass completes, a user who newly matches enters. Until then a user
who matches on their own activity is recorded the same way.

So a deploy never starts journeys in bulk, and the outcome does not depend on
whether the segment happened to exist before its trigger did.

A segment named in a condition is a different question and has no such rule: a
trigger's `filter`, a `branch` or a `waitUntil` on `s` asks each user whether
they match **now**, long-standing members included.

```ts
trigger.enters(dormant7d); // whoever goes quiet from here on
trigger.event(e.session_start, { filter: purchaser }); // every purchaser, at their next session
```

#### Reading the triggering event

`trigger.event()` returns a handle on the event that started the journey. Its
`payload` is a table of that event's fields, typed by the event, and a field
can go wherever a profile property can: a predicate, a message prop, an
emitted payload, an action argument.

```ts
const checkout = trigger.event(e.begin_checkout);

workflow({ id: 'checkout_recovery', reentry: { mode: 'never' }, trigger: checkout })
  .delay('1 hour')
  .branch([gte(checkout.payload.value, 100), (w) => w.email(email.vip_offer)], (w) =>
    w.email(email.reminder)
  )
  .email(email.cart_summary, {
    total: checkout.payload.value,
    currency: checkout.payload.currency,
  });
```

- **It is a snapshot.** The journey reads the payload it entered with, for as
  long as it runs. A second `begin_checkout` a day later changes nothing a
  running journey reads (whether it starts another journey is the `reentry`
  policy's business).
- **Scalars only.** A nested field is reached by its path
  (`checkout.payload.cart.items`); an object or an array is not a value, and
  reads as missing. A field the event left out reads as missing too, as an
  unset profile property does.
- **Only in the workflow the trigger starts.** `compileBundle` refuses a
  reference taken from another trigger, one in a workflow with a segment, date
  or webhook trigger (they carry no payload), and one in a segment or a trigger
  `filter` (neither runs inside a journey: test the event with the trigger's
  `where`). With a contract, `compileConfig` also checks that every field read
  is one the event declares.
- To act on an event that arrives _during_ the journey, use
  `performed(e.purchase, (p) => gte(p.value, 100))` in a `waitUntil` or a
  `branch`: that tests the event log, not the trigger.

### Steps

| Step                                          | What it does                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `.email(email.k, props)`                      | Send an email                                                             |
| `.push(push.k, props, { devices? })`          | Push to every device of the user, or only the `'latest'`; skipped if none |
| `.slack(slack.k, props)`                      | Post to a Slack incoming webhook                                          |
| `.discord(discord.k, props)`                  | Post to a Discord webhook                                                 |
| `.sms()`, `.inApp()`, `.survey()`             | Message nodes with no built-in sender (see [Channels](#channels))         |
| `.prefer([first, second], props, { label? })` | One push and one email: the first the user is reachable on                |
| `.delay('1 day')`                             | Sleep; `{ min, max }` sleeps a random time in between                     |
| `.timeWindow({ days?, between, tz? })`        | Hold until inside a weekly window                                         |
| `.waitUntil(condition, opts)`                 | Wait for a condition, or time out                                         |
| `.branch(label?, ...arms)`                    | First-match branch; rejoins the main line afterwards                      |
| `.filter(condition, { reason? })`             | Exit unless the condition holds                                           |
| `.cohort(arms, { key? })`                     | Random A/B split; weights sum to 100                                      |
| `.exit(reason?)`                              | End the journey; inside an arm, do not rejoin                             |
| `.sendEvent(e.x, payload?)`                   | Emit an event, which may trigger another workflow                         |
| `.run(action, args)`                          | Run a custom action inside a durable step                                 |
| `.use(fragment)`                              | Splice a `flow(...)` fragment in place                                    |

Props may reference the profile (`{ name: u.name }`); references resolve at send
time and are parsed by the template then. A reference the user has no value
for is passed as absent: a template that requires the prop refuses it, the
message is not sent and the journey fails there without a retry, with an error
that names the field (`props.name reads profile field 'name', which this user
has no value for`). Either the data is missing or the field should have been
declared optional (see the contract above). Durations are typed literals such as
`'30 minutes'`, `'1 day'` or `'2 weeks'`, so a typo does not compile.

**prefer** is sugar for the branch it compiles to: the choice is made once when
the step is reached, and a first choice that fails to send retries as itself.
Both templates must declare the same props type.

```ts
workflow({ id: 'welcome_series', reentry: { mode: 'never' }, trigger: trigger.event(e.login) })
  .email(email.welcome, { name: u.name })
  .delay('1 day')
  .prefer([push.tip_push, email.tip], { name: u.name }, { label: 'tip by channel' });
```

**timeWindow** takes `between: ['09:00', '17:00']` (24-hour, leading zeros, not
overnight), `days` (all week by default) and `tz`: `'user'` (the default) reads
the profile's `time_zone` property, an IANA id, falling back to UTC when it is
invalid; any other string is a fixed IANA zone.

**waitUntil** continues on the main line once the condition holds. On timeout it
does `onTimeout`: `'continue'` (the default), `'exit'`, or a sub-flow. A
`performed()` inside it counts from the moment the wait began.

```ts
workflow({
  id: 'notification_optin',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.login),
}).waitUntil(
  or(
    reachable('push'),
    performed(e.notification_permission, (p) => eq(p.status, 'granted'))
  ),
  {
    timeout: '1 day',
    onTimeout: (w) => w.email(email.enable_notifications, { name: u.name }),
  }
);
```

**branch** arms are `[condition, sub-flow]` tuples; a bare sub-flow in last
position is the default arm. With no match and no default, execution
continues.

```ts
workflow({
  id: 'nps_followup',
  reentry: { mode: 'after_exit' },
  trigger: trigger.event(e.nps_sent),
}).branch(
  'by score',
  [
    performed(e.nps_sent, (p) => gte(p.score, 9)),
    (w) => w.delay('1 day').email(email.review_ask, { name: u.name }),
  ],
  [
    performed(e.nps_sent, (p) => lte(p.score, 6)),
    (w) => w.slack(slack.nps_detractor, { name: u.name }).exit('handed to support'),
  ]
);
```

**cohort** arm names are letters, digits, `_` and `-`, not starting with a
digit, and weights have at most two decimals. Set `key` for any experiment you
intend to read: bucketing then hashes `userId:key`, so assignments survive
edits to the workflow.

```ts
workflow({
  id: 'checkout_recovery',
  reentry: { mode: 'after_exit', cooldown: '7 days' },
  trigger: trigger.event(e.begin_checkout),
})
  .delay('1 day')
  .cohort(
    {
      discount: { weight: 50, flow: (w) => w.email(email.offer_discount, { name: u.name }) },
      social_proof: { weight: 50, flow: (w) => w.email(email.offer_reviews, { name: u.name }) },
    },
    { key: 'checkout_offer_v1' }
  );
```

**sendEvent** carries scalar fields only (literals or `u.xxx`), and the event is
checked against the contract like any ingested one. A self-triggering `sendEvent`
re-enters only as the workflow's `reentry` allows: not under `never`, and not under
`after_exit` either (the event arrives while the instance still runs); `concurrent`
with a `cooldown` makes it a periodic flow.

**run** executes a custom action. The IR records only its name, args and a hash
of its code; the implementation ships in the Worker and is registered through
the config's `actions`. It is retried on throw, so pass `ctx.idempotencyKey` to
any external side effect.

```ts
import { action } from 'sendwend';

export const issueCoupon = action<{ code: string }>('issue_coupon', async ({ code }, ctx) => {
  await billing.issueCoupon({ code, userId: ctx.userId, idempotencyKey: ctx.idempotencyKey });
});

workflow({ id: 'winback', reentry: { mode: 'never' }, trigger: trigger.enters(dormant7d) }).run(
  issueCoupon,
  {
    code: '15OFF',
  }
);
```

**flow** names a reusable fragment, for `.use()` or as a branch arm. Each use
gets its own copy:

```ts
const officeHours = flow((w) =>
  w.timeWindow({ days: ['mon', 'tue', 'wed', 'thu', 'fri'], between: ['09:00', '17:00'] })
);
```

### Conditions

| Function                                          | Meaning                                                           |
| ------------------------------------------------- | ----------------------------------------------------------------- |
| `eq`, `ne`                                        | Equal / not equal                                                 |
| `gt`, `gte`, `lt`, `lte`                          | Ordered comparison (string or number)                             |
| `between`, `notBetween`                           | Inclusive range                                                   |
| `inArray`, `notInArray`                           | Membership in a list                                              |
| `exists`, `notExists`                             | Property present / absent                                         |
| `contains`, `notContains`                         | Substring (string)                                                |
| `performed(e.x, where?, { within?, count? })`     | Did the event, optionally matching, in a window, at least N times |
| `reachable(channel)`                              | Push: has a registered device; other channels: has the address    |
| `and`, `or`, `not`                                | Combinators; nest freely                                          |
| `segment({ id, condition, name?, description? })` | A named condition: reusable, swept, usable as a trigger           |

Predicates take a profile reference (`eq(u.platform, 'ios')`), or, inside a
`where`, a payload reference (`(p) => gt(p.value, 100)`). Values are typed by
the reference, so `eq(u.platform, 'ios ')` against an enum does not compile.
"Did not do" is `not(performed(...))`.

```ts
export const dormant7d = segment({
  id: 'dormant_7d',
  name: 'Dormant (7d)',
  condition: and(performed(e.login), not(performed(e.login, { within: '7 days' }))),
});
```

Segments a workflow references must be passed in the config's `segments`, or
the compile fails.

## Channels

### Email

`emailTemplate({ id, topic | transactional, from, replyTo?, unsubscribeUrl?, title, description?, props, subject, preview, component })`
declares one. The Worker renders it with `sendwend/react-email` (React's
streaming renderer, which waits for react-email's `<Tailwind>`) and sends it
through the host's email transport, from the template's own `from`:

```ts
// src/email/tip.tsx
export default emailTemplate({
  id: 'tip',
  topic: 'tips',
  from: { email: 'noreply@acme.test', name: 'Acme' },
  replyTo: { email: 'support@acme.test', name: 'Acme Support' }, // left out: no Reply-To
  title: 'Weekly tip',
  props: strictObject({ name: string() }),
  subject: 'One thing to try this week',
  preview: { name: 'John Doe' },
  component: ({ name }) => <Layout name={name}>…</Layout>,
});
```

`subject` is a string, or a function of the parsed props — the same props the
component renders with — for a subject that follows the recipient's language
(or names them). Map the profile's locale into a prop in the workflow, and the
subject and body read it alike:

```ts
import { enum as _enum, optional, strictObject, string } from 'zod/mini';

export default emailTemplate({
  id: 'welcome',
  transactional: true,
  from: 'noreply@acme.test',
  title: 'Welcome',
  props: strictObject({ name: string(), locale: optional(_enum(['en-US', 'zh-CN'])) }),
  subject: ({ name, locale }) => (locale === 'zh-CN' ? `${name}，欢迎加入` : `Welcome, ${name}`),
  preview: { name: 'John Doe', locale: 'en-US' },
  component: ({ name, locale = 'en-US' }) => <Welcome name={name} locale={locale} />,
});

// in the workflow: .email(welcome, { name: u.name, locale: u.locale })
```

Like a push template's `content`, it is synchronous and pure, runs where the
email renders (never in the IR), and must return a non-empty string: the
declaration checks it against `preview`, and a send whose props make it empty
fails validation.

Every template is one of two kinds, by type: a **topic** email names one of the
contract's `subscriptions.topics`, and a **transactional** email says
`transactional: true` (and takes no `unsubscribeUrl`). The kind decides what
the engine does before and after the send:

| Email         | Before sending                                                 | Unsubscribe link, `List-Unsubscribe`  |
| ------------- | -------------------------------------------------------------- | ------------------------------------- |
| topic         | skipped when the user opted out of that topic, or of all email | yes                                   |
| transactional | always sent (a receipt, a code, an invite)                     | none, whatever `email.unsubscribeUrl` |

There is no global sender: share addresses through a module of your own. A
topic email's unsubscribe link is the template's `unsubscribeUrl`, else the
config's `email.unsubscribeUrl`, else none; its preferences link is the config's
`email.preferencesUrl` with the copy's message id, when the copy has one; a
transactional email never has either (`resolveEmail` is the rule). A layout
reads them from the render, never from a constant, so a template's own URL
reaches its HTML and each copy's link names that copy; the resolved `topic` is
there too, for a line like "you get these because you subscribed to tips":

```tsx
import { useEmailContext } from 'sendwend/email-context';

const { unsubscribeUrl, preferencesUrl } = useEmailContext();
{
  preferencesUrl !== undefined && <Link href={preferencesUrl}>Email preferences</Link>;
}
{
  unsubscribeUrl !== undefined && <Link href={unsubscribeUrl}>Unsubscribe</Link>;
}
```

```ts
// workflow.config.ts
email: {
  unsubscribeUrl: 'https://acme.test/unsubscribe', // templates without their own
  preferencesUrl: 'https://acme.test/settings/email', // the app's preference page
  tracking: { quickClickMs: 1_000 }, // the default
},
```

The transport is the host's `email` option, chosen independently of where the
workflow runs. Rendering, tracking and the tracked-link commit happen before it,
the same for every provider (`EmailSender`):

Every provider exports the same `emailTransport`; the import path picks the provider:

```ts
import { emailTransport } from 'sendwend/aws'; // Amazon SES
import { emailTransport } from 'sendwend/cloudflare'; // Cloudflare Email
import { emailTransport } from 'sendwend/resend'; // Resend
```

| Call                                                                    | Provider         | Import                |
| ----------------------------------------------------------------------- | ---------------- | --------------------- |
| `emailTransport({ binding })` — a Worker's `send_email`                 | Cloudflare Email | `sendwend/cloudflare` |
| `emailTransport({ accountId, apiToken })` — Cloudflare's REST API       | Cloudflare Email | `sendwend/cloudflare` |
| `emailTransport({ region, credentials? })` — SES v2, SigV4 over `fetch` | Amazon SES       | `sendwend/aws`        |
| `emailTransport({ apiKey })` — Resend's REST API over `fetch`           | Resend           | `sendwend/resend`     |

`sendwend/aws` and `sendwend/cloudflare` also carry their platform's host, so each fits its
own platform; `sendwend/resend` loads nothing platform-specific and runs anywhere (Worker,
Lambda, Node).

See [Email across platforms](#email-across-platforms) for a provider on another platform.

Without `credentials` the SES transport reads `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` /
`AWS_SESSION_TOKEN` at send time (a Lambda's execution role). Neither SES nor Cloudflare Email Service accepts an idempotency key, so the
engine itself keeps a copy from going out twice — see [Delivery guarantee](#delivery-guarantee).
Resend does: its transport sends the copy's key as `Idempotency-Key`, so a retry of a send
Resend already took (its answer lost on the way back) is not delivered again while Resend
remembers the key (24 hours).
A host whose workflows send email but that has no `email` option (nor a
`messages` override) fails when it is created, naming those workflows.

An email with an unsubscribe link also carries `List-Unsubscribe` (RFC 2369), so
a mail client's own unsubscribe button works. With reporting on (a Postgres store and
`WORKFLOW_ORIGIN`), it names the copy's one-click endpoint `/t/u/<message>`, together with
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058). Gmail and Yahoo require
one-click unsubscribe for bulk senders. The provider's POST there unsubscribes at once from
the email's topic; the same URL opened in a browser (and the email's own link) asks first, with
two buttons: the email's topic, and all email. Without reporting, the header names the
template's own unsubscribe link, with no one-click claim. Only https URLs are named, so a local
`http://` origin sends no header.

So a topic email carries two ways out, for two readers. The **header** is for the mail client:
`List-Unsubscribe` points at the Worker's own `/t/u/<message>`, which a one-click POST or the
Worker's plain confirmation page settles without the app. The **footer** is for the person:
`preferencesUrl` is the app's own page, branded, signed in or not, reached as
`https://acme.test/settings/email?m=<message id>` (the page's own query is kept, `m` set beside
it). The message id in `m` is how the page knows the recipient without a login: it is the
capability, an unguessable UUID that only ever reached that mailbox, the same trust `/t/u` runs
on. The page's API reads with `GET /subscriptions/by-message/<m>` and the bearer
(`journeys.subscriptions.get({ messageId })`), gets the recipient's record plus
`message: { channel, topic }` to highlight the topic that email belonged to, and writes with
`subscriptions.unsubscribe({ messageId })` / `subscriptions.subscribe({ messageId })`, which take
the copy's user, channel and topic. An id that names no copy (never sent, or erased with its user
by `/users/forget`) or a transactional one answers 404 on the read and is skipped on a write
(`unknown_message`), the rule `/t/u` applies: show the link as expired. The Worker
does not rate-limit these routes; the app's proxy does, as it sees fit. The link is tracked as
an ordinary click (`/t/l/...`), never as an unsubscribe: `preferencesUrl` must not share its
origin and path with `unsubscribeUrl` (or a template's own), and the config refuses one that
does. Without reporting (no Postgres reporting or no `WORKFLOW_ORIGIN`) there is no message id,
so `preferencesUrl` is `undefined` in the render and the footer shows nothing; a preview
(`GET /preview` and the studio) renders it with a placeholder id, `PREVIEW_MESSAGE_ID`.

What a user opted out of is the engine's record, per topic and channel: a topic email is
skipped while its topic (on email) or all email is opted out, a transactional email never is,
and `reachable('email')` reads the all-email opt-out only — a user unsubscribed from one topic
is still reachable, so an `exitWhen: not(reachable('email'))` fires on "all email", not on a
topic. An email opt-out says nothing about push: the same topic is opted out per channel. The
app reads and sets the record through `journeys.subscriptions` (`get`, `unsubscribe`,
`subscribe`; see [Subscriptions](#subscriptions)), which is how a signed-in preference page is
built: the engine holds the truth, the page shows it. The all-email opt-out masks every topic,
whatever its own flag says.

An email step refuses to send when the profile has no `email`.
`GET /preview/<id>?props=<JSON>` renders a template, with the subject in the
`x-subject` header.

#### Email across platforms

The provider does not have to match the platform. `sendwend/cloudflare` and `sendwend/aws` also
carry their platform's host, so a host on the other platform imports the transport alone from
`sendwend/transports`, where each one is named by its provider:

```ts
import {
  cloudflareEmailTransport,
  resendEmailTransport,
  sesEmailTransport,
} from 'sendwend/transports';
```

| Host               | Provider                | Call                                                |
| ------------------ | ----------------------- | --------------------------------------------------- |
| Cloudflare Worker  | Amazon SES              | `sesEmailTransport({ region, credentials })`        |
| Node or AWS Lambda | Cloudflare Email (REST) | `cloudflareEmailTransport({ accountId, apiToken })` |

Each is the same function as `emailTransport` on its provider's own path, with the same
options and delivery behaviour. `sendwend/cloudflare` loads `cloudflare:workers`, so it cannot
be imported outside a Worker; `sendwend/aws` loads the Lambda host and its optional peer
dependencies, which a Worker does not need. `sendwend/transports` loads neither. Resend needs
none of this: `sendwend/resend` runs everywhere.

A Worker that sends through SES. It has no execution role, so the credentials come from its
env (Worker secrets):

```ts
// src/index.ts (Cloudflare Worker)
import { type JourneyEnv, journeyWorker } from 'sendwend/cloudflare';
import { postgresJsStore } from 'sendwend/postgres-js';
import { sesEmailTransport } from 'sendwend/transports';
import config from '../workflow.config';

interface Env extends JourneyEnv {
  HYPERDRIVE: { connectionString: string };
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
}

const journeys = journeyWorker<Env>({
  config,
  store: (env, database) => postgresJsStore(env.HYPERDRIVE.connectionString, database),
  email: (env) =>
    sesEmailTransport({
      region: 'eu-west-1',
      credentials: {
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      },
    }),
});
```

A Lambda that sends through Cloudflare Email's REST API, with an API token allowed to send for
the account:

```ts
// src/aws.ts (AWS Lambda)
import { journeyLambda } from 'sendwend/aws';
import { postgresJsStore } from 'sendwend/postgres-js';
import { cloudflareEmailTransport } from 'sendwend/transports';
import config from '../workflow.config';
import { env } from './env.aws';

const journeys = journeyLambda({
  config,
  env,
  store: (env, database) => postgresJsStore(env.DATABASE_URL, database),
  email: (env) =>
    cloudflareEmailTransport({ accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_EMAIL_TOKEN }),
});

export const handler = journeys.handler;
```

### Push

`pushTemplate({ id, topic | transactional, title, description?, props, preview, content })`,
where `content(props)` returns `{ title, body, image?, url? }`: final text, never
placeholder-expanded. `url` is the page a browser push opens.

```ts
export default pushTemplate({
  id: 'onboarding_tip_push',
  topic: 'tips',
  title: 'Onboarding tip (push)',
  props: strictObject({ name: string() }),
  preview: { name: 'John Doe' },
  content: ({ name }) => ({ title: 'A tip for today', body: `Face a window, ${name}.` }),
});
```

A push is a **topic** push (one of the contract's `subscriptions.topics`) or a
**transactional** one (`transactional: true`: a code, a receipt, a reply), like
an email. A topic push is skipped while the user opted out of that topic on
push, or of all push; a transactional push always goes. The app records the
opt-outs through `journeys.subscriptions.unsubscribe({ userId, channel: 'push', topic? })`
(and `subscribe` back), which is the in-app switch App Store Review Guideline 4.5.4
requires for marketing pushes: the whole channel is "no promotional notifications", a
topic is one category off. The opt-outs are
per channel: a topic switched off for push is still sent by email.
`reachable('push')` is a device plus no all-push opt-out; a topic opt-out leaves
it true. Changing `push.all` wakes the waits on it, as a device change does.

Pushes go to the devices the engine keeps. The app registers each token with
`journeys.devices.register({ userId, token, platform })`, and a token moves
to the latest user that registers it. A device is where a push goes, an opt-out
whether it goes: registering or removing a device never changes an opt-out, so a
user who turned notifications off in the system settings (the token is removed at
the next send) and back on registers the token again, and finds their topic
choices as they left them. Each platform is turned on by the config,
with its secret in the environment:

| Platform  | Config                                              | Secret                                  | Transport          |
| --------- | --------------------------------------------------- | --------------------------------------- | ------------------ |
| `ios`     | `apns: { topic, keyId, teamId, environment? }`      | `APNS_PRIVATE_KEY_BASE64` (the `.p8`)   | `sendwend/apns`    |
| `android` | `fcm: { androidChannelId? }`                        | `GOOGLE_APPLICATION_CREDENTIALS_BASE64` | `sendwend/fcm`     |
| `web`     | `webPush: { subject, openedEvent?, pushServices? }` | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | `sendwend/webpush` |

A secret is only read when something is sent on that platform. Only a token
the provider reports as gone is removed (and waits on `reachable('push')` wake
on every device change); a refusal for good keeps the device and settles the
copy undelivered under its reason, without a retry and without failing the
journey (see [Delivery guarantee](#delivery-guarantee)), and a transient answer
is retried:

| Provider | Token removed, copy settled                     | Settled, device kept                                                                             | Refused for good: settled, no retry                                                         | Retried                                                                 |
| -------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| APNs     | 410; `Unregistered`, `ExpiredToken`             | `BadDeviceToken` (a token or the environment), `DeviceTokenNotForTopic` (a token of another app) | `TopicDisallowed`, `BadTopic`, `MissingTopic`, bad certificate or provider token, other 4xx | 403 `ExpiredProviderToken` (re-signed), 429, 5xx                        |
| FCM      | `UNREGISTERED`; 404 `NOT_FOUND`                 | `INVALID_ARGUMENT`, `SENDER_ID_MISMATCH` (a token of another Firebase project)                   | `THIRD_PARTY_AUTH_ERROR`, other 4xx                                                         | 401 (access token re-minted), `QUOTA_EXCEEDED`, `UNAVAILABLE`, 429, 5xx |
| Web Push | 404, 410; an endpoint that is no push service's | 400, 401, 403, 413, other 4xx (`Refused<status>`)                                                | payload over 3993 bytes (refused before sending)                                            | 429, 5xx                                                                |

**One device's refusal does not end the journey.** A step that fails without a
retry fails the instance: the user's other devices are not sent to, and neither
is anything later in the workflow. So an answer that is about one device — a
development build's token registered against the production backend is the
usual one — settles that copy as undelivered, with the reason in the report,
and the journey goes on. The device is kept: the same answers are what every
device gives when the deployment's own environment, project or VAPID key is
wrong, and nothing is deleted on a guess. If a reason in this column shows up
for every device, it is the configuration. What no device could get past — the
topic, the certificate, the provider key — is refused for good: that copy is
settled under its reason too, and the journey goes on (see
[Delivery guarantee](#delivery-guarantee)).

Every APNs request carries `apns-id` and `apns-collapse-id`, and every web
push a `Topic`, derived from the copy's idempotency key, so the rare copy sent
again (a template with `redelivery: 'resend'`) collapses on the device; FCM has no
such header and does not de-duplicate — see [Delivery guarantee](#delivery-guarantee).
Provider credentials are kept
per host (`ApnsProviderToken`, `FcmAccessToken`, `VapidSigner`): the APNs
provider token, the FCM access token and the VAPID key are reused across runs,
while the senders themselves are built per run.

`apns.environment` maps a mode to `sandbox` or `production`; unlisted modes use
`production` in production and `sandbox` otherwise. Generate a VAPID pair once
per environment with `generateVapidKeys()` from `sendwend/webpush`.
`webPush.openedEvent` names the contract event a browser's notification tap is
also recorded as (`{ message_id }`), so conditions see web opens too.

A browser subscription's endpoint is the URL the host POSTs each push to, and
it is whatever the registering client says. Only an https endpoint on a
browser's push service is used — `fcm.googleapis.com` (Chrome and the Chromium
browsers), `*.push.services.mozilla.com` (Firefox), `*.notify.windows.com`
(Edge) and `*.push.apple.com` (Safari): `POST /devices` answers 400 for any
other, and one already stored is settled undelivered and forgotten at its next
send, without a request being made. `webPush.pushServices` names further hosts
(`'push.example.com'`, or `'*.example.com'` for its subdomains).

APNs speaks HTTP/2 only, which `cf dev` (workerd) cannot. Locally, run the relay
next to it and point the Worker at it with `APNS_RELAY_ORIGIN`:

```js
import { startApnsRelay } from 'sendwend/apns-relay';

const relay = await startApnsRelay({ port: 8280 });
```

```ts
// cloudflare.config.ts, in env: only while developing
...(ctx.mode === 'development'
  ? { APNS_RELAY_ORIGIN: bindings.text('http://localhost:8280') }
  : {}),
```

The relay sees the provider JWT, so production (`ENVIRONMENT` unset or
`production`) ignores `APNS_RELAY_ORIGIN`: it calls APNs directly and logs one
`console.error` saying the variable was ignored.

### Slack and Discord

Team-channel messages go through incoming webhooks. The URL is a secret, so the
template reads it from the Worker's environment when it sends. Pass the
environment's Zod schema to `journeyWorker({ env })`: it is checked on the
first request, every problem listed, and the parsed values are what templates
see.

```ts
import { slackTemplate } from 'sendwend';
import { optional, strictObject, string } from 'zod/mini';
import type { Env } from '../env';

export default slackTemplate({
  id: 'nps_detractor',
  title: 'NPS detractor (support)',
  props: strictObject({ name: string(), email: optional(string()) }),
  preview: { name: 'John Doe', email: 'john@example.com' },
  webhook: (env: Env) => env.WEBHOOK_SLACK_SUPPORT,
  content: ({ name }) => ({ text: `${name} gave us a low NPS score` }),
});
```

`discordTemplate` takes the same fields; its `content` returns a Discord webhook
body (`content`, `embeds`, `allowed_mentions`, …). Register both under
`templates: { email, push, slack, discord }`. A request the channel refuses for
good settles the copy as undelivered rather than retrying, so a team-channel
post never holds up the messages after it.

### Delivery guarantee

A message is delivered **at most once**. Each copy goes through one durable step:
the copy's row is recorded, the copy is _claimed_ (`message.claimed_at`, committed
before the send), the transport takes it, and the result is settled
(`delivered_at` or `undelivered_reason`). On a replay of the step:

- a settled copy is skipped;
- a copy that failed in a way another attempt can fix had its claim released, so
  the retry sends it. That is a provider answering 429 or 5xx, or a sender that
  never got as far as asking: a token that expired, an exchange that timed out;
- a copy **refused for good** is settled undelivered under the refusal's reason,
  and the journey goes on (see below);
- a copy that is **claimed but not settled** is treated as possibly delivered and
  is **not sent again**. The run that claimed it died between the transport taking
  the copy and the report (or the step's checkpoint) committing, so no one knows
  whether it went out. The engine logs a warning with the idempotency key,
  settles the copy undelivered as `unconfirmed` and moves on.

**A request the provider never answered is not a refusal.** The connection
dropped or the fetch timed out after the request left: the provider may have
taken the message, and a second attempt would be a second message. The senders
that cannot de-duplicate — SES, the Cloudflare Email REST API, FCM, the Slack and
Discord webhooks — throw an `UnansweredSendError` for it. The engine keeps the
claim, settles the copy undelivered as `no_answer`, and goes on to the next
step; nothing is retried. A `fetch` that fails does not say whether it failed
before or after the request left, so a connection that could not be opened is
treated the same way, and that copy is lost. APNs and Web Push are retried as
before, because a repeat collapses on the device, and so is a
`WebhookMessageSender`, whose receiver de-duplicates on the idempotency key. A
2xx whose body cannot be read is a delivery: the status is the answer.

**A refusal ends the copy, not the journey.** When no attempt would go
differently — a `PermanentError`, or a transport error with `retryable: false`:
the provider refused this token, this address or this payload, or the channel is
not configured — the copy is settled undelivered under the refusal's reason, an
error is logged with the provider's answer, and the journey goes on to the user's
other devices and to the next step. The reason is the provider's own code where
it gave one (`BadTopic`, `THIRD_PARTY_AUTH_ERROR`, `PayloadTooLarge`, SES's
`MessageRejected`), `Refused<status>` for a bare status, `bad_credentials`
or `not_configured` for a secret that is malformed or missing, and `refused`
for an error that names none. One rejected address or one template whose push
is too large therefore costs that copy only. So does a deployment-wide
mistake (a wrong APNs key, a revoked service account): the journeys keep
running, the later steps still send once it is fixed, and what it cost is the
count of that reason in the delivery report — watch it, because no instance
fails for it. A transport of your own names the reason with a `reason` string
on the error it throws. A template refusing its props or its content still
fails the step, before the send or inside the sender: that is the workflow, not
the recipient.

`no_answer` and `unconfirmed` are `undelivered_reason`s like any other, so the
copies at-most-once cost are in the delivery report and can be counted. A
transport of your own marks the same case by throwing an error with
`unanswered: true` (or `UnansweredSendError`, `awaitAnswer` from
`sendwend/engine`). The Cloudflare `send_email` binding is not covered:
what it throws is taken as a refusal and retried, as before.

Exactly-once is not available: Cloudflare Email Service accepts no idempotency
key or client message id — the `send_email` binding's `send()` takes only the
addresses, subject, body, headers and attachments and returns a server-generated
`messageId` ([Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)),
and the REST endpoint is the same — and SES has none either. APNs (`apns-collapse-id`)
and Web Push (`Topic`) collapse a repeat on the device; FCM does not.

Between the two options left, at most once is the one for journeys: a duplicate
marketing email costs spam complaints, unsubscribes and sender reputation, while a
lost nudge is invisible to the user and the journey has later steps. Customer.io
and Braze behave the same way — the delivery record is the source of truth, nothing
is resent on uncertainty, and frequency caps sit on top. A transactional template
that must arrive opts into at-least-once per template:

```ts
emailTemplate({
  id: 'dispute_opened',
  transactional: true,
  redelivery: 'resend', // a duplicate is a nuisance here; a missing copy is a failure
  // ...
});
```

`redelivery` (`'skip'` by default, `'resend'` to opt in) exists on every template
kind — email, push, Slack, Discord. This is a deliberate product decision made on
2026-11-10 after reviewing the alternatives (provider-side de-duplication, a
shorter claim window, resending with a dedupe header): do not change the default
back to at-least-once; set `redelivery: 'resend'` on the templates that need it.

The decision is kept by the host's reporting store: `claimed_at` is a column of
`message` (hosts upgrading regenerate the drizzle file and migrate, see
[Postgres](#postgres)). Without a reporting store there is no record between two
runs of a step, and a replay sends again — the behaviour of every version before.

### Message content

Every email and push copy is recorded as it goes (`message`: sent, delivered, opened,
clicked), and so is what it said: `message_content` keeps, under the copy's id, where it
went (the address, the device token, a web subscription's endpoint) and its content — an
email's sender, subject and HTML as rendered, before tracking, so reading it back loads no
pixel and follows no tracked link; a push's title, body, image and link. The subject (or
the push's title) and the push's body also sit in plain `title` and `body` columns, which
the Studio lists and searches. Keeping content never stops a send: a write that fails is
logged and the copy still goes. The Studio's Message log lists the copies and opens each
one with what it said.

Content is kept 30 days (`messages: { contentRetentionDays }` in the config; `0` keeps
none). The scheduled sweep forgets older content a batch at a time, by the copy's id (a
UUID v7, so no time column is needed); the copies themselves stay, and the numbers with
them. Erasing a user erases their content.

A template whose copies must not be kept — a sign-in code, a password reset link — says
so, and its copies are recorded without any content:

```ts
emailTemplate({
  id: 'sign_in_code',
  transactional: true,
  sensitive: true, // the copy is recorded; its subject, body and address are not
  // ...
});
```

`sensitive` (false by default) exists on email and push templates. Content is reported by
the built-in senders through `MessageTracking.commit(content)`; a sender of your own keeps
none unless it passes it.

### Other channels

`.sms()`, `.inApp()` and `.survey()` compile, and take a hand-typed reference
by key: `template.sms<P>(key)` (also `inApp`, `survey`). The config's channels deliver only email, push, Slack and
Discord; supply anything else with `journeyWorker({ messages })`.

## Configuration

`defineConfig` takes:

| Field        | Holds                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------- |
| `title`      | The Studio title                                                                          |
| `contract`   | The `defineContract(...)` every `/ingest` is validated against                            |
| `workflows`  | The workflows to deploy                                                                   |
| `broadcasts` | The `broadcast()` definitions: sends a person launches                                    |
| `segments`   | Named segments                                                                            |
| `actions`    | Custom actions `.run()` uses                                                              |
| `templates`  | The registries: `{ email?, push?, discord?, slack? }`; topics typed by the contract       |
| `email`      | `{ unsubscribeUrl?, preferencesUrl?, tracking? }`: what every topic email template shares |
| `runtime`    | Per mode (`development`, `production`, …): `{ timeScale?, logMessages? }`                 |
| `apns`       | `{ topic, keyId, teamId, environment? }`                                                  |
| `fcm`        | `{ androidChannelId? }`                                                                   |
| `webPush`    | `{ subject, openedEvent?, pushServices? }`                                                |
| `database`   | `{ schema? }`: the Postgres schema, `workflow` by default                                 |
| `messages`   | `{ contentRetentionDays? }`: how long what each copy said is kept, 30 by default          |

The `ENVIRONMENT` var picks the `runtime` entry (production when unset).
`timeScale` fast-forwards every duration: 600 turns "1 day" into 2.4 minutes. Time windows are
times of day and cannot be compressed, so a scaled journey skips them instead of sleeping until
the morning. The `production`
entry's type holds it at `1` (`ProductionRuntimeOptions`): a development factor pasted under the
production key is a compile error, not every user's journey compressed. A deploy meant to run fast
is not production: give it a mode of its own (`ENVIRONMENT=rehearsal`), as free as `development`.
Secrets never go in the config; the Worker reads them from its environment:

| Variable                                | Purpose                                                    |
| --------------------------------------- | ---------------------------------------------------------- |
| `API_TOKEN`                             | Bearer for every endpoint but `/health` and `/t/...`       |
| `WORKFLOW_ORIGIN`                       | Public origin for email tracking and push delivery reports |
| `ENVIRONMENT`                           | Which `runtime` entry and APNs environment apply           |
| `APNS_PRIVATE_KEY_BASE64`               | The APNs `.p8` key, base64                                 |
| `GOOGLE_APPLICATION_CREDENTIALS_BASE64` | The Firebase service account JSON, base64                  |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | The Web Push key pair                                      |
| `APNS_RELAY_ORIGIN`                     | Development only: the local APNs relay                     |

`journeyWorker` (and `journeyLambda`) also take `messages` and `runtime` overrides, an
`observer`, `contractMode: 'report'` to log contract refusals instead of answering 400, and
`authorize` to replace the `API_TOKEN` bearer with a check of your own (see
[AWS deployment notes](#aws-deployment-notes)).

An `observer` is added to the store's own, not put in its place: the store keeps recording
(its claim is what delivers a copy [at most once](#delivery-guarantee)), and your hooks run after
its own. Only an observer that decides delivery itself — one that implements `messageSettled`,
`messageClaimed` and `messageReleased`, such as `reportingObserver(...)` spread into an object
of your own — is used alone.

## `JourneyClient`

`sendwend/client` is the producer side: plain fetch, no dependencies.
With a `contract`, event names and payloads are typed and checked before
anything is sent (a refusal throws `JourneyValidationError`); a failed request
throws `JourneyClientError` with its status and body.

```ts
const journeys = new JourneyClient({ contract, origin, token });
```

| Method                                                                     | Endpoint                          | Does                                                                                   |
| -------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------- |
| `ingest({ userId?, visitorId?, profile?, events? })`                       | `POST /ingest`                    | The one way in: merge a visitor, then the profile, then record the events in order     |
| `devices.register({ deviceId?, userId?, visitorId?, token, platform })`    | `POST /devices`                   | Register a push token for whoever holds the device now                                 |
| `devices.unbind(token)`                                                    | `POST /devices/unbind`            | Signed out: the token stays, bound to nobody                                           |
| `devices.remove(token)`                                                    | `POST /devices/remove`            | Forget a token for good                                                                |
| `messages.sendEmail(template, { userId, email, props?, idempotencyKey? })` | `POST /messages/email`            | Send a transactional email now (see [Transactional messages](#transactional-messages)) |
| `messages.sendPush(template, { userId, props?, idempotencyKey? })`         | `POST /messages/push`             | Send a transactional push now, one copy per device                                     |
| `messages.opened(userId, messageId)`                                       | `POST /messages/opened`           | A journey push tapped open (the `message_id` it carried)                               |
| `subscriptions.get(userId)`                                                | `GET /subscriptions/…`            | `{ email, push }`, each `{ all, topics }`, `true` = on                                 |
| `subscriptions.get({ messageId })`                                         | `GET /subscriptions/by-message/…` | The recipient's record by a copy's id, plus `message: { channel, topic }`              |
| `subscriptions.unsubscribe(entry \| entries)`                              | `POST /subscriptions/unsubscribe` | Opt out: `{ userId, channel, topic?, at? }` or `{ messageId, all? }`; never opts in    |
| `subscriptions.subscribe(entry \| entries)`                                | `POST /subscriptions/subscribe`   | Opt back in: the whole channel (every topic), or one topic                             |
| `forgetUser(userId)`                                                       | `POST /users/forget`              | Stop the user's journeys and erase their data                                          |
| `forgetVisitor(visitorId)`                                                 | `POST /users/forget`              | The same for a visitor who never signed in                                             |
| `deploy(bundle)`                                                           | `POST /deploy`                    | Deploy a compiled bundle (development; a production host with its own answers 409)     |

Pass each event's `id` whenever a caller may retry; see
[Give each event an `id`](#give-each-event-an-id).

`ingest` is the only way to report: the profile and the events it belongs to travel
as one batch, so a journey an event starts always finds its recipient. With separate
calls an email step could run before the address arrives and settle as `no_recipient`.

### Transactional messages

A sign-in code, a receipt or a password reset is one message to one person, sent now
because of what they just did: no journey. `messages.sendEmail` and `messages.sendPush`
send it through the same delivery as a journey's copies (recorded, tracked, sent at most
once), and only for a template declared `transactional: true`, which no opt-out holds back.

```ts
import type { templates } from './templates'; // the config's registry, types only

const journeys = new JourneyClient({
  contract,
  origin,
  token,
  templates: templateTypes<typeof templates>(),
});

const { data, error } = await journeys.messages.sendEmail('sign_in_code', {
  userId,
  email, // always the caller's: the profile's address is never read
  props: { code },
  idempotencyKey: `sign-in:${attemptId}`,
});
if (error) {
  // refused (error.code says why), or still failing after the retries
} else if (data.messages[0]?.status === 'undelivered') {
  // the provider refused it for good (data.messages[0].reason): ask for another address
}
```

With `templates`, the first argument accepts only a transactional template's id and the
props are that template's (an optional prop may be left out). Each template id
must be a literal, as `emailTemplate({ id: 'sign_in_code', ... })` gives it.

- `userId` is whom the copy belongs to. An email goes to `email`, which is required: the
  profile's address is never read, so an `ingest` still on its way (a sign-up, a changed
  address) cannot send a code to nobody or to the old address. A push goes to every device
  registered to the user.
- An email may leave `userId` out when there is no user yet, such as a sign-up code. The
  copy then belongs to an anonymous subject of the address's own: the same one each time
  the address is sent to, keyed by a digest of it (the identity kind `email`), and never
  merged into the user who later signs up with the address. A push needs its `userId`.
- They never throw. They resolve to `{ data }` or `{ error }`, never both, so a caller
  branches on the answer rather than wrapping the call in `try`.
- `data` is `{ replayed, messages: [{ messageId, status, reason? }] }`. `status` is `sent`
  (the provider took it), `undelivered` (settled for good under `reason`: `no_device`, the
  provider's refusal such as an address it rejects, or `no_answer` for a template that says
  `redelivery: 'skip'`) or `pending`.
- Failures are retried for you. The host tries a send the provider failed (a 5xx, a
  throttle, no answer) twice more inside the request. The client retries a request that
  failed on the way (the host unreachable, a timeout, a 5xx, `idempotency_key_in_flight`,
  `provider_unavailable`) twice more, 500 ms then 1.5 s apart (`retry: { retries, delayMs }`
  in the options). Every retry carries the same `Idempotency-Key`, so none sends a copy
  twice.
- `error` is `{ code, message, status }`, what is left once the retries are spent or the
  request is refused: `invalid_request`, `invalid_props`, `invalid_idempotency_key` (400),
  `template_not_found` (404), `template_not_transactional` (400), `idempotency_key_reused`
  (422: the key was used for another template), `idempotency_key_in_flight` (409),
  `recipient_erased` (410), `provider_unavailable` (503: nothing went out), and
  `network_error`, `timeout`, `invalid_response` or `http_<status>` when no proper answer came.
- `idempotencyKey` travels as the `Idempotency-Key` header. The same key again sends
  nothing and answers with the first request's copies (`replayed: true`); a push replay
  goes to the devices the first request found. Without one the client makes a key for its
  own retries; pass one built from your own record (the order id of a receipt, the id of a
  sign-in attempt) so that your retries, after a crash or from a queue, are safe too.
- A message sent by API is delivered at least once unless its template says
  `redelivery: 'skip'`: a copy the provider never answered for is released and tried again,
  since a lost code costs more than a second one. A journey's copies stay at most once (see
  [Delivery guarantee](#delivery-guarantee)).
- `tag` names the call site in the message log (`sign_in`, `checkout`); the template id
  when left out. Transactional copies are logged under the workflow `$transactional`.

### Bounces and complaints

An address that bounces for good, or a recipient who marks an email as spam, should get no more
email with a topic: sending on costs the sender's reputation with every mailbox provider. Point
the provider's reports at the host and it stops them itself:

| Provider | Route                   | Set on the host                                                    | What stops email                                                                  |
| -------- | ----------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Resend   | `POST /feedback/resend` | `RESEND_WEBHOOK_SECRET` (the webhook's `whsec_...`)                | `email.bounced` with a `Permanent` bounce, `email.suppressed`, `email.complained` |
| SES      | `POST /feedback/ses`    | `SES_FEEDBACK_TOPIC_ARN` (the SNS topic, comma-separated for more) | a `Permanent` bounce and a complaint (not a `not-spam` one)                       |

- **Resend**: add a webhook for `https://<host>/feedback/resend` with the events above, and set
  its signing secret. A request not signed with it answers 401.
- **SES**: publish bounces and complaints to an SNS topic, either as the identity's feedback
  notifications or from a configuration set's event destination, and subscribe
  `https://<host>/feedback/ses` to it over HTTPS. The host checks SNS's signature (with the
  certificate from SNS's own host) and confirms the subscription itself. Only the topics you list
  are heard: any AWS account can sign an SNS message, so a topic not listed answers 403.
- Either route is off (404) until its variable is set.

The report names the email by the id the provider's send answered with, which the host keeps on
the copy. The copy's owner then gets the channel-wide email opt-out, the one "unsubscribe from all
emails" writes: no email with a topic goes to them, `reachable('email')` turns false, and the
waits reading it wake. A complaint also records the copy as unsubscribed; a bounce records it
as undelivered, with the reason `bounced`. Transactional email still goes out, since a receipt or
a code is not something to opt out of (the provider keeps its own suppression list for the dead
address). When the user fixes their address, clear that opt-out alone with
`PUT /subscriptions/:userId` `{ email: { all: true } }`: topics they opted out of one by one
stay off.

A soft bounce, a delay or a delivery changes nothing. A report can arrive before its send has
settled (an address already on the provider's suppression list bounces at once): a report of an
email not on record answers 503 for ten minutes after the provider saw it, so the provider
delivers it again, and 200 after that, recording nothing (an email sent by something else on the
same account). Repeating a report changes nothing, so a provider's redelivery is harmless.

The lookup uses the `message_provider_message_id_index` index (partial, on the copies that have
a provider id). It comes with this version's tables: regenerate the drizzle schema and migrate,
or create it yourself, without locking the table:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "message_provider_message_id_index"
  ON "workflow"."message" ("provider_message_id") WHERE "provider_message_id" IS NOT NULL;
```

### Visitors and devices

Three ids, with different jobs:

| Id          | What it says                    | At sign-out      |
| ----------- | ------------------------------- | ---------------- |
| `userId`    | Which account                   | No longer sent   |
| `visitorId` | Who this is before signing in   | Must be replaced |
| `deviceId`  | Which device holds a push token | Stays            |

`visitorId` is any stable id for one client, as long as it changes when a user signs
out; `visitorId()` from `@shware/analytics` already does. Journeys and events belong
to a person, never to a device: one device can pass between people.

```ts
await journeys.ingest({ visitorId, events }); // not signed in
await journeys.ingest({ userId, visitorId, profile, events }); // signed in
await journeys.devices.register({ deviceId, visitorId, token, platform });
```

Inside the engine a person is a subject: a UUID the engine gives out the first time it
hears of them, signed in or not. Every event, profile, device, opt-out and journey hangs
on the subject, and the app's ids map to it (the `identity` table). An action gets the
app's `userId` (undefined for a visitor who never signed in) and the `subject`.

Naming both ids says this visitor is this user. A visitor signing in as a new user
becomes that user in place: nothing moves. Signing in as a user the engine already
knows moves the visitor's events, profile, devices and opt-outs to the user, once, and
from then on the visitor id names the user, so a late report of that visitor reaches
them. A visitor already linked stays with its first user. Their running journeys carry
on as the user's, except one the user is already in, which stops. Either way the
sign-in wakes the waits on `userId` and re-evaluates the user's segments at once. A
batch about the visitor that was already on its way when they merged is refused by
the store (`SubjectMergedError`, nothing written) and applied again to the user; the
merged subject is kept, marked `merged`, only to refuse such writes, and goes 90 days
after the merge.

A visitor enters a workflow only if its trigger asks for them. They have no address,
so such a journey reaches them by push, and an entry made as a visitor counts as the
user's once they sign in, against the workflow's `reentry` policy like any other:

```ts
workflow({
  id: 'offer',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.browse, { visitors: true }),
});
```

Segments and date triggers are about users: visitors are not swept and do not enter
segment triggers.

A read makes nobody: `GET /subscriptions/:userId` for an id never seen answers
subscribed to everything without creating them.

A visitor who never signs in is kept, with their events and what they were sent, as a
user is: when they sign in, however much later, their history becomes the user's. Keeping
one costs two small rows (`subject`, `identity`) beside their events; they get a profile
only when one is sent for them, and the segment sweep goes through users alone. A host
that wants idle visitors gone calls `store.pruneAnonymous(before, limit)` itself: it
forgets those last heard from before `before` with no device and no running journey,
and everything recorded about them. Once a visitor has signed in their id
names the user, so after the user is erased a late report of it is refused, and
forgetting that visitor id is refused too (409), also when the sign-in lands while the
forget is under way: forget the user by `userId`.

A device is always held by someone. `devices.unbind` at sign-out hands it to a new
anonymous subject, so the previous user can no longer be reached there; the client then
registers again with its new `visitorId`.

### `JourneyQueue`

`JourneyQueue` sends the same batch through a queue, for a producer that must
neither lose a report nor wait for the engine:

```ts
const queue = new JourneyQueue({ contract, queue: env.JOURNEY_QUEUE });
await queue.ingest({
  userId,
  visitorId,
  profile: { email, name },
  events: [{ event: 'login', payload: { method }, id: rowId, ts }],
});
```

Once `ingest` resolves the batch is durable. A rejection means it was not queued,
and the caller decides what follows. Export `journeys.queue` from the Worker and
declare the queue with a dead letter queue:

```jsonc
"queues": {
  "consumers": [
    { "queue": "journey", "max_retries": 8, "dead_letter_queue": "journey-dead" }
  ]
}
```

The consumer retries a failed batch with a backoff from 30 seconds up to 15
minutes. A batch the contract refuses is retried the same way, logging its field
paths: the contract is the host's version of it, so a producer deployed ahead of
the host passes once the host catches up, and what never does ends in the dead
letter queue rather than dropped. Only a batch for an erased user is acknowledged
unapplied. Delivery is at least once
and in no guaranteed order. Batches can arrive out of order, but event ids absorb
repeats and each profile property keeps its latest `at`, so send what must stay
in order as one batch.

### Subscriptions

`journeys.subscriptions` is the user's record of what they opted out of: one read and two
writes. Topics are typed by the contract's `subscriptions.topics`, and a topic it does not
declare is refused before the request. The record is topic × channel: `email` and `push`
each list every topic.

```ts
const { email, push } = await journeys.subscriptions.get(userId);
// email: { all: false, topics: { promotions: false, newsletter: true, tips: true } }
// `all: false` masks every topic: no topic email is sent while it holds.

await journeys.subscriptions.unsubscribe({ userId, channel: 'email' }); // all email
await journeys.subscriptions.unsubscribe({ userId, channel: 'push', topic: 'promotions' }); // one category, push only
await journeys.subscriptions.subscribe({ userId, channel: 'email' }); // all email again, every topic
await journeys.subscriptions.subscribe({ userId, channel: 'email', topic: 'tips' }); // just tips
```

Every entry names the user and the channel: nothing is a default. Without a `topic` an entry
is the whole channel. The two writes go one way each:

- `unsubscribe` only ever stops mail. An opt-out already there stays (with the earlier of
  its two times), so an import, a button or a support tool can call it safely and a rerun
  changes nothing.
- `subscribe` with no topic clears every opt-out on the channel, the channel-wide one and
  each topic's: everything arrives again. With a topic, that topic arrives; under an all-email
  opt-out the other topics stay off (the channel-wide opt-out becomes one per other topic).

Both take one entry or an array. An array is checked whole before anything is written: one
wrong entry refuses the request, each issue named by its position (`[3].topic`). The client
sends 1000 entries a request, in order; every entry is idempotent, so after a failure the
same array can be sent again. The answer says what landed:

```ts
// Opt-outs from another system, before its users are imported: an opt-out needs no profile
const result = await journeys.subscriptions.unsubscribe(
  oldUnsubscribes.map((row) => ({ userId: row.userId, channel: 'email', at: row.unsubscribedAt }))
);
// { ok: true, applied: 41_998, skipped: [{ index: 17, reason: 'erased' }, ...] }
```

`at` keeps the date the old system recorded. An erased user is skipped (`erased`) and the
rest lands. Import the opt-outs before the profiles and events that would start journeys, so
no welcome email gets ahead of them. A transactional message is sent whatever the user opted
out of. Opt-outs are keyed by user id, not address: map the old system's rows to the ids the
app reports.

The same page opened from an email's footer, with no session, reads the `m` query parameter the
`preferencesUrl` link carries and goes by the copy instead of the user (see
[Email](#email)). A `{ messageId }` entry takes the copy's user, channel and topic; `all: true`
takes its whole channel. A read of an id that names no topic copy is a 404
(`JourneyClientError` with `status` 404), and a write skips it (`unknown_message`): an
expired link.

```ts
// GET /api/email-preferences?m=<message id>, proxied by the app's API, rate-limited there
const { email, push, message } = await journeys.subscriptions.get({ messageId: m });
// message: { channel: 'email', topic: 'promotions' } — the email this page was opened from
await journeys.subscriptions.unsubscribe({ messageId: m }); // this email's topic
await journeys.subscriptions.unsubscribe({ messageId: m, all: true }); // all email
```

`getSubscriptions`, `setSubscriptions`, `getSubscriptionsByMessage`,
`setSubscriptionsByMessage`, `registerDevice`, `unbindDevice` and `removeDevice` still work
and are deprecated; they go in 15.0.

## Compiling and planning

`compileConfig(config)` returns the `BundleIR` the Worker deploys. It is
`compileBundle` plus a template manifest generated from the registries, and it
checks every message node: an unregistered or cross-channel template, a missing
or undeclared prop, a literal the schema refuses, or a `u.xxx` the contract's
profile does not declare fails with the workflow and node named
(`ConfigCompileError`).

`compileBundle({ workflows, segments?, templates?, actions? })` is the lower
level: it compiles each workflow, rejects duplicate ids, segment references
missing from the bundle, payload predicates outside a `where`, and actions that
are not passed in.

```ts
import { compileConfig, plan } from 'sendwend';
import config from './workflow.config';

const bundle = compileConfig(config);
const changes = plan(bundle, deployedBundle); // deployed: `GET /bundle` of the running Worker
if (changes.hasChanges) console.log(changes.workflows.filter((w) => w.status !== 'unchanged'));
```

`plan(local, deployed?)` diffs workflows, segments, templates and actions.
Each change is `added`, `removed`, `changed`, `metadata_only` or `unchanged`,
and a workflow change lists the fields (`trigger`, `goal`, `exitWhen`) and
nodes that moved. Omitting `deployed` plans a first deploy.

## Versioning

Every workflow carries a `contentHash` over its own IR, with metadata excluded,
so a reworded description is not a new version but a changed delay is. The hash
is the address the IR is stored under, and a journey is pinned to the hash it
entered on. An in-flight journey therefore finishes on the version it started,
however many times you deploy underneath it.

The pin covers the workflow's structure and nothing else, on purpose. The IR
names a template by channel and key, a segment or an action by id, and each is
resolved when the journey reaches it, against the deployed bundle and the code
serving it:

- **Templates: the latest content goes out.** A typo fixed in an email reaches
  everyone, including the journeys that entered before the fix. So does what
  the template says about itself: a send checks the opt-out of the `topic` the
  template declares now, and follows its `redelivery` as it is now, so the
  topic a copy is checked against is the one its unsubscribe link names.
- **Segments: a segment is a live audience.** A `branch` or `waitUntil` on a
  segment asks whether the user is in it _now_, under the deployed condition.
  A changed condition starts no journey by itself: the people it newly covers
  are recorded as members of a segment a `trigger.enters` waits on, not entered
  into it (Triggers, "Entering a segment is not being in it").
- **Actions: the current handler runs.** Their code ships in the Worker, never
  in IR.

That is how marketing automation behaves, and the engine does not try to
improve on it. Customer.io lets people already in a campaign continue their
journey when its trigger changes, re-evaluates them when a segment filter
changes, and sends the saved version of a message to those who have not
reached it yet. Braze's Canvas creates a new version on every update and moves
the people already in it onto the new version. Iterable switches people in a
published journey to the new version as they finish their current step, and
exits those sitting in a deleted tile. Durable-execution engines sit at the
other end, for another reason: Temporal's _pinned_ mode and AWS Lambda durable
functions keep an execution on the code version it started on so that replay
stays deterministic — a property of code, not of content. (Sources at the end
of this section.)

What a deploy must never do is take away something a pinned IR still names: a
template removed or moved to another channel, a new required prop the pinned
props do not supply, a segment or an action no longer in the bundle, a field of
the triggering event's payload a journey reads gone from the contract, an event a
journey emits or still waits for (a `waitUntil`, `exitWhen`, the goal) no longer
in the contract. A running journey would reach that node and fail, or wait for
something that can no longer arrive. So before any write, a deploy holds the
bundle — and the templates of the code deploying it — against the IRs journeys
are still running on (`checkInFlight`) and refuses with `InFlightError`: a 409
on `POST /deploy` and `POST /bundle/deploy`, listing each pinned version, how
many journeys it carries and what breaks. A compatible change passes: a
reworded template, a new optional prop, a segment whose condition changed.
`?force=1` deploys anyway and reports what it broke in `inFlight`. This is the
engine's counterpart to Temporal's replay test in CI and to the publish-time
rules of the UI products (Braze refuses some edits on a live Canvas, Iterable
settles what happens to people in a deleted tile); it is cheap here because IR
is declarative — the message node is checked against the schema, no history
has to be replayed.

On Cloudflare a published version's code serves at once, whether or not its
bundle is applied, and Workflows does not document whether a running instance
resumes on the version it started on — so run the same check _before_
publishing: `sendwend plan --database-url …` compiles the project, reads the
pinned IRs from the database and exits non-zero on a problem — put it in CI
ahead of `cf deploy`. `journeyWorker` runs the check again when a version
applies its own bundle and leaves the routes alone when it fails (an error is
logged; `POST /bundle/deploy?force=1` applies it regardless). On AWS the
platform pins each execution to the published function version, so a template
change cannot reach a running journey there; the segment and action checks
still matter, since those come from the database.

`plan()` diffs a compiled bundle against what is deployed and reports which
workflows actually changed. Deploy recomputes every declared hash and refuses a
bundle whose hashes do not describe its contents.

Node ids are structural paths, so inserting a node shifts the ids of the nodes
after it.

Sources: Customer.io, [Edit triggers, filters, or frequencies in live
automations](https://docs.customer.io/journeys/campaign-changes/) and [Workflow
changes](https://docs.customer.io/journeys/workflow-changes/); Braze, [Canvas
version
history](https://www.braze.com/docs/user_guide/messaging/canvas/managing_canvases/canvas_version_history)
and [Edit Canvases after
launch](https://www.braze.com/docs/user_guide/engagement_tools/canvas/managing_canvases/change_your_canvas_after_launch/);
Iterable, [Editing
journeys](https://support.iterable.com/hc/en-us/articles/18346367178644-Editing-Journeys);
Temporal, [Worker
versioning](https://docs.temporal.io/production-deployment/worker-deployments/worker-versioning);
AWS, [Invoking Lambda durable
functions](https://docs.aws.amazon.com/lambda/latest/dg/durable-invoking.html).

## Re-entry

Every workflow says whether a user who already entered it may enter again. The
option is required:

```ts
workflow({ id: 'onboarding', trigger: trigger.event(e.sign_up), reentry: { mode: 'never' } });
workflow({
  id: 'checkout_recovery',
  trigger: trigger.event(e.begin_checkout),
  reentry: { mode: 'after_exit', cooldown: '7 days' },
});
workflow({
  id: 'nps_followup',
  trigger: trigger.event(e.nps_sent),
  reentry: { mode: 'after_exit' },
});
workflow({
  id: 'purchase_thanks',
  trigger: trigger.event(e.purchase),
  reentry: { mode: 'concurrent' },
});
```

| Mode         | A user enters again…                                                                |
| ------------ | ----------------------------------------------------------------------------------- |
| `never`      | never: once per user (onboarding, a welcome series)                                 |
| `after_exit` | once their previous instance of this workflow has ended; at most one runs at a time |
| `concurrent` | even while a previous instance still runs                                           |

An instance has ended when it completed, reached its goal, exited (an `exit`
step or `exitWhen`) or failed. `cooldown` (optional, positive, `after_exit` and
`concurrent` only) is the least time from the user's **previous entry** to the
next one — measured from when they entered, not from when they left. With
`after_exit` the two are independent conditions and both must hold: the previous
instance has ended, and the cooldown since its entry has passed. A trigger that
arrives while the policy refuses it is dropped, not queued.

- **Event triggers**: each occurrence is one entry attempt. A redelivered event
  (the same `id`, see [Give each event an `id`](#give-each-event-an-id)) is the
  same occurrence and enters at most once, in every mode.
- **Segment triggers**: an entry attempt is a fresh qualification — the user
  left the segment and matched again. Staying a member never enters again, however
  often the segment is evaluated (Customer.io's rule for segment-triggered
  campaigns).
- An instance that failed (its start was lost, the platform ended it) records an
  outage, not a journey: it neither blocks re-entry nor starts a cooldown, in
  every mode. A retry of the same occurrence takes its row over; any other
  occurrence is a new entry if the policy allows it.

Cross-workflow frequency capping (no more than N messages a week across every
journey) is a separate concern, not part of re-entry.

### Why it looks like this

**Required, with no default.** Once and every-time are both reasonable defaults,
and whichever one is picked is wrong for the other half of workflows — silently.
A recurring workflow that enters each user once looks healthy and simply stops
reaching anyone who already went through it. A required field makes the policy
visible where the workflow is defined, and an omitted one is a compile error, not
a production surprise.

**A discriminated union with a single written form.** The policy is always an
object naming its `mode`; there is no `'never'` string shorthand and no `{}`
meaning "allowed". Impossible combinations cannot be written: `never` takes no
`cooldown`, an unknown mode does not compile, and plain JavaScript callers get
the same refusal at compile time (`toIR()`). One form keeps the DSL and the IR
identical (`WorkflowIR.reentry` is exactly what you wrote, with the cooldown
normalised like every duration), and `grep "mode: 'concurrent'"` finds every
workflow that allows parallel journeys.

**`reentry`, one word.** It is one English word, spelled like the existing
`redelivery` option on templates — not `reEntry`.

### How other products do it

These products document behaviour, not storage; the per-entry ledger keyed by
the trigger occurrence (below) is this package's own choice, driven by the
engine's idempotent ingest and at-most-once entry.

- **Salesforce Marketing Cloud Journey Builder** offers three contact-entry
  modes: no re-entry, re-entry only after exiting, and re-entry anytime
  ([Trailhead](https://trailhead.salesforce.com/content/learn/modules/journey-builder-campaigns/build-a-journey-campaign)).
  Our modes map 1:1. The third is called `concurrent` here because "anytime"
  reads as contradicting a cooldown.
- **Adobe Journey Optimizer** has "Allow re-entrance" plus a "Re-entrance wait
  period", and a profile cannot re-enter until it fully exited the previous
  instance
  ([journey properties](https://experienceleague.adobe.com/en/docs/journey-optimizer/using/orchestrate-journeys/create-journey/journey-properties),
  [entry management](https://experienceleague.adobe.com/en/docs/journey-optimizer/using/orchestrate-journeys/manage-journey/entry-management)).
  Adobe's B2B product measures the wait from either the start or the end of the
  journey
  ([B2B re-entry](https://experienceleague.adobe.com/en/docs/journey-optimizer-b2b/user/journeys/journey-re-entry));
  we measure only from entry, which is simpler. A `cooldownFrom` could be added
  later without breaking anything.
- **Braze Canvas** has "Allow users to re-enter this Canvas" with a
  re-eligibility window counted from entry; being re-eligible and being blocked
  because the user is still inside are separate, and a zero window allows
  re-entry without exiting
  ([re-eligibility](https://www.braze.com/docs/user_guide/messaging/messaging_fundamentals/re_eligibility),
  [troubleshooting](https://braze.com/docs/user_guide/messaging/canvas/troubleshooting/)).
  That separation is our `after_exit` versus `concurrent`, with `cooldown` as
  the window.
- **Iterable** has a simultaneous-entries setting (unlimited is capped at 1,000
  per user) and a maximum number of entries, documented for scheduled entry
  sources
  ([journey entry](https://support.iterable.com/hc/articles/5367225442324),
  [entry limits](https://community.iterable.com/product-updates/new-options-for-journey-entry-limits-1204)).
  We did not add a maximum-entries field: only one of these products has it and
  no current workflow needs it. It can be added later as an optional field on the
  non-`never` branches without breaking callers.
- **Customer.io** enters a person once by default, or on every event;
  segment- and attribute-triggered campaigns re-enter only after the person
  stops matching and matches again; and it offers re-entry at fixed intervals
  ([campaign triggers](https://docs.customer.io/journeys/campaign-triggers/),
  [troubleshooting entrance](https://docs.customer.io/journeys/troubleshoot-campaign-entrance/)).
  Our segment-trigger rule follows the same re-match edge; fixed intervals were
  not added.

### How it is stored

The entry ledger (`entry`) holds one row per entry: the instance it started, its
status (`running` until the run finalizes it), its anchor `ts` and the
triggering `occurrence` — the event id, or `$segment:<segment>:<since>` for a
segment qualification. The re-entry decision reads the user's rows of the
workflow under the user's lock, so concurrent ingests are admitted exactly as
they would be one after another, and the unique key `(workflow, subject_id,
occurrence)` keeps a redelivered trigger from entering twice. The deploy guard
counts `running` rows (one per running instance), and an erasure deletes every
row of the user. Each route (`trigger`, `segment_trigger`) carries the workflow's
policy as deployed, so deciding an entry reads no IR.

## Cloudflare setup

The Worker needs two bindings, named as in `JourneyEnv` and the quick start's `cloudflare.config.ts`:

| Binding      | Type       | Holds                                                       |
| ------------ | ---------- | ----------------------------------------------------------- |
| `JOURNEY`    | Workflow   | The `JourneyRunner` entrypoint                              |
| `HYPERDRIVE` | Hyperdrive | The connection to the engine's Postgres (`postgresJsStore`) |

The Worker needs the `nodejs_compat` compatibility flag (the bearer check uses
`node:crypto`'s `timingSafeEqual`). Add the `EMAIL` send_email binding
when it sends through Cloudflare Email (`emailTransport({ binding: env.EMAIL })` from `sendwend/cloudflare`), and a `triggers.crons` entry with `scheduled`
exported to run the segment sweep.

Set `API_TOKEN` in production: a host whose `ENVIRONMENT` resolves to `production` refuses every
request but `GET /health` and `/t/...` with a 503 until it is set. Running open has to be asked
for by name, for local work only — `/deploy` rewrites the whole routing table: `development`,
`test`, or a mode with a `runtime` entry of its own in the config (`rehearsal`). Any other value
is held to production's rule, so a typo (`prod`, `Production`) is refused, not served open. In production a
host that carries its bundle (`journeyWorker`, the AWS host) refuses `POST /deploy` with a 409:
it deploys by publishing a version (the new version applies its own bundle on its first request;
`POST /bundle/deploy` re-applies it after a rollback), so a bundle posted by hand there could only
be a leaked bearer at work. The bare `handleRequest` API carries none and still takes one.

Erasing a user (`POST /users/forget`) commits an erasure tombstone first,
which every write about the user is conditional on from then on. A runner
admits itself against that tombstone before its first effect — before the
observer hears of it, before any action or send — on every invocation and on
every replay after an eviction, never from a checkpoint: an instance whose
`create` lands after the tombstone, or that wakes after it, exits without
running. The erasure stops the admitted instances (`terminate`), and only once
each is known stopped deletes the data; `erased: true` means every admitted
runner was confirmed stopped, the entries never admitted can never run, and
the data is gone. An admitted instance that will not stop answers
`erased: false` and the scheduled sweep retries it. Every write about the user
runs in the user's locked transaction, the lock the tombstone itself takes: a
write either committed before the tombstone and is deleted by the erase, or
waited for the lock and is refused by the tombstone it then sees. There is no
window to come back for and no second pass; the tombstone stays, so a late
write cannot bring the user back.

One database per host. The routing tables are global (`triggers`, `segments`, the live
`deployment` row), so two Workers on one Postgres schema would swap each other's routes on
every deploy: give staging and production their own schema (`database: { schema }`) or
database.

### Cloudflare deployment notes

- **Email transport.** Pass `email` explicitly: `emailTransport({ binding: env.EMAIL })` from
  `sendwend/cloudflare` for Cloudflare Email, or `emailTransport({ apiKey: env.RESEND_API_KEY })`
  from `sendwend/resend` for Resend. A Worker whose workflows email without one
  fails at startup.
- **List-Unsubscribe.** Cloudflare Email rejects a `List-Unsubscribe` header with a non-TLS URI, so
  the one-click header is only sent with an https `WORKFLOW_ORIGIN`. `cf dev` on
  `http://localhost` sends none.
- **Workflows limits** (paid plan):
  - An instance's wall time is unlimited.
  - A single `step.sleep` lasts at most 365 days.
  - 10,000 steps per instance by default, configurable up to 25,000. Sleeps do not count, but every
    wait attempt costs a few steps.
  - A step's result is at most 1 MiB.
  - A completed instance's state is kept 7 days by default, and up to 30 on a paid plan.
- **Authorization.** Declare `API_TOKEN: bindings.secret()` and set it with
  `cf workers secrets update API_TOKEN`, or pass `authorize` (below).
  The tracking routes (`/t/...`) stay public by design.
- **Deploying.** With the `CF_VERSION_METADATA` binding, each `cf deploy` makes its own
  bundle live (see [Postgres](#postgres)); `POST /bundle/deploy` forces it.
- **APNs in development.** `cf dev` (workerd) cannot make HTTP/2 subrequests: run
  `sendwend/apns-relay` and point `APNS_RELAY_ORIGIN` at it. A deployed Worker needs no
  relay, and production ignores the variable.

## AWS Lambda

The same config runs as one Lambda durable function behind a Function URL, on
Postgres. `@aws/durable-execution-sdk-js` and `@aws-sdk/client-lambda` are optional
peer dependencies, needed only by `sendwend/aws`. The durable SDK's own type
declarations reference `aws-lambda`, so a TypeScript project that type-checks
dependencies (no `skipLibCheck`) also needs `@types/aws-lambda`.

```ts
// src/aws.ts
import { emailTransport, journeyLambda } from 'sendwend/aws';
import { postgresJsStore } from 'sendwend/postgres-js';
import config from '../workflow.config';
import { env } from './env.aws'; // process.env, parsed with zod

const journeys = journeyLambda({
  config,
  env,
  store: (env, database) => postgresJsStore(env.DATABASE_URL, database),
  email: (env) => emailTransport({ region: env.AWS_REGION }), // SES
});

export const handler = journeys.handler;
```

One handler serves three inputs, told apart by the event's top-level shape, so
no HTTP body can pass for the others:

- **A Function URL request**: the HTTP API, as on Cloudflare. A journey it
  starts is its own durable execution, submitted with an asynchronous `Invoke`
  of this function's numbered version under a stable execution name, and the
  request returns.
- **A run** (`$workflow.run`): one instance. Steps, delays and waits map onto
  the durable SDK's `step`, `wait` and callbacks; a wait parks on a fresh
  callback, recorded in Postgres, which the next relevant event completes.
- **A sweep** (`{ "type": "$workflow.sweep" }`, from EventBridge Scheduler, or
  `POST /segments/sweep` from an existing cron): the segment sweep, plus
  retrying starts whose submit was never confirmed and reconciling executions
  the platform ended (timeout, stop) into the ledger. Without one, clock-only
  segments and this upkeep do not happen.

A start is recorded with its entry in one transaction (the `execution` table),
so a lost `Invoke` response is retried with the same name and payload and never
re-entered as a second execution. Retries stop after 12 hours (`startRetryMs`,
keep it under the execution retention) and the start is left unresolved. A
failed entry that is entered again gets a new execution, never the closed one.

Erasing a user (`POST /users/forget`) commits the tombstone, stops their
admitted executions, then waits `stopDrainMs` (15 minutes by default; at least
the function's timeout) before erasing: a stop does not interrupt an invocation
already running, which goes on to its next checkpoint. Until then the erasure
answers `erased: false` and the sweep finishes it; the drain is one judgment
for every path — the sweep's reconcile keeps a stopped execution's entry
`running` until the drain has passed, and an execution the platform reports
stopped before the stop was recorded is dated at its first sighting, never
later. An execution whose runner never admitted itself needs no stop: its run
entry meets the tombstone and exits, and so does a wake of a stopped one. The
tombstone takes the user's lock, which every write about the user also takes,
so nothing of theirs lands after it and no second pass is needed.

Deploy one artifact per version: publish a numbered version and point the
`live` alias, which the Function URL is bound to, at it. Each version carries its
compiled bundle and makes it live by itself, only over an older one. Each route
records the version that applied it, and an instance it starts runs on that
version, so its IR and its code always match, even while an older version is
still serving; executions stay on the version that started them. `POST /deploy` of an arbitrary bundle is
refused.

```yaml
Workflow:
  Type: AWS::Serverless::Function
  Properties:
    Runtime: nodejs24.x
    Handler: aws.handler
    Timeout: 60
    AutoPublishAlias: live
    # ExecutionTimeout: the longest journey (waits, delays and the goal window), up to 366 days;
    # pass the same value to journeyLambda({ executionTimeoutMs }) to check it at startup
    DurableConfig: { ExecutionTimeout: 2592000, RetentionPeriodInDays: 30 }
    FunctionUrlConfig: { AuthType: NONE, InvokeMode: BUFFERED }
```

### AWS deployment notes

Checked against a real durable Lambda (Node 24, us-east-1).

**Function URL: `AuthType: NONE`, with the API protected in the app.** Not every caller can
sign a request:

| Caller                                     | Routes                                      |
| ------------------------------------------ | ------------------------------------------- |
| Your backend                               | `/ingest`, `/devices`, `/users/forget`, ... |
| Recipients' mail clients and browsers      | `/t/o`, `/t/l`, `/t/u`                      |
| Gmail / Yahoo one-click unsubscribe        | `POST /t/u/<message>` (RFC 8058)            |
| iOS notification extension, service worker | `POST /t/d`, `POST /t/p`                    |

An alias has one URL and one auth type, and the tracking and one-click routes must stay public:

- `AWS_IAM` would break those routes. SigV4 also takes the `Authorization` header, so the bearer
  could not travel with it.
- CloudFront's origin access control (OAC) does not help either: with OAC, every POST must carry
  the body's SHA-256 in `x-amz-content-sha256`, and a mail provider's one-click POST does not.

Keep the routes public and protect the API in the app: the `API_TOKEN` bearer by default, or
your own `authorize`. Production refuses to serve without one of the two.

**Your own authorization.** `authorize(request, env)` replaces the bearer check on every API
route, in any format you choose: an HMAC over the body, a JWT, a header your proxy adds. It
receives a copy of the request, so it can read the body, and the env the host validated. True
lets the request through, false answers 401, and a throw answers 500 rather than letting the
request in. The tracking routes and `/health` never ask it. `bearerMatches` and
`timingSafeEqual` are exported for building one:

```ts
import { journeyLambda, timingSafeEqual } from 'sendwend/aws';

journeyLambda({
  // ...
  authorize: async (request, env) =>
    timingSafeEqual(
      request.headers.get('x-signature') ?? '',
      await hmac(env.SECRET, await request.text())
    ),
});
```

**Resource policy.** Grant `lambda:InvokeFunctionUrl` to everyone (`FunctionUrlAuthType: NONE`)
and `lambda:InvokeFunction` only with `lambda:InvokedViaFunctionUrl = true`, so the URL cannot
be used to invoke the function directly.

**Put CloudFront and WAF in front, without OAC.** A custom domain needs CloudFront (or another
HTTPS proxy) anyway; Route 53 alone cannot terminate TLS for a Function URL. Add a rate-based WAF
rule there: every request that reaches the function starts a durable execution and is billed,
even one the app answers 401. Reserved concurrency caps what a flood can cost.

**What a request costs.** Every Function URL request is a durable execution of its own:

| Execution                                   | Durable ops | Per million |
| ------------------------------------------- | ----------- | ----------- |
| `GET` (pixel, redirect, `/health`), no step | 1           | about $9    |
| `POST` (an event, an identify), one step    | 2           | about $17   |
| A plain, non-durable Lambda for comparison  | -           | about $1    |
| A journey: email, delay, one wake-up, email | 24          | about $190  |

Durable operations cost $8 per million, on top of Lambda's request and duration charges. That is
negligible at thousands of requests a month and worth a second, non-durable function for HTTP at
tens of millions. Server-side latency stays small: `/health` takes about 6 ms, a write 40–300 ms.

**Quotas.**

- Starting durable executions: 3,000 per second (6,000 in us-east-1, us-west-2 and eu-west-1).
  HTTP requests and journey starts share it.
- 30,000 operations per execution, which cannot be raised. A wait attempt costs about five: the
  callback plus four steps.
- 1 MB per operation's payload. Reads (`GET`, `HEAD`) are answered outside a step so their bodies
  are not checkpointed.

**Timeouts and retention.**

- Set `DurableConfig.ExecutionTimeout` to the longest journey (waits, delays and the goal
  window), up to 366 days, and pass the same value as `journeyLambda({ executionTimeoutMs })`: a
  workflow that could outlive it fails at startup instead of being stopped midway.
- `RetentionPeriodInDays` (1–90) only keeps history after an execution ends. Keep `startRetryMs`
  (12 hours) well under it.
- Keep `stopDrainMs` (15 minutes) at least the function's `Timeout`: a stop does not interrupt a
  running invocation.

**Execution role.**

- `AWSLambdaBasicDurableExecutionRolePolicy` (checkpoints, state, logs).
- On `arn:...:function:<name>` and `arn:...:function:<name>:*`: `lambda:InvokeFunction`,
  `lambda:SendDurableExecutionCallbackSuccess`, `lambda:GetDurableExecution`,
  `lambda:StopDurableExecution` and `lambda:ListDurableExecutionsByFunction`. Durable execution
  ARNs carry the version, so an unqualified ARN alone matches nothing.
- `ses:SendEmail` when sending through SES.

**Versions.**

- Publish numbered versions behind the `live` alias. `$LATEST` lets a paused execution resume on
  changed code.
- Do not delete a version while executions are pinned to it.
- Rolling the alias back does not roll the routes back: the newer bundle stays live until
  `POST /bundle/deploy` from the restored version.

**Emails.** The one-click unsubscribe header needs an https `WORKFLOW_ORIGIN`; over http no
`List-Unsubscribe` is sent. Mailbox providers honour the header only when DKIM signs it, so check
one real message for `dkim=pass` with `list-unsubscribe` in `h=`.

**Memory.** Size it for the app; the store is remote. APNs goes over the package's Node HTTP/2
client, because Node 24's `fetch` speaks HTTP/1.1 only (see `src/http2-client.ts`).

## Node (self-hosted)

The same host as a Node process, with Postgres and nothing else: no Workflow binding, no
durable-function service. The process is the runtime — instances are rows, and workers in every
process started this way take them a turn at a time.

```ts
import postgres from 'postgres';
import { journeyNode } from 'sendwend/node';
import { postgresJsClient } from 'sendwend/postgres-js';
import config from './workflow.config';

const journeys = journeyNode({
  config,
  sql: postgresJsClient(postgres(process.env.DATABASE_URL)),
  vars: { ENVIRONMENT: 'production', API_TOKEN: process.env.API_TOKEN },
  version: { id: process.env.GIT_SHA, createdAt: Date.parse(process.env.BUILD_TIME) },
});
await journeys.start({ port: 8787 });
process.on('SIGTERM', () => void journeys.stop());
```

- `sql` is a client several things may use at once (a pool). `vars` is what the other hosts read
  from their platform's env.
- With `version`, the bundle compiled into the process goes live by itself, only over an older
  one. Without it, deploy with `POST /bundle/deploy`.
- Run as many processes as you like: a run is claimed with `FOR UPDATE SKIP LOCKED`, and every
  write of a turn is fenced by the claim, so a worker that stalled cannot write over the one that
  took its run. One of the processes runs each sweep.
- A step is retried 5 times (10 seconds, doubling) and an attempt may take 10 minutes; a process
  takes 10 runs at once; a run that ended is kept 7 days. `retry`, `concurrency`, `retentionMs`,
  `pollMs`, `sweepMs` and `leaseMs` change them.
- Steps are **at least once**, as on the other runtimes: a process that dies between a step's
  effect and its checkpoint leaves the step to be run again.
- For tests, `journeys.fetch(request)` and `journeys.drain()` run everything in-process with
  nothing started, over PGlite if you like.

- **Set `concurrency` from your slowest action.** A run holds one of the process's places while
  its action runs, so a process does `concurrency ÷ action time` actions a second: at the
  default of 10 and a send that takes a second, that is 10 sends a second, with the process
  and the database idle. Waiting on a provider costs almost nothing — 200 is reasonable on one
  vCPU — and the pool need not grow with it: a connection is held for a query, not an action.

This host is new. Its claim, its wakes and a process killed mid-step are tested on a real
Postgres with several connections and processes (`tests/integration/node-host.test.ts`). On a
2 vCPU Postgres it ran about 450 runs (1,350 actions) a second whatever the size of the user
base up to a million, the database being the limit; `bench/node-host.mjs` measures it.

## Postgres

A host on Postgres (through Hyperdrive, say) keeps Cloudflare Workflows for
execution and the data in its own database. Turn Hyperdrive's query caching off for this
database (`caching: { disabled: true }` on the Hyperdrive config): the engine reads wake
subscriptions, profiles and segment membership right after writing them, and a cached answer
up to 60 seconds old misses wakes and decides on stale data.

```ts
const journeys = journeyWorker<Env>({
  config,
  store: (env, database) => postgresJsStore(env.HYPERDRIVE.connectionString, database),
});
export default { fetch: journeys.fetch, scheduled: journeys.scheduled };
```

The engine's tables live in one Postgres schema, `workflow` unless the config
says `database: { schema }`, so their short names never meet the app's. The
host owns the migrations. `sendwend generate --out <file>` (from
`@sendwend/studio`) writes the tables as one drizzle file on that schema;
re-export it from your drizzle schema and let drizzle-kit write the migration.
Run `--check` in CI to catch an SDK upgrade that changed them. The file is laid
out the way a prettier-compatible formatter at 100 columns lays it out, so
formatting it changes nothing and a regeneration shows only real changes. The unique index
on `event` is on `(user_id, event_id)`: regenerate and migrate before deploying —
the deploy check verifies the unique indexes and constraints as well as the columns, and refuses
to run until they match. Without drizzle,
`renderPostgresDdl()` returns the same tables as plain DDL. Nothing creates or
alters them at runtime: `POST /bundle/deploy` checks the live database first
and answers 503 with every missing table or column.

**Upgrading to 16.2 (message content).** One new table, `message_content` —
regenerate the drizzle file (`sendwend generate`) and run the migration before the new
version serves; `POST /bundle/deploy` answers 503 without it. No data step: copies sent
before keep no content. Visitors who never sign in are no longer deleted after 90 idle
days (see [Visitors and devices](#visitors-and-devices)).

**Upgrading to 16.0 (conditions in SQL, identity).** Two breaking changes land in
16.0, and the data comes along: `upgrade/16.0.sql`, shipped in the package, moves a
15.x database to the 16.0 tables in one transaction.

What changes in the tables. The engine keys every table by `subject_id`, an internal
UUIDv7 per person, instead of `user_id`; the new `identity` table maps the app's
`userId` and `visitorId` to it and the new `subject` table says whether it is a user
or anonymous. The `visitor` table and the device's `user_id` / `visitor_id` columns
are gone: a device always has an owner subject.

The steps, in order:

1. **Let running journeys end.** Their instances carry 15.x parameters (`userId`
   where 16.0 reads `subject`) and cannot carry on under 16.0; the script refuses
   while any entry is `running`. `SELECT instance_id, workflow FROM workflow.entry
   WHERE status = 'running'` lists them. To end them sooner, terminate the instances
   on the platform (the Cloudflare dashboard, `StopDurableExecution` on AWS; on Node,
   delete their rows from `run_step` and `run` while the host is stopped) and mark
   their entries failed: `UPDATE workflow.entry SET status = 'failed' WHERE status =
   'running'`.
2. **Stop ingest**: pause the queue consumer or the producers, and the scheduled
   sweep, so nothing writes while the tables change. Batches queued meanwhile are
   applied by 16.0 afterwards.
3. **Back up**, then **run the script** against the database:
   `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f node_modules/sendwend/upgrade/16.0.sql`.
   With `database: { schema }` in the config, edit its `search_path` line first. Every
   user id, visitor and device owner gets a subject dated from the first thing known
   about them; a visitor who had signed in maps to their user's subject, as a merge
   does in 16.0; an erased user stays erased; a segment seed or date-trigger send under
   way starts its pass again (neither repeats anything). It changes everything or
   nothing, and refuses a schema already upgraded.
   If your migrations are drizzle-kit's, do this step through them instead: regenerate
   the drizzle file (`sendwend generate`), let drizzle-kit generate the migration so
   its snapshot moves to 16.0, and replace that migration's SQL with the script's
   statements between `BEGIN` and `COMMIT` (drizzle-kit runs it in a transaction of
   its own). Otherwise regenerate the drizzle file afterwards, so `--check` passes.
4. **Deploy 16.0** and resume ingest. `POST /bundle/deploy` refuses to run until the
   tables match.

What changes in code:

- Conditions are answered in SQL, by the same compiler as segments, so there is one
  set of semantics: no cross-type coercion (`'5' > 3` is false), strings compare by
  code point, and `exists` holds for any JSON value. Check conditions that relied on
  coercion.
- `evaluateCondition`, `matchesWhere`, `EvaluateOptions` and `JourneyFactSource` are
  removed. `FactSource` drops `countEvents` and `getSegmentCondition` and gains
  `holds(condition, options)` and `segments()`. The store drops
  `getSegmentCondition`, `listSegments` and `pageEventPayloads`, and `DateCandidate`
  loses `certain`.
- `sendwend/testing` runs conditions on PGlite: add `@electric-sql/pglite` to your
  dev dependencies.
- An action's context is `{ userId, subject, idempotencyKey }`: `userId` is
  `string | undefined` (undefined for a visitor who never signed in), read when the
  action runs. Journey params carry `subject`, and `userId` when known at entry.
- Engine and store interfaces say `subject` where they said `userId` for the person a
  row is about (`JourneyContext`, `OutboundMessage`, observer events, `EventInput`,
  `EntryInput`, `MessageRecord`, `DateCandidate`, `OwedStart`, `UserErasedError`). The
  store gains `resolveSubject`, `findSubject`, `userIdOf` and `pruneAnonymous`, and
  loses `linkVisitor`, `linkedUser`, `touchVisitor` and `pruneVisitors`;
  `unbindDevice` takes the time.
- A user id no longer has a reserved `visitor:` prefix, and `POST /users/forget` with
  a `visitorId` that has signed in answers 409.
- SQL of your own over the engine's tables (reports, dashboards) joins `identity` to
  get from a user id to a subject: `JOIN workflow.identity i ON i.subject_id =
  e.subject_id AND i.kind = 'user'`.

**Upgrading to 15.0 (segment engine).** A breaking change with no migration
path for old segment data. `sweep_pass` is gone; `segment_state` (when each
user's timed conditions next can turn) and `segment_subject` (the users the
engine has evaluated) are added; `segment` gains `seed_cursor`,
`segment_member` gains `occurrence`, and `segment_start` is rebuilt (one row
per owed start, keyed by occurrence and workflow, with `next_attempt_at` and
`attempts`). Regenerate the drizzle file and let drizzle-kit write the
migration, empty the segment tables, and redeploy: the deploy seeds every
segment again, which starts nothing. The store's segment methods are replaced
by `store.segments`, `sweepSegmentsPaged` is removed, and a segment entry's
ledger occurrence is now `$segment:<segment>:<occurrence>`.

**Upgrading to 12.0 (re-entry).** A breaking change with no migration path for
old data. Every `workflow()` needs a `reentry` policy (`{ mode: 'never' }` is
the old behaviour). The IR is version 3 (`reentry` is required), so IRs stored
by an earlier version no longer parse, and every content hash changes. The
tables change:

- `entry`: one row per entry instead of one per `(workflow, user_id)` — the
  primary key moves to `instance_id`, a NOT NULL `occurrence` column is added
  with a unique index on `(workflow, user_id, occurrence)`, and the separate
  `instance_id` index goes (the primary key covers it).
- `trigger` and `segment_trigger`: a NOT NULL `reentry` jsonb column.

Old ledger rows, stored IRs and journeys in flight are not migrated: the engine
has no meaning for an entry without an occurrence or an IR without a policy.
Drain or reset the engine's data (or migrate it as you see fit), regenerate the
drizzle file (`sendwend generate`), let drizzle-kit write the migration, and
redeploy, which rewrites the routes. `POST /bundle/deploy` refuses to run until
the new columns and indexes exist.

**Upgrading to 12.7 (self-hosted runtime).** Two tables are added, `run` and
`run_step`, the state of `sendwend/node`. Regenerate the drizzle file and
let drizzle-kit write the migration; `POST /bundle/deploy` refuses to run until
they exist, on every runtime (the schema check knows one set of tables). On
Cloudflare and AWS they stay empty.

**Upgrading to 12.5 (a sweep that carries on).** One table is added,
`sweep_pass`: where the segment sweep's pass over the users stands (one row
while a pass is under way). Regenerate the drizzle file and let drizzle-kit
write the migration, before the new version serves; `POST /bundle/deploy`
refuses to run until it exists. A sweep now stops after about 30 seconds on
the segments and the next one carries on, so its response may say
`finished: false` with empty `sizes`.

**Upgrading to 12.3 (date triggers).** Two tables are added, `date_trigger`
(the routes) and `date_run` (how far each send got). Regenerate the drizzle
file and let drizzle-kit write the migration, before the new version serves;
`POST /bundle/deploy` refuses to run until they exist. **A workflow on
`trigger.date` now runs.** Until this version it compiled, deployed and never
started (`unrouted`); one whose time is still ahead when the new version
deploys will fire at that time, to every known user unless it has a `filter`.
One whose time has passed is recorded as over and does nothing. Check the date
triggers you have before upgrading.

**Upgrading to 12.2 (segment entry).** `segment` gains a nullable
`seeding_since` (set while a new or changed segment's membership is being
established). Regenerate the drizzle file and let drizzle-kit write the
migration, before the new version serves; it needs no data step, and the
segments already deployed keep working as they did (a null is a seeded
segment). What changes is what a deploy does from then on: a segment shipped
together with its `trigger.enters`, or one whose condition was edited, used to
start a journey for everyone it covered at the next sweep, and now starts none
for them. To reach everyone in a segment, name it in a trigger's `filter`.
`POST /bundle/deploy` refuses to run until the column exists.

**Upgrading to 12.1 (unsubscribe clicks).** `message_link` gains a nullable
`purpose` (null for a link of the email's content, `'unsubscribe'` for its
unsubscribe link). Regenerate the drizzle file and let drizzle-kit write the
migration; it needs no data step. Links recorded before the upgrade keep a null
purpose, so clicks on the unsubscribe links of emails already sent go on
counting as clicks; emails sent after it are measured without them.
**Run the migration before the new version serves.** The column is nullable and
the previous version ignores it, so migrating first is safe; the other order is
not — the new code writes and reads the column on every tracked email, so
without it those sends fail and are retried, and tracked links (the unsubscribe
link included) answer 500. `POST /bundle/deploy` refuses to run until the column
exists, but a version already serving does not wait for it.

**Upgrading to 9.1 (at-most-once delivery).** `message` gains a nullable
`claimed_at` (set just before the transport takes a copy, cleared when the send
throws). Regenerate the drizzle file and let drizzle-kit write the migration; it
needs no data step, and rows from before keep their meaning — a copy from before
the upgrade has no claim, and its `delivered_at` still says it was sent.
`POST /bundle/deploy` refuses to run until the column exists.

**Upgrading to 6.0 (topics).** `suppression` gains a nullable `topic`
column, loses its `(user_id, channel)` primary key and gets a
`UNIQUE NULLS NOT DISTINCT (user_id, channel, topic)` constraint (Postgres 15+),
and `message` gains a nullable `topic` (written for email and push copies).
Regenerate the drizzle file and let drizzle-kit write the migration; it needs no
data step. Rows from before keep their meaning: a `suppression` row whose
`topic` is null is an opt-out from the whole channel, which is what every
unsubscribe recorded before topics was.

### Deploying is `cf deploy`

The journeys are compiled into the Worker, so a new version carries its own
bundle. Add Cloudflare's version metadata binding and each new version makes
that bundle live by itself, with nothing to call after `cf deploy`:

```ts
// cloudflare.config.ts, in worker.env
CF_VERSION_METADATA: bindings.versionMetadata(),
```

The first request or cron run an isolate serves reads which version's bundle
is live (one row, `workflow.deployment`) and applies its own only over an older
version, in the same transaction that records it. Isolates of the old version
keep serving for a few seconds after a deploy; they can never put their routes
back. Until the new version first runs, events still follow the old routes.
The check runs once per isolate, in the background; a failure (migrations not
applied, say) is logged and retried a minute later.

With a gradual deployment the newest version's bundle goes live as soon as
that version serves its first request, whatever share of traffic it has.

Rolling back (`cf workers deployments create` with an older version at 100%) restores that
version, which does not apply itself over
the newer one. Call `POST /bundle/deploy` after a rollback: it applies the
running version's bundle whatever is live, and records that version as the live
one — so a newer version that serves again later puts its own bundle back, as a
deploy always does.

On Postgres the engine also keeps:

- **Reporting.** Instances, every message copy, opens and clicks, recorded
  by the default observer. With `WORKFLOW_ORIGIN` set, email links and an open
  pixel are tracked through the Worker's `/t/...` routes. Each open and click
  is classified as a person's or a machine's (Apple Mail Privacy Protection,
  link scanners, prefetches). A click from a cloud's or a mail security
  vendor's network is a machine's; one from a corporate web proxy's (Zscaler,
  Cisco…) is a machine's only if it also came within a second of delivery or
  with another link, since staff browse through those. The network is known on
  Cloudflare only, so on AWS and Node these two rules do not apply and the
  human click rate reads higher. An email's unsubscribe
  link gets a confirmation page; which link that is was fixed when the email was sent. Following it is
  recorded, and counts as an open, but is not a click of the copy: `clicked_at`
  and the click rates are about the links of the content.
  A push carries `message_id`; report the tap with `messageOpened`.
- **Segments.** Membership changes where the data does: one SQL statement,
  under the user's lock, evaluates the segments a write can move and records
  who entered (each entry with its own occurrence id) and who left. An entry
  owes its journeys' starts as rows of `segment_start`, tried right away and,
  if a start fails, retried by the sweep with backoff (from a minute, doubling,
  at most a day); leaving drops the starts still owed. A failed start is
  logged, not thrown to the caller that wrote the data. The cron trigger runs
  `sweepSegments`, which seeds the segments a deploy brought in new or changed
  (128 users per step, from a cursor kept on the segment, so a redeploy of the
  same segment carries on), re-checks the users whose timed conditions are due
  (`segment_state.recheck_at`), retries owed starts and records each segment's
  size. Before that it starts the journeys of the date triggers that are due.
  `POST /segments/sweep` runs it on demand. Its response counts the
  (segment, user) pairs it evaluated as `evaluated`. **A sweep spends a bounded
  time** (about 30 seconds on the segments, as much on the date triggers);
  `finished: false` says work is left for the next one, and `sizes` is empty
  until a sweep finishes.

`@sendwend/studio/postgres` reads all of it for the studio.

## HTTP surface

`handleRequest` serves the ingest API. It applies the same production gate as
the full host: with no `API_TOKEN` and an `ENVIRONMENT` that is not a mode that runs open
(`development`, `test`; a host's config can name more), everything but `GET /health` and
`/t/...` answers 503.

- `GET /health` is the only unauthenticated one, besides the provider reports
  (`/feedback/...`), which are signed by the provider instead. Every other route asks the
  host's `authorize`, or without one the `API_TOKEN` bearer: its scheme is
  matched case-insensitively and the token compared in constant time.
- `POST /ingest` takes `{ userId?, visitorId?, profile?, at?, events? }` with at
  least one id, each event being `{ event, payload?, ts?, id? }`, and answers
  `{ profile?, events }`, each event's result naming the id it was recorded under.
  The whole batch is checked first, one bad part refuses all of it; then a visitor
  merges, the profile is merged and the events recorded in order. Event names
  beginning with `$` are reserved.
  `ts` is epoch milliseconds: a non-negative integer no later than five minutes
  ahead of the host's clock (400 otherwise). Profile values are scalars (string,
  number, boolean); a property set to `null` is removed, which is the only way to
  unset one. Nested objects are refused with a 400. A property written with a later
  `at` keeps its value. An event's `payload` may be at most 128 KiB as JSON
  (`MAX_EVENT_PAYLOAD_BYTES`): a larger one refuses the batch with a 400 naming the
  event and its size. A triggering event's payload travels in the instance's
  parameters for the whole journey, and the runtimes cap those.
- A user with an erasure tombstone (`POST /users/forget`, finished or not) is
  refused on `/ingest` and `/devices` with a 410: nothing is
  written about them between the stop of their journeys and the erase, and the
  id is never reactivated after it.
- A body that is not JSON answers 400, never 500.
- `POST /devices` takes `{ userId, token, platform, ts? }`;
  `POST /devices/unbind` and `POST /devices/remove` take `{ token }`.
- `POST /messages/opened` takes `{ userId, messageId }`.
- `POST /messages/email` and `POST /messages/push` take `{ template, userId?, email, props?, tag? }` (`email` for an email only, `userId` required for a push); any other field is refused
  and an optional `Idempotency-Key` header, and send a transactional template now (see
  [Transactional messages](#transactional-messages)). Every refusal answers
  `{ error, code }`. The bare API (`handleRequest`) answers them 404.
- `POST /broadcasts/:id/preview` answers `{ id, audience }`; `POST /broadcasts/:id/launch`
  takes `{ confirm, at? }` (`at` in epoch milliseconds or ISO 8601) and answers
  `{ id, audience, run }`; `GET /broadcasts/:id` answers `{ id, runs }`, latest first;
  `POST /broadcasts/:id/cancel` answers `{ id, run }`. A run is `{ at, status, entered,
  finishedAt? }`, its status `scheduled`, `sending`, `done`, `canceled` or `missed`. Refusals
  answer `{ error, code }`: 404 `broadcast_not_found` (not a deployed, running broadcast) or
  `no_launch_under_way`, 409 `audience_changed` (with the `audience` now),
  `broadcast_changed` or `broadcast_running`, 400 `invalid_request`.
- `POST /feedback/resend` and `POST /feedback/ses` take the email providers' bounce and
  complaint reports (see [Bounces and complaints](#bounces-and-complaints)) and answer
  `{ ok: true, recorded }`, the number of copies on record they stopped email for; 401 when the
  signature does not verify, 403 for an SNS topic not listed, 404 while the route is off, and
  503 (which the providers retry) while a recent report's email is not on record yet, SNS's
  certificate cannot be fetched or a subscription confirmation failed.
- `GET /subscriptions/:userId` answers `{ email: { all, topics }, push: { all, topics } }`
  (`true` is subscribed; each channel's `topics` has one key per topic the
  deployed bundle declares). `PUT /subscriptions/:userId` takes a partial body
  `{ email?: { all?, topics? }, push?: { all?, topics? } }` and changes only
  what it names, per channel: `all: false` opts out of the whole channel,
  `topics: { newsletter: false }` of one topic on it, and `all: true` clears
  the channel-wide opt-out only (a topic opted out on its own stays off until
  named). An answer's `all: false` masks every topic of that channel, whatever
  the topic's own flag says. An undeclared topic, an unknown channel or a
  non-boolean answers 400 with the field paths; an erased user 410. Changing
  `email.all` wakes the waits on `reachable('email')`, `push.all` those on
  `reachable('push')`.
- `GET /subscriptions/by-message/:messageId` answers the same record for the
  recipient of that copy, plus `message: { channel, topic }` (`channel` is
  `email` or `push`, the channel the copy went out on); `PUT` takes the same
  patch as `/subscriptions/:userId` and answers as the GET does. The message id
  is the capability (the `m` of an email's `preferencesUrl` link), so the app
  proxies and rate-limits these routes behind its own API; the bearer still
  guards them. An id that names no copy — never sent, not a UUID, or erased
  with its user — or a transactional copy (`topic` null) answers 404, the rule
  `/t/u` applies; a user whose erasure is pending answers 410, as above.
- `POST /users/forget` takes `{ userId }`; the erasure takes the user's opt-outs
  with the rest, since nothing is ever sent to that id again.
- `POST /deploy` takes a compiled bundle and swaps the routing table atomically.
  It answers 409 when the bundle would break journeys still running, listing
  them (see [Versioning](#versioning)); `?force=1` deploys anyway and reports
  what it broke in `inFlight`. `POST /bundle/deploy` takes the same `?force=1`.

`journeyWorker` adds `GET /bundle` (the compiled config), `POST /bundle/deploy`
(deploy it), `GET /preview/<key>`, `POST /segments/sweep`, and the `/t/...`
tracking routes recipients open, which need no bearer. `POST /t/u/<message>`
(the one-click unsubscribe, and the confirmation page's first button) opts the
recipient out of that email's topic; with `?scope=all` (the second button) out
of every email. A transactional email never carried the link, so every `/t/u`
variant answers 404 for it. With a contract, an event or identify it refuses is
answered with a 400 and the field paths, before anything is stored, woken or
started.

### Give each event an `id`

`id` is the occurrence's identity **for that user**, and sending the same one
twice records it once. This matters because every count- and window-based condition reads the
event log, so a second copy of one event silently changes what a journey
decides.

Only the sender knows whether two deliveries describe one occurrence or two, so
the engine never guesses. An event that arrives without an id is given a fresh
one, which records it as its own occurrence. If you retry a request, send an id
you can reproduce and the retry costs nothing.

```json
{ "id": "order-8841-confirmed", "userId": "u_123", "event": "purchase" }
```

Use something that identifies the occurrence, not the event name: a row id from
your own system, an upstream webhook's delivery id, or a message id from your
queue. The id is scoped to the user (the unique key is `(subject_id, event_id)`),
so two users may reuse one id without one of them losing their event. Workflows emitting events through `.sendEvent()` already do this, passing
the node's identity within the running instance.

## Entry policy

Whether a user enters again is the workflow's [`reentry`](#re-entry) policy,
decided on the entry ledger atomically under concurrent ingests. Whatever the
mode, one occurrence enters at most once. An entry whose instance died records a
failure, not a journey the user received: it blocks nothing, and a retry of the
same occurrence reclaims its row.

The entry commits before the platform creates the instance, so a host cut off
between the two leaves an entry with nothing behind it. Two things repair it: a
retry of the same event (same `id`) creates the missing instance — the
instance id is the platform's identity too, so a second create is harmless — and
the sweep's maintenance marks an entry left unadmitted for 15 minutes, whose
instance the runtime does not know or reports ended, as failed, so the user's
next trigger re-enters. Neither can start a second journey for the occurrence.

An instance can also end after it was admitted without finalizing its entry:
terminated from the dashboard or the API, errored for good because a step kept
failing, or evicted. The same maintenance samples the entries admitted more than
15 minutes ago (a bounded random sample each sweep, so every entry is reached
eventually however many journeys are running), and one whose instance the
runtime reports `complete`, `errored` or `terminated`, or no longer knows, is
marked failed, its wake subscriptions dropped and its ending reported — what the
finalize step would have done. An instance still running, or one whose lookup
fails for any other reason, is left alone. It no longer counts as running, so
the next trigger the policy allows enters again.

## Exports

| Subpath                | Contents                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| `sendwend`             | The DSL, `defineContract`, `defineConfig`, `compileConfig`, `compileBundle`, `plan`, templates, IR |
| `sendwend/engine`      | The interpreter (`runJourney`) and its ports, wake-up channels, bucketing                          |
| `sendwend/cloudflare`  | `journeyWorker`, `JourneyRunner`, `handleRequest`, the ingest functions, senders, the store        |
| `sendwend/store`       | The `JourneyStore` port, the Postgres store, `renderPostgresDdl`, `renderDrizzleSchema`            |
| `sendwend/client`      | `JourneyClient`, the producer side of the HTTP API                                                 |
| `sendwend/postgres-js` | `postgresJsStore`, the Postgres store over postgres.js (peer `postgres`)                           |
| `sendwend/react-email` | `registryRenderer`, the email renderer over the registry (peers `react`, `react-dom`)              |
| `sendwend/push`        | `registryPushRenderer`, push content from the registry                                             |
| `sendwend/apns`        | `ApnsPushSender` over an `ApnsProviderToken`, token-based APNs over HTTP/2                         |
| `sendwend/apns-relay`  | `startApnsRelay`, the Node HTTP/1.1 to HTTP/2 relay for `cf dev`                                   |
| `sendwend/fcm`         | `FcmPushSender` over an `FcmAccessToken`, FCM HTTP v1 for Android                                  |
| `sendwend/webpush`     | `WebPushSender` over a `VapidSigner`, `generateVapidKeys`; standard Web Push with VAPID            |
| `sendwend/webhooks`    | `SlackWebhookSender` and `DiscordWebhookSender`                                                    |

## Testing

See [TESTING.md](./TESTING.md). The interpreter runs against in-memory ports (with
conditions answered on PGlite) and
the Cloudflare adapter against fakes that dispatch on the exact SQL strings the
real code sends, so changing a query means updating the fake, deliberately.

In an app, `compileConfig(config)` makes the compiled IR snapshot-testable, and
`createSimulator` from `sendwend/testing` runs a journey on a virtual clock,
with `registryRenderer` and `registryPushRenderer` rendering what it sends.

**Conditions are answered in SQL, everywhere.** A branch, a wait, a goal, an
exit, a trigger's `where` and `filter` and a date trigger's filter are compiled
to one statement over the user (`conditionHolds`), the same compiler segments
use, so there is one set of semantics and no JavaScript evaluator to drift from
it. The simulator therefore runs its conditions on an embedded Postgres: add
`@electric-sql/pglite` to your dev dependencies (an optional peer of
`sendwend`). It starts on the first condition a run asks, once per process.

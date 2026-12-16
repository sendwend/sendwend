# Sendwend

[![npm](https://img.shields.io/npm/v/sendwend)](https://www.npmjs.com/package/sendwend)
[![CI](https://github.com/sendwend/sendwend/actions/workflows/ci.yml/badge.svg)](https://github.com/sendwend/sendwend/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

**Customer journeys as TypeScript.** The welcome series, trial reminders and win-back emails your
product sends are written as typed code, reviewed in pull requests, and run on your own
infrastructure with the data in your own Postgres.

[Docs](https://sendwend.com/docs) · [Quickstart](./examples/node-quickstart) ·
[19 example journeys](https://sendwend.com/workflows) ·
[Comparison](https://sendwend.com/docs/get-started/comparison)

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

![Sendwend Studio rendering a checkout-recovery journey as a canvas](./.github/assets/studio-canvas.png)

## Why

Most journey tools are a visual canvas inside a SaaS: no diff, no code review, no tests, a bill
per stored profile, and your users' data copied into someone else's database. An AI coding agent
cannot help with a canvas either. In Sendwend a journey is code:

- **Typed end to end.** Events, profile fields and template props come from one Zod contract, so a
  misspelled event, an undeclared field or a missing prop fails in your editor, for you and for an
  agent alike.
- **Safe to change while users are in it.** Journeys compile to a versioned IR. Every user stays on
  the version they entered on, and a deploy that would break them (say, removing a template they
  will still be sent) is rejected with the list of affected versions.
- **Testable.** `timeScale` fast-forwards time locally, so a 7-day journey runs in minutes against
  real Postgres and real templates, and journeys run in-process in tests.
- **Your infrastructure, your data.** One generic runner executes every journey on Cloudflare
  Workflows, AWS Lambda durable functions or a plain Node process. Profiles, events, every message
  copy, opens and clicks live in a `workflow` schema in your Postgres. MIT-licensed, no
  per-profile pricing.

Studio (`sendwend dev`) shows every journey as a canvas, previews every email, push, Slack and
Discord template, and reads reports from your database. It is read-only on purpose: changes
happen in code.

## Try it

The [Node quickstart](./examples/node-quickstart) runs a journey end to end with Node and Postgres
only, printing emails to the terminal:

```bash
git clone https://github.com/sendwend/sendwend && cd sendwend
pnpm install
pnpm --filter sendwend --filter @sendwend/core --filter @sendwend/studio build
cd examples/node-quickstart
pnpm db:up && pnpm db:init   # Postgres in Docker, or set DATABASE_URL
pnpm dev                     # then, in another terminal: pnpm send u_1
```

To add it to your own project:

```bash
pnpm add sendwend zod
pnpm add -D @sendwend/studio
```

and follow [Installation](https://sendwend.com/docs/get-started/installation).

## Hosts

| Host                                                                   | Execution                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| [Cloudflare](https://sendwend.com/docs/integrations/cloudflare)        | A Worker on Cloudflare Workflows, Postgres through Hyperdrive |
| [AWS Lambda](https://sendwend.com/docs/integrations/aws-lambda)        | One Lambda durable function behind a Function URL             |
| [Node + Postgres](https://sendwend.com/docs/integrations/self-hosting) | A Node process; instances are rows, claimed by workers        |

Channels: email (React Email, over Amazon SES, Cloudflare Email or Resend), Web Push, APNs, FCM, Slack and
Discord. Sendwend has no visual editor, SMS or in-app messages; if the people building journeys do
not write code, a SaaS tool is the better fit (see the
[comparison](https://sendwend.com/docs/get-started/comparison)).

## Packages

| Package                                 | What it is                                                  |
| --------------------------------------- | ----------------------------------------------------------- |
| [`sendwend`](./packages/sendwend)       | The DSL, the compiler, the interpreter and the three hosts  |
| [`@sendwend/core`](./packages/core)     | The contract and client, for an api that only sends events  |
| [`@sendwend/studio`](./packages/studio) | A local studio for workflows, message templates and reports |

## Examples

| Example                                                  | What it shows                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| [`examples/node-quickstart`](./examples/node-quickstart) | The smallest project that runs end to end, on Node and Postgres |
| [`examples/playground`](./examples/playground)           | Seven journeys and 28 templates opened in the studio            |
| [`examples/cloudflare-demo`](./examples/cloudflare-demo) | A Worker on Cloudflare Workflows with a local Postgres          |

## Versioning

The packages follow semver: every breaking change is a major version, listed under "Breaking
changes" in its changelog ([`sendwend`](./packages/sendwend/CHANGELOG.md),
[`@sendwend/studio`](./packages/studio/CHANGELOG.md)). Journeys already running are protected
across SDK upgrades the same way as across your own deploys: `sendwend plan` checks a new bundle
against every version still in flight before you ship it.

## Development

```bash
pnpm install
pnpm check-types
pnpm test
pnpm build
```

Node 24 and pnpm 12. Tests that need a real Postgres run only with `WORKFLOW_TEST_DATABASE_URL`
set. Changes to a published package need a changeset (`pnpm changeset`); merging to `main` opens
the release PR, and merging that publishes to npm.

Questions and ideas are welcome in [issues](https://github.com/sendwend/sendwend/issues).

## License

MIT

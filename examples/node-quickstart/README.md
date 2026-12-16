# Node quickstart

The smallest Sendwend project that runs end to end: one contract, email, push, Slack and
Discord templates, six journeys, served by a plain Node process over Postgres. Emails and team
posts are printed to the terminal, so no provider is needed, and time runs 8,640× faster, so the journey's 3-day delay passes in 30
seconds.

```ts
workflow({
  id: 'welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
  goal: performed(e.activated),
})
  .email(email.welcome, { name: u.name, locale: u.locale })
  .discord(discord.newMember)
  .delay('3 days')
  .email(email.nudge, { name: u.name });
```

## Run it

From the repository root (Node 24, pnpm 12, Docker or any Postgres 15+):

```bash
pnpm install
pnpm --filter sendwend --filter @sendwend/core --filter @sendwend/studio build
cd examples/node-quickstart

pnpm db:up        # Postgres 17 in Docker on port 54321 (or set DATABASE_URL to your own)
pnpm db:init      # create the engine's tables in the `workflow` schema
pnpm dev          # the journey host on http://localhost:8787
```

In a second terminal:

```bash
pnpm send u_1               # a sign-up: "Welcome aboard" prints at once, the nudge 30 s later
pnpm send u_2               # another sign-up...
pnpm send u_2 activated     # ...that activates within 30 s: the goal is met, no nudge is sent
pnpm studio                 # the journey as a canvas and the email previews, on http://localhost:4321
```

Everything the engine knows is in your database: `psql postgres://postgres:pw@localhost:54321/workflow`
and look at the `workflow` schema (profiles, events, the entry ledger, every message copy).

To see the Studio with full charts, fill a second database with 90 days of simulated history and
open it. Nothing in it happened, your `workflow` database is not touched, and no host should run
on it:

```bash
pnpm backfill               # replaces `workflow_backfill` on the same Postgres
pnpm studio:backfill
```

## Files

| File                   | What it is                                                                   |
| ---------------------- | ---------------------------------------------------------------------------- |
| `src/contract.ts`      | The events and profile fields, as Zod schemas; your api imports it too       |
| `src/email/*.tsx`      | React Email templates with typed props                                       |
| `src/push/*.ts`        | Push templates: the notification's title and body                            |
| `src/slack.ts`         | Posts to the team's Slack channel                                            |
| `src/discord.ts`       | Posts to the community's Discord channel                                     |
| `src/workflows.ts`     | The journeys (welcome, checkout recovery) and the segments they use          |
| `workflow.config.ts`   | Registers it all; read by the host, the compiler and the studio              |
| `src/server.ts`        | The host: `journeyNode` over a postgres.js pool, with a console "transport"  |
| `workflow.stats.ts`    | The Studio's reports, People and timelines, read from this database          |
| `scripts/seed.mjs`     | `pnpm seed`: 60 people through the running host, for a Studio with real data |
| `scripts/backfill.mjs` | `pnpm backfill`: 90 days of simulated history in a database of its own       |

## Journeys

| Journey              | Starts when              | What it does                                                                            |
| -------------------- | ------------------------ | --------------------------------------------------------------------------------------- |
| Welcome              | `sign_up`                | Welcome email, a hello on Discord, a nudge 3 days later unless they activated           |
| Checkout Recovery    | `checkout_started`       | Pro: one reminder; others: a reminder, a push, then a last call a day later             |
| Re-engagement        | enters `inactive_7d`     | "We miss you", waits 3 days for a login, a last check-in if not                         |
| Trial Ending         | `trial_started`          | Tells Slack; an email on day 11 and a push on day 13, unless they bought                |
| Winback              | `subscription_cancelled` | Tells Slack why; an offer a week later, a push before it ends; buying again is the goal |
| Post-purchase Review | `purchased`              | A cheer on Discord; two days later, a short feedback request                            |

## Languages

`src/email/welcome.tsx` is written in English and Chinese, its subject included. `locale` is a prop
of the template: the workflow fills it from the profile (`locale: u.locale`), and someone without one
gets English. In the Studio, open Welcome and pick a language above its preview props.

## Push, Slack and Discord

- **Slack and Discord** posts go to `WEBHOOK_SLACK_TEAM` and `WEBHOOK_DISCORD_COMMUNITY`. Unset, the
  host prints them.
- **Push** goes to the devices registered with `POST /devices`; someone without one is skipped. To
  send for real, configure `push.apns` or `push.fcm` in `workflow.config.ts`.

## Next

- Swap the console transport for `emailTransport` from `sendwend/resend`, or from
  `sendwend/transports/ses` (SES) or `sendwend/transports/cloudflare-email` (Cloudflare Email), and send events from your api with `JourneyClient` (`sendwend/client`).
- [Self-hosting](https://sendwend.com/docs/integrations/self-hosting) covers Docker, several
  processes and graceful shutdown; [Installation](https://sendwend.com/docs/get-started/installation)
  the Cloudflare host.

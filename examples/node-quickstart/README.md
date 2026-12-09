# Node quickstart

The smallest Sendwend project that runs end to end: one contract, two email templates, one
journey, served by a plain Node process over Postgres. Emails are printed to the terminal, so no
email provider is needed, and time runs 8,640× faster, so the journey's 3-day delay passes in 30
seconds.

```ts
workflow({
  id: 'welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
  goal: performed(e.activated),
})
  .email(email.welcome, { name: u.name })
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

## Files

| File                 | What it is                                                                  |
| -------------------- | --------------------------------------------------------------------------- |
| `src/contract.ts`    | The events and profile fields, as Zod schemas; your api imports it too      |
| `src/email/*.tsx`    | React Email templates with typed props                                      |
| `src/workflows.ts`   | The journey                                                                 |
| `workflow.config.ts` | Registers it all; read by the host, the compiler and the studio             |
| `src/server.ts`      | The host: `journeyNode` over a postgres.js pool, with a console "transport" |

## Next

- Swap the console transport for `sesEmailTransport` (`sendwend/transports/ses`) or Cloudflare
  Email, and send events from your api with `JourneyClient` (`sendwend/client`).
- [Self-hosting](https://sendwend.com/docs/integrations/self-hosting) covers Docker, several
  processes and graceful shutdown; [Installation](https://sendwend.com/docs/get-started/installation)
  the Cloudflare host.

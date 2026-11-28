# Sendwend

Code-first customer journeys. Workflows are written as TypeScript, compiled to a versioned IR and
run by one generic runner on Cloudflare Workflows, AWS Lambda durable functions or Node, with the
data in your own Postgres.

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

## Packages

| Package                                 | What it is                                                  |
| --------------------------------------- | ----------------------------------------------------------- |
| [`sendwend`](./packages/sendwend)       | The DSL, the compiler, the interpreter and the three hosts  |
| [`@sendwend/studio`](./packages/studio) | A local studio for workflows, message templates and reports |

## Examples

| Example                                                  | What it shows                                          |
| -------------------------------------------------------- | ------------------------------------------------------ |
| [`examples/playground`](./examples/playground)           | A project opened in the studio (`pnpm dev`)            |
| [`examples/cloudflare-demo`](./examples/cloudflare-demo) | A Worker on Cloudflare Workflows with a local Postgres |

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

## License

MIT

# Cloudflare demo

A Worker on Cloudflare Workflows with a local Postgres: two short journeys (delays of seconds) that
show an event starting a journey, a branch on whether the user clicked, a custom action, a wait
for an event with a timeout, and a goal that exits early. It is the project the
[Installation](https://sendwend.com/docs/get-started/installation) guide follows.

```bash
# from the repository root
pnpm install
pnpm --filter sendwend --filter @sendwend/core build
cd examples/cloudflare-demo

pnpm db:up      # Postgres 17 in Docker on port 54320, tables created
pnpm dev        # cf dev on http://localhost:8787
```

Then deploy the bundle and send a sign-up:

```bash
curl -X POST http://localhost:8787/bundle/deploy
curl -X POST http://localhost:8787/ingest -H 'content-type: application/json' \
  -d '{"userId":"u_1","profile":{"email":"ada@acme.test","plan":"Pro"},"events":[{"event":"demo_signup","payload":{},"id":"signup-u_1"}]}'
```

`cf dev` logs each message and writes its rendered HTML under `.cloudflare/tmp/email/`; the Local
Explorer at <http://localhost:8787/cdn-cgi/local/explorer> lists every email the `EMAIL` binding
sent.
`pnpm db:down` removes the database.

The Worker's bindings live in `cloudflare.config.ts`. To deploy, create the Hyperdrive config,
put its id in that file and deploy with the API token (production requires it):

```bash
cf deploy --secrets-file .secrets.production   # holds API_TOKEN=…; keep it out of git
```

Later deploys keep the secret: `pnpm deploy` is enough, and
`cf workers secrets update API_TOKEN` changes it.

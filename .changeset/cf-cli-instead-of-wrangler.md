---
'@sendwend/studio': major
'sendwend': patch
---

Move from Wrangler to Cloudflare's `cf` CLI. `sendwend dev` and `sendwend check-env` now read the Worker's `cloudflare.config.ts` (`--cf-config <path>`, short `-w`) instead of `wrangler.jsonc`/`wrangler.toml`: `dev` takes built-in stats from the Hyperdrive binding's `dev.connectionString`, and `check-env` evaluates the config in production mode (or `--mode`) and lists deployed secrets with `cf workers secrets list`. `--wrangler` is removed and says what replaced it; a project with only a Wrangler config is asked to run `npx cf migrate`. The README, the Cloudflare demo and the code comments use `cf dev` / `cf deploy` and `cloudflare.config.ts`.

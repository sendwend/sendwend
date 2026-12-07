# @sendwend/core

## 0.1.0

### Minor Changes

- f8630ba: ### Breaking changes (`sendwend`)

  - Group push provider settings under `push: { apns, fcm, web }` (removing top-level `apns`, `fcm`, and `webPush` config keys) and accept a typed `EventRef` for `push.web.openedEvent`.
  - Merge queue ingestion into `JourneyClient` (`queue` option + `journeys.queue(...)`) and remove the separate `JourneyQueue` class; add zero-dependency `cloudflareQueue` and `sqsQueue` adapters.
  - Unify host options across `journeyWorker`, `journeyLambda`, and `journeyNode` (`env` / `envSchema`), enforce strict startup env validation via `validateConfigEnv`, and restrict unauthenticated `runsOpen` access to `development` / `test` environments only.

  ### Features
  - Introduce `@sendwend/core` (`0.1.0`) — a zero-dependency package with only `zod` as a peer dependency for contracts, template factories, and `JourneyClient` (HTTP, Cloudflare Queues, AWS SQS), eliminating pnpm monorepo duplicate-instance issues.
  - Add `defineContract({ serverEvents })`, optional empty/default payloads, `ValidatedEvent` brand, and `JourneyClient({ timeoutMs })`.
  - Add `sendwend/testing` (`createSimulator`) in-memory journey simulator with virtual clock, opt-out/device timelines, and cohort queries.
  - Add `escapeDiscord`, `escapeSlack`, default Discord `allowed_mentions: { parse: [] }`, `postgresJsPool`, and Cloudflare `journeys.handler` / transport re-exports.
  - Studio CLI: add `sendwend check-env`, `sendwend vapid-keys`, and built-in Postgres stats flags (`--database-url`, `--wrangler`, `--env`, `--tz`) on `sendwend dev`.

  ### Bug fixes
  - Security & auth (B1): reject empty `API_TOKEN=""`, disable redirects (`redirect: 'manual'`) in `WebPushSender`, URL-encode APNs device tokens, and resolve `workflow.stats.ts` relative to `--config` directory while blocking `/@fs/` exposure in Studio.
  - Concurrency & GDPR erasure (B2): re-validate message owner after locking in reporting, lock users in `removeSegmentMember`, enforce erasure tombstones in `updateSuppressions`, reject simultaneous `userId`+`visitorId` in `/users/forget`, clean `visitor` rows on erasure, and clean `droppedIds` across run/execution/reporting tables in `linkVisitor`.
  - Engine & SQL (B3): fix `claimEntry` out-of-order rejection without cooldown, include `device` table in candidate queries, eliminate $O(N^2)$ scans, add additive `entry`/`erasure`/`execution` indexes, respect `exitOnMatch: false` in `awaitTail`, exclude trigger event from `waitUntil`, and clean orphaned `segment_start` rows.
  - Platform adapters & transports (B4): wrap Cloudflare email binding sends in `awaitAnswer`, map non-retryable errors in `CfEngineStep.subscribe`/`unsubscribe`, prevent unhandled rejections in AWS callback creation and Node `TurnStep` timeouts, clean up subscriptions/callbacks during AWS `reconcile`, compare AWS run inputs canonically, prevent `RunStore.signal` from waking `sleeping` runs, close `apnsPool` on Node `stop()`, deduplicate multi-round sweep `dates`, harden `http2Fetch` (forbidden headers, `AbortSignal`, stream reset/abort/close), settle off-curve WebPush `p256dh` keys as `InvalidSubscription`, and handle blank AWS credentials / empty `AWS_SESSION_TOKEN` in SES.

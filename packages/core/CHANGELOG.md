# @sendwend/core

## 0.8.0

### Minor Changes

- 402d499: Broadcasts: `broadcast({ id, audience })`, listed under the config's new `broadcasts`, is a send to an audience that a person launches after the deploy. It takes the same steps as a workflow, and `compileBundle` takes `broadcasts` too. `journeys.broadcasts.preview(id)` counts the audience, `launch(id, { confirm, at? })` starts it now or later (refused with `audience_changed` when the audience moved more than a tenth from `confirm`, and with `broadcast_changed` when the broadcast or a segment its audience reads was deployed again since), `get(id)` lists its launches, and `cancel(id)` stops the one under way. From its time a launch runs as a date trigger does, one launch at a time, each person once per launch. The host serves `/broadcasts/:id`, `/preview`, `/launch` and `/cancel`. Launches are kept in the date trigger's run table, so this needs no migration. The Studio lists broadcasts on a page of their own, with each one's audience, launches, content and metrics.

  The Studio has a Broadcasts page in its sidebar: each broadcast's audience, its launches (from the new `broadcastRuns` stats method, which the Postgres stats source serves), its content, its metrics, and the commands that preview and launch it. The Workflows page no longer lists broadcasts.

  A broadcast's Studio page counts its audience as the host's preview does (the new `broadcastAudience` stats method, served by the Postgres stats source through the engine's own count, exported as `countBroadcastAudience` from `sendwend/store`), and fills that count into the launch command.

  The audience count also comes per time zone (`broadcastAudienceByTimeZone` in `sendwend/store`, from each user's `time_zone` property), which the Studio page lists.

  A launch refuses an `at` more than five minutes in the past (`invalid_request`) instead of sending at once, and a time an earlier launch that sent already had (`launch_time_taken`); a launch canceled before it started anyone (by the entry ledger) can be launched again at its time. A page that ends after its run was canceled still counts whom it started. A deploy that changes a broadcast's audience (its filter, or a segment the filter reads) while a launch is scheduled or sending ends that launch (shown as canceled), so no page goes to an audience nobody confirmed, and it is confirmed again with the new count; a deploy that changes only its content keeps it. Stopping or removing a broadcast ends its launch too. A launch a deploy ended reports `canceledBy: 'deploy'`. The Postgres store counts the audience in one statement (`countDateCandidates`).

## 0.7.0

### Minor Changes

- 01f16e8: `messages.sendEmail` takes an email without a `userId`, for a message sent before the account exists, such as a sign-up code. The copy belongs to an anonymous subject of the address's own, keyed by a SHA-256 digest of the address (identity kind `email`), and is never merged into the user who later signs up with it. `POST /messages/email` and `POST /messages/push` now refuse a field they do not read.

## 0.6.0

### Minor Changes

- 617fcf3: Send transactional messages by API. `POST /messages/email` and `POST /messages/push` send a template declared `transactional: true` to one user now (an email to the address the request gives), outside any journey, through the same at-most-once delivery as journey copies. A repeated request with the same `Idempotency-Key` header sends nothing and answers with the first request's copies, and every refusal carries a `code`.

  A message sent this way is delivered at least once unless its template says `redelivery: 'skip'`: a send the provider failed or never answered is tried twice more inside the request.

  `JourneyClient` gains `messages.sendEmail` and `messages.sendPush`. They never throw: they resolve to `{ data }` or `{ error }`, and a request that failed on the way (an unreachable host, a timeout, a 5xx) is retried twice under the same `Idempotency-Key`, one made by the client when the call passes none. With the new `templates` option (or `templateTypes<typeof templates>()`), they accept only a transactional template's id and that template's props. `messages.opened` replaces `messageOpened`, which is deprecated. `JourneyClientError` now carries the host's `code`.

  Template ids are now literal types (`emailTemplate({ id: 'sign_in_code', ... }).id` is `'sign_in_code'`). The Studio shows a transactional copy's workflow as `$transactional`, without a link.

## 0.5.0

### Minor Changes

- 0b252cc: What each email and push copy said is now kept for a while, so you can see the message a person actually got. A new `message_content` table holds, under the copy's id, where it went (the address, the device token, a web subscription's endpoint) and its content: an email's sender, subject and HTML as rendered, before tracking; a push's title, body, image and link. The built-in senders report it through `MessageTracking.commit(content)` just before the transport takes the copy, and the Postgres reporting writes it (`JourneyReporting.recordContent`). The subject (or a push's title) and a push's body are also kept in plain `title` and `body` columns for listing and search. Keeping content never stops a send: a failed write is logged and the copy still goes. Erasing a user erases it.

  Content is kept 30 days by default: `defineConfig({ messages: { contentRetentionDays } })`, `0` to keep none. The scheduled sweep forgets older content a batch at a time by the copy's UUID v7 id (`store.pruneMessageContent`); the copies and their numbers stay.

  Email and push templates take `sensitive: true` (false by default) for copies that must not be kept, such as sign-in codes and reset links: they are recorded as before, with no content.

  **Migration required:** one new table, `message_content`. Regenerate the drizzle file (`sendwend generate`) and run the migration before the new version serves; `POST /bundle/deploy` answers 503 without it.

  The Studio has a Message log in the sidebar: every copy sent to a person, newest first, grouped by day, with where each got to (clicked, human opened, machine opened, delivered, sent, undelivered, skipped). Search matches every word against the person, the address, the subject or push text, the template, the workflow and the ids, and it and the channel and status filters stay in the address. A copy opens on its own page with its delivery record and what it said, previewed as the template page does (the email in its frame, a push on the lock screen it went to). A message on a person's timeline links to it. Two new stats functions back it, `messageLog` and `message`, both implemented by `postgresStats`.

## 0.4.0

### Minor Changes

- 0cc15d1: `JourneyClient` groups its writes by what they decide: `devices` (`register`, `unbind`, `remove`) says where a push goes, and `subscriptions` (`get`, `unsubscribe`, `subscribe`) says whether the user wants a channel or a topic on it. `subscriptions.unsubscribe` and `subscriptions.subscribe` take one entry or an array, each naming the user and the channel (`{ userId, channel, topic? }`) or the copy a preference page was opened from (`{ messageId, all? }`); a channel is never a default. `unsubscribe` only ever opts out, and takes `at` so an import from another system keeps the date it recorded (the earlier of two times wins, and a rerun changes nothing): it is the way to import an unsubscribe list. `subscribe` without a topic clears every opt-out on the channel, so every topic arrives again. An array is checked whole before anything is written, sent 1000 entries a request, and answers `{ applied, skipped }` with erased users and unknown messages skipped by position. The host serves them as `POST /subscriptions/unsubscribe` and `POST /subscriptions/subscribe`. `registerDevice`, `unbindDevice`, `removeDevice`, `getSubscriptions`, `setSubscriptions`, `getSubscriptionsByMessage` and `setSubscriptionsByMessage` keep working and are deprecated, to be removed in 15.0.

## 0.3.0

### Minor Changes

- 99aab35: `JourneyClient.queue()` takes an array of batches as well as one. Every batch is validated before any is sent, then they go out with Cloudflare Queues `sendBatch` (100 messages / 256 KB per call) or SQS `SendMessageBatch` (10 entries / 256 KiB per call), split automatically; custom transports are called once per batch. A send that fails part way throws `JourneyQueueError` with the batches that were not queued.

## 0.2.0

### Minor Changes

- e736d7b: `emailTemplate`'s `subject` may now be a function of the parsed props, `(props) => string`, so a subject can follow a `locale` prop (mapped from the profile) the way the body does. It is checked against `preview` when declared and by the registry validator before a send; an empty subject string is now refused. `renderEmailSubject` and the `EmailSubject` type are exported.

## 0.1.2

### Patch Changes

- e0cf925: Add a README for the npm page.

## 0.1.1

### Patch Changes

- f60cd04: ### Features

  - Store `provider_message_id` on `workflow.message` (nullable additive column) and propagate provider message IDs from `EmailSender` (`EmailTransport.send`), `ApnsPushSender` (`apns-id`), and `FcmPushSender` (`name`) through `SendResult` and `PostgresReporting.settleMessage`.
  - Report `reentry` field changes and `subscriptions.topics` diffs in `plan()`.

  ### Bug fixes
  - **Studio & reporting (B5a)**: forward `email.preferencesUrl` in `loadSnapshot`; return `{ messageId }` from `reportingObserver` for email copies even when `WORKFLOW_ORIGIN` is unset; fail `sendwend plan` with non-zero exit code when database migrations are missing; fix `postgresStats` concurrent anchor clobbering, half-open `[from, to)` boundaries, eastern DST local-day calculation, and 14-day trend query bounds with carry-forward segment baseline.
  - **DSL, contract & in-flight checks (B5b)**: allow optional/nullable refs on range and substring condition operators while rejecting `undefined` and non-scalar right-hand sides; forbid declaring reserved `profile.userId` in `defineContract` and align `parseProfilePatch` unknown-key handling with Zod (`strictObject` refuse / `object` strip / `looseObject` scalar-validate); guard `null` literals in `checkMessage`, `checkEmit`, and `triggerRefUses`, and enforce strict field names + `u.<path>` validation on emitted ref values; expand `segment` references recursively in `checkInFlight` awaited-event checks.
  - **Tracking, email, HTTP, batch & Postgres (B5c)**: normalize trailing slashes and validate path segment count and integer positions in `handleTracking`; use callback replacement for `</body>`, escape single quotes in attributes, and reject unsafe characters in `unsubscribeHeaders`; catch `URIError` (400) and decode `/preview/:id` in HTTP routes and Studio `sourcePosition`; reject `NaN`/`Infinity` in `isScalarOrNull`; remove misleading `prepare: true` defaults on `sql.unsafe` wrappers and validate Postgres schema identifiers.
  - **Tooling & docs (B5d)**: normalize statement-ending semicolons in `sendwend generate --check`; omit `undefined`-valued keys in `canonicalJSON`; update outdated Studio README and JSDoc comments.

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

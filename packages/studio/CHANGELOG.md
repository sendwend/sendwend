# @sendwend/studio

## 3.13.0

### Minor Changes

- 402d499: Broadcasts: `broadcast({ id, audience })`, listed under the config's new `broadcasts`, is a send to an audience that a person launches after the deploy. It takes the same steps as a workflow, and `compileBundle` takes `broadcasts` too. `journeys.broadcasts.preview(id)` counts the audience, `launch(id, { confirm, at? })` starts it now or later (refused with `audience_changed` when the audience moved more than a tenth from `confirm`, and with `broadcast_changed` when the broadcast or a segment its audience reads was deployed again since), `get(id)` lists its launches, and `cancel(id)` stops the one under way. From its time a launch runs as a date trigger does, one launch at a time, each person once per launch. The host serves `/broadcasts/:id`, `/preview`, `/launch` and `/cancel`. Launches are kept in the date trigger's run table, so this needs no migration. The Studio lists broadcasts on a page of their own, with each one's audience, launches, content and metrics.

  The Studio has a Broadcasts page in its sidebar: each broadcast's audience, its launches (from the new `broadcastRuns` stats method, which the Postgres stats source serves), its content, its metrics, and the commands that preview and launch it. The Workflows page no longer lists broadcasts.

  A broadcast's Studio page counts its audience as the host's preview does (the new `broadcastAudience` stats method, served by the Postgres stats source through the engine's own count, exported as `countBroadcastAudience` from `sendwend/store`), and fills that count into the launch command.

  The audience count also comes per time zone (`broadcastAudienceByTimeZone` in `sendwend/store`, from each user's `time_zone` property), which the Studio page lists.

  A launch refuses an `at` more than five minutes in the past (`invalid_request`) instead of sending at once, and a time an earlier launch that sent already had (`launch_time_taken`); a launch canceled before it started anyone (by the entry ledger) can be launched again at its time. A page that ends after its run was canceled still counts whom it started. A deploy that changes a broadcast's audience (its filter, or a segment the filter reads) while a launch is scheduled or sending ends that launch (shown as canceled), so no page goes to an audience nobody confirmed, and it is confirmed again with the new count; a deploy that changes only its content keeps it. Stopping or removing a broadcast ends its launch too. A launch a deploy ended reports `canceledBy: 'deploy'`. The Postgres store counts the audience in one statement (`countDateCandidates`).

### Patch Changes

- Updated dependencies [402d499]
  - sendwend@16.9.0
  - @sendwend/core@0.8.0

## 3.12.0

### Minor Changes

- 9938c55: Home gains a Deliverability section: bounce, spam complaint and unsubscribe rates, the suppression list, and an alert when a rate passes a provider's limit. A status button at the page's top right gives the sender standing and opens the SPF/DKIM/DMARC checks of every sending domain; a record or key that is not set up is a strip across the top of Home until it is fixed. Bounces and complaints are read from the email provider's suppression list (Resend, Cloudflare Email Service, SES); `StatsSource` gains an optional `deliverability` method, which `postgresStats` implements.
- 85cbe8c: Studio: test a workflow from its canvas. Enter an email or user id (or none, for a made-up person), and the journey runs in memory on a fast clock: the canvas lights the path taken, the panel lists every step, why each branch went the way it did, and every message, which can be sent to yourself with the template test send. Any branch, filter, wait or cohort can be forced the other way. `sendwend/testing`'s simulator gains `trace`, `overrides` and `mockActions` for it.

  `@sendwend/studio` now depends on `@electric-sql/pglite` (it was a dev dependency): the test run's simulator answers conditions with it.

### Patch Changes

- Updated dependencies [85cbe8c]
  - sendwend@16.8.0

## 3.11.3

### Patch Changes

- Updated dependencies [0503509]
  - sendwend@16.7.0

## 3.11.2

### Patch Changes

- 18437ba: Workflow canvas: a long branch condition no longer runs into the `else` label beside it. Arm columns now make room for their own label, and when an empty arm's label hangs on the centre line, the arms beside it move out until the labels clear.

## 3.11.1

### Patch Changes

- Updated dependencies [01f16e8]
  - sendwend@16.6.0

## 3.11.0

### Minor Changes

- dee2874: Studio: with the Email type picked, the Templates page offers an email kind filter (all, transactional, subscription, or one topic when there are several), and each email row in the list carries a badge saying it is transactional or naming its topic.

### Patch Changes

- 617fcf3: Send transactional messages by API. `POST /messages/email` and `POST /messages/push` send a template declared `transactional: true` to one user now (an email to the address the request gives), outside any journey, through the same at-most-once delivery as journey copies. A repeated request with the same `Idempotency-Key` header sends nothing and answers with the first request's copies, and every refusal carries a `code`.

  A message sent this way is delivered at least once unless its template says `redelivery: 'skip'`: a send the provider failed or never answered is tried twice more inside the request.

  `JourneyClient` gains `messages.sendEmail` and `messages.sendPush`. They never throw: they resolve to `{ data }` or `{ error }`, and a request that failed on the way (an unreachable host, a timeout, a 5xx) is retried twice under the same `Idempotency-Key`, one made by the client when the call passes none. With the new `templates` option (or `templateTypes<typeof templates>()`), they accept only a transactional template's id and that template's props. `messages.opened` replaces `messageOpened`, which is deprecated. `JourneyClientError` now carries the host's `code`.

  Template ids are now literal types (`emailTemplate({ id: 'sign_in_code', ... }).id` is `'sign_in_code'`). The Studio shows a transactional copy's workflow as `$transactional`, without a link.

- Updated dependencies [617fcf3]
  - sendwend@16.5.0

## 3.10.2

### Patch Changes

- 7fb285f: Studio: the Message Metrics table on a workflow's metrics tab is inset by the same 20px as its "Message Metrics" title, on the left and the right, so the Action name column lines up under the title as it does in the Links card.

## 3.10.1

### Patch Changes

- 92b4b5f: Studio: in the Message log, a long recipient name or id is cut off with an ellipsis instead of running into the Status column, and a row without a kept subject shows its template id in the same type and icon size as other rows.

## 3.10.0

### Minor Changes

- d1399c2: Studio: **Send test** on Slack and Discord templates too. The message goes to the template's own webhook, named by the variable it reads, or to one you paste for that send, which is not stored. A message the service refuses is shown as an error with its reason.

## 3.9.0

### Minor Changes

- 9c425e8: Studio: every workflow card shows where the workflow stands, Draft, Running, Stopping (stopped, with journeys still in it), Stopped or Archived, in English and Chinese, and a status select beside the Workflows search narrows the list to one of them. Archived workflows are left out unless the select picks them.

### Patch Changes

- Updated dependencies [9c425e8]
  - sendwend@16.4.0

## 3.8.0

### Minor Changes

- 6771a56: Studio: **Send test** on push templates too. A push goes to the browser you are in, as a real Web Push with nothing to set up, or to an iOS or Android device, found by its owner's email or user id (or given by its token), through the project's APNs and FCM credentials; the popover names what is missing. A stats source of your own can add `devices` for the lookup; `postgresStats` has it. A copy the provider refuses is shown as an error with its reason. `sendwend/node` now also exports `channelsFromConfig`, `createProviderCache` and `http2Fetch`.

### Patch Changes

- Updated dependencies [6771a56]
  - sendwend@16.3.0

## 3.7.0

### Minor Changes

- 0b252cc: What each email and push copy said is now kept for a while, so you can see the message a person actually got. A new `message_content` table holds, under the copy's id, where it went (the address, the device token, a web subscription's endpoint) and its content: an email's sender, subject and HTML as rendered, before tracking; a push's title, body, image and link. The built-in senders report it through `MessageTracking.commit(content)` just before the transport takes the copy, and the Postgres reporting writes it (`JourneyReporting.recordContent`). The subject (or a push's title) and a push's body are also kept in plain `title` and `body` columns for listing and search. Keeping content never stops a send: a failed write is logged and the copy still goes. Erasing a user erases it.

  Content is kept 30 days by default: `defineConfig({ messages: { contentRetentionDays } })`, `0` to keep none. The scheduled sweep forgets older content a batch at a time by the copy's UUID v7 id (`store.pruneMessageContent`); the copies and their numbers stay.

  Email and push templates take `sensitive: true` (false by default) for copies that must not be kept, such as sign-in codes and reset links: they are recorded as before, with no content.

  **Migration required:** one new table, `message_content`. Regenerate the drizzle file (`sendwend generate`) and run the migration before the new version serves; `POST /bundle/deploy` answers 503 without it.

  The Studio has a Message log in the sidebar: every copy sent to a person, newest first, grouped by day, with where each got to (clicked, human opened, machine opened, delivered, sent, undelivered, skipped). Search matches every word against the person, the address, the subject or push text, the template, the workflow and the ids, and it and the channel and status filters stay in the address. A copy opens on its own page with its delivery record and what it said, previewed as the template page does (the email in its frame, a push on the lock screen it went to). A message on a person's timeline links to it. Two new stats functions back it, `messageLog` and `message`, both implemented by `postgresStats`.

- ff8882e: Studio: a segment's condition reads as words instead of code, in English and Chinese. Its page says how the conditions are matched ("Matches all of 2 conditions"), then gives each a line, with groups that fold and links to the segments it names; the description comes first. The segment list is a table like the People page's: name over condition, the workflows that use it, members, and the 14-day trend. The 14-day trends there and on the workflow cards are a line over a tinted area instead of bars, scaled to their own range, so a small change shows.

### Patch Changes

- Updated dependencies [0b252cc]
- Updated dependencies [0b252cc]
  - sendwend@16.2.0

## 3.6.1

### Patch Changes

- d261358: Studio, test sends: a template whose layout calls `useEmailContext()` renders in a workspace that links `sendwend`, where it failed before. A send goes only through the provider the popover named: if `.env` changed since, it is refused, so an email never reaches react.email's relay unannounced. Closing the popover while sending no longer hides a failure or lets a second copy go out. The test copy has the preferences link the preview shows, and push, Discord and Slack template pages no longer have an empty row on a phone.

## 3.6.0

### Minor Changes

- d5f21b7: Studio: an email template's page has **Send test** at the top right, as react-email's preview does. It renders the template on the dev server with the props on the page, exactly as the Worker would, and sends that copy to the address you give through Resend, Cloudflare Email or Amazon SES, whichever the project's `.env` / `.dev.vars` configures (`SENDWEND_TEST_TRANSPORT` picks one of several). With none configured it goes through react.email's free relay, as react-email's preview does, and says what that costs; `SENDWEND_TEST_RELAY=off` turns the relay off. Credentials stay on the dev server. `sendwend/transports` now also exports `unsubscribeHeaders`.

### Patch Changes

- d5f21b7: Studio: a sticky page header draws a hairline under itself once the page has scrolled beneath it, and none at the top.
- Updated dependencies [d5f21b7]
  - sendwend@16.1.1

## 3.5.0

### Minor Changes

- c09f9b2: Steps that reach a person and send them nothing are now recorded: a push to someone with no device (`no_device`) and a message to someone who opted out of its topic or channel (`opted_out`). The engine reports them through a new `messageSkipped` observer hook, and the Postgres reporting writes one `message` row per skip, never claimed or sent, with that `undelivered_reason` (channel `push` for a push with no device).

  In the Studio, a workflow's Message Metrics table gains a Skipped column: how many people each step skipped, as a share of everyone it reached, with the reasons on hover. Skips are never counted as messages sent, delivered or undelivered. A person's timeline shows them as skipped, and a person whose pushes all found no device reads as Unreachable.

### Patch Changes

- c09f9b2: Trends sections (a segment's Overview, Performance) keep their chart cards in place while a range loads, so the page no longer jumps when the numbers arrive.
- Updated dependencies [c09f9b2]
  - sendwend@16.1.0

## 3.4.3

### Patch Changes

- Updated dependencies [bdcc8e5]
  - sendwend@16.0.3

## 3.4.2

### Patch Changes

- Updated dependencies [cb0ec18]
  - sendwend@16.0.2

## 3.4.1

### Patch Changes

- Updated dependencies [1f36969]
- Updated dependencies [1f36969]
  - sendwend@16.0.1

## 3.4.0

### Minor Changes

- 58c0c81: The engine keys everything by a subject: an internal UUID per person, signed in or not. The ids the app knows them by (`userId`, `visitorId`) map to it in a new `identity` table; a new `subject` table holds each one's kind (`user` or `anonymous`). Every fact and journey table's `user_id` column is now `subject_id`, and the `visitor` table and the device's `user_id` / `visitor_id` columns are gone: a device always has an owner subject.

  - Sign-in: a visitor signing in as a new user becomes that user in place, and nothing moves. Signing in as an existing user moves the visitor's rows to the user once, as before.
  - Sign-out (`devices.unbind`) hands the device to a new anonymous subject instead of clearing its owner.
  - A user id no longer has a reserved `visitor:` prefix.
  - `POST /users/forget` with a `visitorId` that has signed in answers 409: forget the user by `userId`.
  - Actions get `{ userId, subject, idempotencyKey }`: `userId` is the app's id, read when the action runs, and undefined for a visitor who never signed in. `u.userId` in conditions and props reads the same. Journey params carry `subject`, and `userId` when known at entry (for `runtime(params)`).
  - Engine and store interfaces say `subject` where they said `userId` for the person a row is about (`JourneyContext`, `OutboundMessage`, observer events, `EventInput`, `EntryInput`, `MessageRecord`, `DateCandidate`, `OwedStart`, `UserErasedError`). The store gains `resolveSubject`, `findSubject`, `userIdOf` and `pruneAnonymous`, and loses `linkVisitor`, `linkedUser`, `touchVisitor` and `pruneVisitors`; `unbindDevice` takes the time.
  - The Studio shows and finds people by their user id, a visitor by their subject id.

  There is no migration for existing data: regenerate the drizzle file, migrate, empty the engine's tables and redeploy.

### Patch Changes

- Updated dependencies [aa4659f]
- Updated dependencies [58c0c81]
  - sendwend@16.0.0

## 3.3.3

### Patch Changes

- Updated dependencies [46e5bf1]
  - sendwend@15.0.0

## 3.3.2

### Patch Changes

- ba099eb: A segment's members list reads on as you scroll, like the People page, instead of paging with Previous and Next: the next 25 load as the end of the list nears the view, into one list that counts how many are shown of the total. If a later page fails, the members read so far stay, with the error above them and Load more to try again.

## 3.3.1

### Patch Changes

- Updated dependencies [cffc5c4]
  - sendwend@14.4.0

## 3.3.0

### Minor Changes

- c39e737: A segment's page opens faster with a database far away. `postgresStats` gains `keepWarm` (`sendwend dev --keep-warm`, or `STATS_KEEP_WARM=1`), off by default: it keeps the connections open and touched while the Studio runs, so a page after a pause does not open them again, at the cost of a serverless database that never suspends while the Studio is open. `people`, `profiles`, `segments`, `reports` and `metrics` send their queries together instead of one after another, a segment's members are counted on the membership table, and the members list fetches its next page ahead. At 300 ms to the database, opening a segment after 25 seconds idle went from 2.2 s to 0.6 s with `keepWarm`, with the same results.

### Patch Changes

- Updated dependencies [c39e737]
  - sendwend@14.3.0

## 3.2.3

### Patch Changes

- 9d00bfd: Cap the Person column of the people table at 20rem, so one long name or email no longer widens it for every row. A name or email too long for it ends with an ellipsis, with the full text on hover.

## 3.2.2

### Patch Changes

- bb6a7e3: Give every row of the people list the same height. A row with a picture stood 3px taller than one with initials, so a row grew or shrank as its picture loaded or failed and fell back to initials.

## 3.2.1

### Patch Changes

- ffd3e47: The People page reads the next 50 people as the end of the list scrolls into view, in place of the Previous and Next pager. A Load more button under the list does the same, and someone who moved between two reads shows once.
- ffd3e47: Size the property-name column of an opened timeline entry to its longest name, so long names no longer run into their values. A value too long for its row now ends with an ellipsis, with the full value on hover.

## 3.2.0

### Minor Changes

- ddc6881: Pages with nothing to show now say why. Not connected, connected but empty, a search that found nothing and a failed load each look different: how to connect the engine's Postgres or which function to add, how to bring people in, a way to clear the search, and an error that stays on the page with a retry. A page that does not exist links back to its list, a new project opens on how to write the first workflow, and a rate over nothing is a dash with its reason instead of 0%.

## 3.1.2

### Patch Changes

- 1ba1c9a: Draw a 0.5px hairline around every avatar, so a portrait on a white background keeps its edge on a white card.

## 3.1.1

### Patch Changes

- ce5c02c: Fix the People page crashing with postgres.js 3.x once anyone has an opt-out: the opt-out lists and the search texts are now read as JSON, so they come back as arrays whatever the driver version (3.x with `fetch_types: false` returned Postgres arrays as text).

## 3.1.0

### Minor Changes

- 470b9b1: The People page filters by unsubscribe status (all, unsubscribed, subscribed, unknown), and the Opted out column and the person page show each person's email status. The status comes from Sendwend's opt-outs alone: unsubscribed means Sendwend holds an opt-out of all email; subscribed means no such opt-out and an email address, so the engine would email them; unknown means no opt-out and no email address, so the status does not apply. `postgresStats` filters in SQL, and `PeopleQuery.emailStatus` and `Person.emailSubscription` let a custom stats source do the same.

## 3.0.3

### Patch Changes

- Updated dependencies [0cc15d1]
  - sendwend@14.2.0

## 3.0.2

### Patch Changes

- 1bf5f36: The hints shown without a stats source name the right file, `workflow.stats.ts`. The workflow Overview's pickers are the same select as everywhere else, and code left over from the old interface is gone.

## 3.0.1

### Patch Changes

- Updated dependencies [99aab35]
  - sendwend@14.1.0

## 3.0.0

### Major Changes

- 81da354: Move from Wrangler to Cloudflare's `cf` CLI. `sendwend dev` and `sendwend check-env` now read the Worker's `cloudflare.config.ts` (`--cf-config <path>`, short `-w`) instead of `wrangler.jsonc`/`wrangler.toml`: `dev` takes built-in stats from the Hyperdrive binding's `dev.connectionString`, and `check-env` evaluates the config in production mode (or `--mode`) and lists deployed secrets with `cf workers secrets list`. `--wrangler` is removed and says what replaced it; a project with only a Wrangler config is asked to run `npx cf migrate`. The README, the Cloudflare demo and the code comments use `cf dev` / `cf deploy` and `cloudflare.config.ts`.

### Patch Changes

- Updated dependencies [81da354]
  - sendwend@14.0.1

## 2.6.1

### Patch Changes

- Updated dependencies [ea119c3]
  - sendwend@14.0.0

## 2.6.0

### Minor Changes

- b5deb40: ### Features

  - **People**: a page of everyone the engine knows, searched by name, email or id and narrowed by segment, and a page per person with their numbers, segments, opt-outs and a timeline of events, journeys, messages, opens and clicks.
  - **Segments**: a segment's page shows its size, joins, deliveries and open rate over time, who can be reached, and its members.
  - **Home**: event volume, delivery latency and failures over 7, 30 or 90 days.
  - **Templates**: a list or a grid of live previews, for every channel. Preview props sit beside the envelope, and the preview holds still while they are edited. A template whose `locale` prop is an enum offers its languages in a menu.
  - **Dark emails**: the dark preview shows an email's own `prefers-color-scheme: dark` styles; one that has none is still inverted.
  - Search on the Workflows, Segments and Templates pages asks the stats source (`search`), and language and theme move to the sidebar: the Settings page is gone.
  - `StatsSource` gains the optional `performance`, `segment`, `people`, `person`, `timeline` and `search`; `postgresStats` answers all of them. A source without them works as before.
  - A redesigned interface, with its design system at `/design-system`.

  ### Bug fixes
  - An email preview opens at its full height without waiting for its images, and the phone width no longer cuts its end off.
  - Slack and Discord posts no longer count in open rates or as messages to the person whose journey posted them.
  - A person's language is read from their profile's `locale`, the same field templates take it from, rather than from `language`.
  - iOS notifications wrap where a real one does; the Slack preview uses Slack's typeface and colors.

## 2.5.0

### Minor Changes

- e736d7b: `emailTemplate`'s `subject` may now be a function of the parsed props, `(props) => string`, so a subject can follow a `locale` prop (mapped from the profile) the way the body does. It is checked against `preview` when declared and by the registry validator before a send; an empty subject string is now refused. `renderEmailSubject` and the `EmailSubject` type are exported.

### Patch Changes

- Updated dependencies [e736d7b]
  - sendwend@13.2.0

## 2.4.2

### Patch Changes

- Updated dependencies [e0cf925]
  - sendwend@13.1.1

## 2.4.1

### Patch Changes

- f60cd04: ### Features

  - Store `provider_message_id` on `workflow.message` (nullable additive column) and propagate provider message IDs from `EmailSender` (`EmailTransport.send`), `ApnsPushSender` (`apns-id`), and `FcmPushSender` (`name`) through `SendResult` and `PostgresReporting.settleMessage`.
  - Report `reentry` field changes and `subscriptions.topics` diffs in `plan()`.

  ### Bug fixes
  - **Studio & reporting (B5a)**: forward `email.preferencesUrl` in `loadSnapshot`; return `{ messageId }` from `reportingObserver` for email copies even when `WORKFLOW_ORIGIN` is unset; fail `sendwend plan` with non-zero exit code when database migrations are missing; fix `postgresStats` concurrent anchor clobbering, half-open `[from, to)` boundaries, eastern DST local-day calculation, and 14-day trend query bounds with carry-forward segment baseline.
  - **DSL, contract & in-flight checks (B5b)**: allow optional/nullable refs on range and substring condition operators while rejecting `undefined` and non-scalar right-hand sides; forbid declaring reserved `profile.userId` in `defineContract` and align `parseProfilePatch` unknown-key handling with Zod (`strictObject` refuse / `object` strip / `looseObject` scalar-validate); guard `null` literals in `checkMessage`, `checkEmit`, and `triggerRefUses`, and enforce strict field names + `u.<path>` validation on emitted ref values; expand `segment` references recursively in `checkInFlight` awaited-event checks.
  - **Tracking, email, HTTP, batch & Postgres (B5c)**: normalize trailing slashes and validate path segment count and integer positions in `handleTracking`; use callback replacement for `</body>`, escape single quotes in attributes, and reject unsafe characters in `unsubscribeHeaders`; catch `URIError` (400) and decode `/preview/:id` in HTTP routes and Studio `sourcePosition`; reject `NaN`/`Infinity` in `isScalarOrNull`; remove misleading `prepare: true` defaults on `sql.unsafe` wrappers and validate Postgres schema identifiers.
  - **Tooling & docs (B5d)**: normalize statement-ending semicolons in `sendwend generate --check`; omit `undefined`-valued keys in `canonicalJSON`; update outdated Studio README and JSDoc comments.

- Updated dependencies [f60cd04]
  - sendwend@13.1.0

## 2.4.0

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

### Patch Changes

- Updated dependencies [f8630ba]
  - sendwend@13.0.0

## 2.3.0

### Minor Changes

- ef71206: The studio's command is now `sendwend`, and `sendwend-studio` is gone: `sendwend dev` starts the studio, `sendwend generate` writes the drizzle schema and `sendwend plan` runs the deploy check. A command is now required (`sendwend` alone prints the help, an unknown one exits 1), so replace `sendwend-studio` with `sendwend dev` in scripts. The generated schema file's header and the SDK's messages name the new command; regenerate the schema once so `generate --check` passes.

### Patch Changes

- Updated dependencies [ef71206]
  - sendwend@12.7.5

## 2.2.22

### Patch Changes

- 8f53ef6: These packages were `@shware/workflow` and `@shware/workflow-ui`, and continue their version
  numbers. To move, replace the package names in `package.json` and in every import
  (`@shware/workflow/cloudflare` is `sendwend/cloudflare`, and so on); the studio's command is now
  `sendwend-studio`. Nothing else changed in this release.
- Updated dependencies [8f53ef6]
  - sendwend@12.7.4

## 2.2.21

### Patch Changes

- Updated dependencies [f765f97]
  - sendwend@12.7.3

## 2.2.20

### Patch Changes

- Updated dependencies [9a379b1]
  - sendwend@12.7.2

## 2.2.19

### Patch Changes

- Updated dependencies [fcec9ac]
  - sendwend@12.7.1

## 2.2.18

### Patch Changes

- Updated dependencies [34eec50]
  - sendwend@12.7.0

## 2.2.17

### Patch Changes

- Updated dependencies [5f345dd]
  - sendwend@12.6.0

## 2.2.16

### Patch Changes

- Updated dependencies [e8cd01d]
  - sendwend@12.5.1

## 2.2.15

### Patch Changes

- Updated dependencies [2f5a441]
  - sendwend@12.5.0

## 2.2.14

### Patch Changes

- Updated dependencies [354ce34]
  - sendwend@12.4.1

## 2.2.13

### Patch Changes

- Updated dependencies [c456a34]
  - sendwend@12.4.0

## 2.2.12

### Patch Changes

- c10f06f: `trigger.date` runs, and takes a `filter`.

  `sendwend`

  - **`trigger.date(at, { filter })` starts a journey, once, for every known user the filter holds for when the time comes.** `trigger.date('2026-11-27 09:00:00', { filter: purchaser })` is how to send to an audience at a time: each user is asked at that moment, so long-standing members of a segment enter like recent ones (unlike `trigger.enters`, which waits for someone to become one). Without a filter every known user enters; visitors do not. The filter is checked before an instance exists, so a user it turns away has not entered. `at` is `'YYYY-MM-DD HH:mm:ss'` in UTC and is now validated: anything else, or a date the calendar lacks, throws when the workflow is built.
  - **The scheduled sweep does the starting**, 500 users a page, with its place kept in the store: a sweep spends about 25 seconds on date triggers and the next carries on, and one that is cut off loses nobody and repeats nobody (the occurrence in the entry ledger is the trigger's time). The send therefore begins at the first sweep at or after the time, and a large audience takes several sweeps. The sweep's result (`POST /segments/sweep`, `worker.sweep`) gains `dates`: what it did for each date trigger. On AWS each page is a durable step (`sweep:date:<n>`).
  - **A time runs once.** The run is identified by the workflow and the time, recorded at the first deploy that carries it: redeploying does not repeat it, a deploy landing just after the time does not cancel it, and another time is another run under the workflow's `reentry` policy. A time already past at that first deploy is not run, nor is one no sweep began within a day of its time. A start that fails is retried by the next sweep without holding up other date triggers, and a user who still cannot be started a day after the time is passed over.
  - **What changes for you: a workflow on `trigger.date` used to deploy and never start** (`deployBundle` listed it in `unrouted`). One whose time is still ahead when this version deploys will now fire, to every known user unless it has a filter. Check the date triggers you have. `unrouted` now lists webhook triggers only.
  - **Migration required:** two new tables, `date_trigger` and `date_run` — regenerate the drizzle file (`sendwend-studio generate`) and run the migration before the new version serves; `POST /bundle/deploy` answers 503 without them.
  - `JourneyStore` gains `dueDateTriggers`, `listDateCandidates` and `advanceDateRun`. `sendwend/cloudflare` exports `sweepDateTriggers`, `fanOutDatePage`, `DATE_TRIGGER_GRACE_MS` and `DATE_FANOUT_BUDGET_MS`.

  `@sendwend/studio`

  - The canvas marks a date trigger that has a filter.

- Updated dependencies [c10f06f]
  - sendwend@12.3.0

## 2.2.11

### Patch Changes

- Updated dependencies [434d477]
  - sendwend@12.2.0

## 2.2.10

### Patch Changes

- 512f960: A journey can read the event that started it, an event's payload has a size limit, and following an unsubscribe link is no longer a click.

  `sendwend`

  - **`trigger.event()` returns a handle on the triggering event.** `const checkout = trigger.event(e.begin_checkout)`, then `checkout.payload.<field>` — typed by the event — goes wherever a profile property can: a predicate (`branch`, `filter`, `waitUntil`, the goal, `exitWhen`), a message prop, a `sendEvent` payload, an action argument. Until now a journey could only test the event log (`performed(e.begin_checkout, (p) => gte(p.value, 100), { within: '1 day' })`), which answers for any occurrence in the window, not the one that entered. The value is a snapshot: the journey reads the payload it entered with for as long as it runs. Scalars only — a nested field is reached by its path (`checkout.payload.cart.items`), and an object, an array or a field the event left out reads as missing. `compileBundle` refuses a reference taken from another trigger, one in a workflow with a segment, date or webhook trigger, and one in a segment or a trigger `filter`; with a contract, `compileConfig` checks every field read is one the event declares, and `checkInFlight` reports a field a running journey reads that a deploy would drop from the contract. In IR the references are new optional forms (`trigger_payload`, as a condition and as a value): `irVersion` is unchanged and so is every existing content hash. Existing code needs no change — `trigger.event()` still returns a `TriggerRef`.
  - **An event's payload may be at most 128 KiB as JSON** (`MAX_EVENT_PAYLOAD_BYTES`). `POST /ingest` and a queued batch refuse a larger one with a 400 naming the event and its size; `ingestEvent` called directly throws `EventPayloadTooLargeError` (a 413 from `handleRequest`). A triggering event's payload travels in the instance's parameters, which the runtimes cap (Cloudflare Workflows at 1 MiB), so an oversized one used to surface as an instance that failed to start. **If you send payloads over 128 KiB, they are now refused.**
  - **Following an email's unsubscribe link is not a click of the copy.** The click is still recorded and still counts as an open, but it no longer sets `clicked_at` / `human_clicked_at`, so click rates are about the links of the content. **Migration required:** `message_link` gains a nullable `purpose` column — regenerate the drizzle file (`sendwend-studio generate`) and run the migration before the new version serves. Migrating first is safe (the previous version ignores the column); deploying first is not: tracked email sends fail and tracked links answer 500 until the column exists. `POST /bundle/deploy` answers 503 without it. No data step: links recorded before keep a null purpose, so unsubscribe clicks on emails already sent go on counting. `JourneyReporting.recordLinks` takes `{ url, purpose }` entries as well as bare URLs.

  `@sendwend/studio`

  - The canvas labels a condition on the triggering event's payload as `trigger.<field>`, and the inspector lists its value.
  - The links report leaves out clicks on unsubscribe links. It reads the new `message_link.purpose` column, so upgrade it together with `sendwend` and run the migration first.

- Updated dependencies [512f960]
  - sendwend@12.1.0

## 2.2.9

### Patch Changes

- c78b7a5: Fixes from the workflow review, fourth batch.

  `sendwend`

  - An `observer` passed to `journeyWorker` / `journeyLambda` is added to the store's own instead of replacing it. The store's observer holds the claim that delivers each copy at most once; a host that passed one of its own, to hear of sends or finished journeys, silently lost that guarantee (a replayed step sent the copy again) along with the store's reporting. **What changes for you:** with a custom observer the store now records instances, copies and engagement as it does without one, emails get their tracking links and pixel when `WORKFLOW_ORIGIN` is set, and your hooks run after the store's (tracking your `messagePrepared` returns is laid over the store's). An observer that implements `messageSettled`, `messageClaimed` or `messageReleased` — `reportingObserver(...)` spread into your own object, say — decides delivery itself and is still used alone.
  - Web Push: a subscription's endpoint is only sent to when it is an https URL on a browser's push service — `fcm.googleapis.com`, `android.googleapis.com`, `jmt17.google.com`, `*.push.services.mozilla.com` (and Mozilla's two stage and dev hosts), `*.notify.windows.com`, `*.push.apple.com`: the hosts of Pushpad's `known-push-services` list, which is drawn from some 200M real subscriptions. The endpoint is the registering client's word, and the host POSTed to whatever it named, `https://localhost` or an internal service included. `POST /devices` with `platform: 'web'` now answers 400 for any other endpoint (and for a token that is not a subscription as JSON); one already stored is settled undelivered (`UnlistedPushService`) at each send, without a request, and its device is kept. **If you deliver through another push service, name its host in the new `webPush.pushServices`** (`['push.example.com']`, or `'*.example.com'` for subdomains): until then its devices get nothing. `sendwend/webpush` exports `PUSH_SERVICE_HOSTS`, `isPushServiceEndpoint` and `subscriptionEndpoint`, and `WebPushSender` takes `pushServices`.
  - `timeWindow({ tz })` throws a `TypeError` naming the zone when it is not `'user'` or a time zone the runtime knows. A misspelled zone compiled and was read as UTC at every window.
  - README: a completed Cloudflare Workflows instance's state is kept 7 days by default, up to 30 on a paid plan (it said 30).

  `@sendwend/studio`

  - Canvas: a branch whose fall-through (no `otherwise`) had an arm on the centre line — three arms, five — drew the fall-through connector through that arm's cards. It now runs down the empty arm's own column and rejoins below the arms.
  - Canvas: the selected node is remembered per workflow again. It was stored under the node's id, so a reload never found it.
  - The dev server also refuses to serve `.npmrc`, `.envrc`, `.netrc`, `wrangler.toml` / `wrangler.json` / `wrangler.jsonc`, `*.p12`, `*.jks` and `*.keystore`.

- Updated dependencies [e13b7b4]
- Updated dependencies [c78b7a5]
  - sendwend@12.0.7

## 2.2.8

### Patch Changes

- Updated dependencies [755dcec]
  - sendwend@12.0.6

## 2.2.7

### Patch Changes

- Updated dependencies [086ea20]
  - sendwend@12.0.5

## 2.2.6

### Patch Changes

- 47ff5f5: Fixes from the workflow review, first batch.

  `sendwend`

  - A host with no `API_TOKEN` and no `authorize` now runs open only in a mode named for it: `development`, `test`, or a mode with a `runtime` entry in the config. Any other `ENVIRONMENT` (`prod`, `Production`, an undeclared `staging`) is refused with a 503 like production, instead of serving every route open. **If you run an undeclared mode open on purpose, give it a `runtime` entry or set `API_TOKEN`.**
  - `POST /t/p/<id>` and `POST /t/d/<id>` take a push copy's id only. An email's id — present in every link of the email — no longer records a human open or hands the host a `pushOpened` event for its recipient.
  - A goal on the trigger's own event (a repeat purchase) no longer converts at entry on the very event that started the instance.
  - `waitUntil` no longer counts an event that happened after its deadline when the check runs late.
  - Instance ids sanitize the workflow id: a `.` or `/` in it made Cloudflare refuse every start (`instance.invalid_id`).
  - VAPID tokens expire after 18 hours instead of exactly 24, so a host clock that runs fast is not refused by the push service.
  - AWS: `findExecution` asks by function and name only; Lambda refuses a name filter combined with a qualifier.

  `@sendwend/studio`

  - `plan` reads the pinned journeys unless the entry ledger itself is missing; any other missing table used to report "nothing is pinned" and a safe deploy.
  - The CLI loads `plan` on demand, so the studio, `generate` and `--help` work without the optional `postgres` peer.
  - A `waitUntil` card says whether its timeout exits or continues.

- Updated dependencies [47ff5f5]
  - sendwend@12.0.4

## 2.2.5

### Patch Changes

- a836d52: Upgrade the studio's runtime dependencies (TanStack Query, React Flow, i18next, react-i18next, the language detector, lucide-react and tailwind-merge) to their latest releases.
- Updated dependencies [a836d52]
  - sendwend@12.0.3

## 2.2.4

### Patch Changes

- 74cabab: Update dependencies to their latest versions (`@posthog/types` 1.425, `cookie` 2.0.2, `jose` 6.2.17, `@slack/types` 3.3, `discord-api-types` 0.38.59, the bundled `bowser` 2.15, and the dev toolchain: vitest 5.1, tsdown 0.23.7, oxlint 1.94, oxfmt 0.79, pnpm 12). `path-to-regexp` stays on 8.x in `@shware/security`: 9.0 is ESM-only and moves the greedy match in multi-parameter segments, which would change what `param()` returns.
- 74cabab: Move the studio to `@xyflow/react` 13, `i18next` 27 and `react-i18next` 18. The canvas passes its colour mode through `forceColorMode` (react-flow 13 renamed `colorMode`); react-flow 13 also fits the view with 5% padding instead of 10%.
- Updated dependencies [74cabab]
- Updated dependencies [74cabab]
  - sendwend@12.0.2

## 2.2.3

### Patch Changes

- Updated dependencies [7f7d41b]
  - sendwend@12.0.1

## 2.2.2

### Patch Changes

- Updated dependencies [9bb654e]
  - sendwend@12.0.0

## 2.2.1

### Patch Changes

- Updated dependencies [336f47b]
  - sendwend@11.0.0

## 2.2.0

### Minor Changes

- 0c02072: `sendwend-studio plan --database-url <url>` (or `DATABASE_URL`): the deploy-time check run before the deploy. It compiles the project, reads which workflow versions journeys are still running on, and holds the bundle and this code's templates against them (`checkInFlight`); it prints the pinned versions, the migrations the database still lacks and what would break, and exits non-zero on a problem. On Cloudflare a new version's code serves the moment it is published, so this belongs in CI ahead of `wrangler deploy`.

### Patch Changes

- Updated dependencies [0c02072]
  - sendwend@10.0.0

## 2.1.17

### Patch Changes

- Updated dependencies [2547a8c]
- Updated dependencies [2547a8c]
  - sendwend@9.2.1

## 2.1.16

### Patch Changes

- Updated dependencies [c8e7a77]
  - sendwend@9.2.0

## 2.1.15

### Patch Changes

- Updated dependencies [2f6b32e]
  - sendwend@9.1.0

## 2.1.14

### Patch Changes

- Updated dependencies [c4650e3]
  - sendwend@9.0.3

## 2.1.13

### Patch Changes

- 5cc4461: Narrow the studio dev server's `server.fs.allow` from the whole workspace to what the page imports: the studio package, the project directory (and the config's directory), the workspace packages the project links in through `node_modules`, and each workspace root's `node_modules` (pnpm's virtual store). A sibling app's source and files are no longer one `/@fs/` request away; the credential deny list still applies.

## 2.1.12

### Patch Changes

- Updated dependencies [72537ea]
  - sendwend@9.0.2

## 2.1.11

### Patch Changes

- Updated dependencies [e532355]
  - sendwend@9.0.1

## 2.1.10

### Patch Changes

- Updated dependencies [2d4e863]
  - sendwend@9.0.0

## 2.1.9

### Patch Changes

- Updated dependencies [6c9f317]
- Updated dependencies [6c9f317]
- Updated dependencies [6c9f317]
  - sendwend@8.0.0

## 2.1.8

### Patch Changes

- Updated dependencies [aa676c1]
  - sendwend@7.0.0

## 2.1.7

### Patch Changes

- 9168625: The Studio dev server sends no CORS headers (`server.cors: false`) and refuses to serve credential files through `/@fs/`: `.dev.vars*`, `*.p8`, `*.plist`, `google-services.json`, `*.pfx`, `*.pem` and `*.key`, on top of Vite's default deny list.
- Updated dependencies [9168625]
- Updated dependencies [9168625]
- Updated dependencies [9168625]
  - sendwend@6.1.1

## 2.1.6

### Patch Changes

- ebda232: The templates page previews an email's preferences link (`email.preferencesUrl`) with the placeholder message id a sent copy's would replace, so a layout's footer shows as it is sent.
- Updated dependencies [ebda232]
  - sendwend@6.1.0

## 2.1.5

### Patch Changes

- Updated dependencies [3368cd5]
  - sendwend@6.0.0

## 2.1.4

### Patch Changes

- ac5cb31: Update dependencies to their latest versions within the declared ranges (react 19.3.1, @tanstack/* , posthog-js, jose, stripe, discord-api-types and the rest); `tsdown` stays pinned at 0.23.1 because 0.23.2 pulls a dts plugin that refuses TypeScript 7 without `isolatedDeclarations`.
- Updated dependencies [ac5cb31]
  - sendwend@5.0.1

## 2.1.3

### Patch Changes

- Updated dependencies [25a78ac]
  - sendwend@5.0.0

## 2.1.2

### Patch Changes

- Updated dependencies [bdda7ce]
  - sendwend@4.1.1

## 2.1.1

### Patch Changes

- Updated dependencies [0832a8d]
  - sendwend@4.1.0

## 2.1.0

### Minor Changes

- da8ebed: `postgresStats` reads the data on the production clock by default (`environment: 'production'`, time scale 1): the README example pointed at a production database while the default applied the development time scale, which stretched every timestamp. The full-page template preview is sandboxed like the thumbnails (no scripts run in the studio's origin); the config and stats files cannot be fetched through Vite's `/@fs/`; the metrics view tells loading, failed and empty apart; cohort weights display as percentages; a route parameter such as `constructor` answers not-found instead of crashing the page.

### Patch Changes

- Updated dependencies [da8ebed]
- Updated dependencies [da8ebed]
  - sendwend@4.0.0

## 2.0.6

### Patch Changes

- Updated dependencies [d578d1d]
  - sendwend@3.3.0

## 2.0.5

### Patch Changes

- Updated dependencies [2a3c41b]
  - sendwend@3.2.0

## 2.0.4

### Patch Changes

- Updated dependencies [1f5a21c]
  - sendwend@3.1.0

## 2.0.3

### Patch Changes

- Updated dependencies [401288f]
  - sendwend@3.0.0

## 2.0.2

### Patch Changes

- f3114ee: Preserve optional chat markup capture fallbacks while removing redundant fallbacks for required captures.
- f3114ee: Model missing flag loaders explicitly so unknown country codes continue to render no flag.
- f3114ee: Normalize Tailwind utility ordering and documentation formatting with the repository formatter.
- f3114ee: Use the validated push notification title directly in workflow previews.
- f3114ee: Model absent statistics query rows explicitly while preserving empty-data and null-activity fallbacks.
- f3114ee: Align test mocks and fixtures with their real SDK contracts, exercise TanStack middleware through its actual builder, and remove unused test imports. No runtime behavior or API dependencies change.
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
- Updated dependencies [f3114ee]
  - sendwend@2.0.1

## 2.0.1

### Patch Changes

- 91b6d3b: Show copy success only after a successful clipboard operation and always remove the fallback textarea and restore focus.
- 91b6d3b: Hide stale country flags immediately when the selected country changes and ignore outdated asynchronous flag loaders.
- 91b6d3b: Expose Floating UI ref setters as typed callbacks without changing their identities or interaction behavior.
- 91b6d3b: Preserve Slack preview text and action component identity when preview settings change.
- 91b6d3b: Subscribe to system color scheme changes through an external store while preserving explicit saved theme preferences.

## 2.0.0

### Major Changes

- d576dc1: The studio follows `sendwend`'s per-template email metadata: a template's detail shows its own sender, reply-to and resolved unsubscribe link, previews render inside the same `EmailProvider` the Worker's renderer uses (so a layout's `useEmailContext()` works), and Settings shows the config's `email` (default unsubscribe link, quick-click window) instead of a global envelope. `ResolvedStudioConfig.emailDefaults` is replaced by `email`, and `useEmailPreview` takes the config's `email`.

### Patch Changes

- Updated dependencies [d576dc1]
  - sendwend@2.0.0

## 1.0.1

### Patch Changes

- 51f8898: The workflow detail's "Workflow" tab links to `/workflows/<id>/workflow` again (it linked to `/workflows/undefined/workflow`), and shows as the active tab on the canvas.

## 1.0.0

### Major Changes

- bf1779c: The studio reads projects on `sendwend`'s template ids: its template views, previews and message links find a template by its `id` rather than by the property the registry holds it under, and the preview helpers no longer take a key.

### Patch Changes

- Updated dependencies [bf1779c]
  - sendwend@1.0.0

## 0.1.3

### Patch Changes

- a9ed686: Upgrade dependencies to their latest versions.
- a9ed686: Ship `@fontsource-variable/inter` as a dependency: the studio's stylesheet imports it and Vite compiles that stylesheet in the host project, so it was unresolved under strict installs. Drop two unused devtools dev dependencies.
- Updated dependencies [a9ed686]
- Updated dependencies [a9ed686]
- Updated dependencies [a9ed686]
  - sendwend@0.4.0

## 0.1.2

### Patch Changes

- Updated dependencies [198edf5]
  - sendwend@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [cea4727]
  - sendwend@0.2.0

## 0.1.0

### Minor Changes

- f9db1db: Discord and Slack templates in the studio: listed with the other templates and previewed as their client draws them — Discord's webhook message with its embeds (fields, images, footer), Slack's Block Kit blocks (header, section with fields and accessory, divider, context, actions, image) — in light and dark, with the props editor and refused content shown as for push.
- f9db1db: Follows IR v2: `WorkflowReport.id` and `SegmentReport.id` replace `name`, the workflow and segment pages live at `/workflows/$id` and `/segments/$id`, and the Postgres stats read the `segment` table's `id` column.
- f9db1db: Breaking: `MetricPoint` requires `entered` — the users who entered the workflow in the bucket — and `converted` is now that cohort's conversions, so the Converted card is a share of users (`converted / entered`) instead of a share of delivered messages. The Overview cards headline the whole range (the sent total, and each rate over the whole range) and compare it with the range of the same length just before, instead of the last bucket against the one before it — which made the headline the day still in progress, small and jumpy, and 0 whenever sending paused.
- f9db1db: The studio keeps one design and drops every compatibility path: it reads only `export default defineConfig({...})` from `sendwend` in workflow.config.ts (or `--config`) and compiles it with `compileConfig` — the studio's own `defineConfig`, `WorkflowUIConfig`, `EmailSettings`, the convention-based discovery (`src/workflows/`, `src/emails/index.ts`, `src/pushes/index.ts`, `src/slack/index.ts`, `src/discord/index.ts`), the action-manifest shim and the config-borne `stats` are gone, and a missing config, a default export that is not `defineConfig({...})`, a registry entry that is not an `emailTemplate` / `pushTemplate` (named by key) or a registry not exported from a module of its own is a clear error in place of the views. Registries hold only template definitions: the legacy email/push modules (`LegacyEmailModule`, `LegacyPushModule`, `EmailModule`, `PushModule`), their envelope fields (to, cc, bcc, preheader, headers), verbatim `{prop}` push rendering, `name`-based labels and the unavailable-template handling are removed, and so are the Slack/Discord registries and previews (`ChatModule`, the chat preview) — messages on those channels still appear on the canvas, without a preview, and the template list shows email and push only. The address book becomes a read-only view of `emails.from` / `replyTo` (`ResolvedStudioConfig.addresses`, `slack`, `discord` and `unavailable` are removed). Stats stay in the optional `workflow.stats.ts` (`defineStats`).
- f9db1db: `@sendwend/studio/postgres`: `postgresStats({ config, connectionString })`, a complete stats source over the reporting a journeyWorker on Postgres keeps (workflow overview, node counts, message metrics split into human and machine opens and clicks, links, segments and their members), read on the journey's clock in a fast-forwarded environment. `sendwend-studio generate --out <file> [--check]` writes the engine's tables as one drizzle file on the config's database schema, and `--check` fails when the file is out of date.
- f9db1db: The studio reads the project: workflow.config.ts default-exports `defineConfig({...})` from `sendwend`, and its `workflows`, `segments`, `actions`, `templates` registries, `title` and `emails` envelope are what the studio shows — nothing is scanned — compiled with `compileConfig`, so the lists match what the Worker deploys; a `ConfigCompileError` (or a config that fails to load) is shown in place of the views with the workflow and node it names. The config is evaluated on the dev server (Vite SSR, with source maps on, so captured node positions are lines on disk); the browser receives the compiled IR as JSON and imports only the two template registries from the modules that export them, never the config, its contract, runtime settings or host dependencies. Adding or removing a workflow or template in the registration list updates over HMR. The stats source is an optional `workflow.stats.ts` (`defineStats`, or `--stats <path>`). `ResolvedStudioConfig.workflows` holds compiled `WorkflowIR` keyed by workflow name, `segments` holds `SegmentIR`, and it gains `error` and `emailDefaults`; the `@jridgewell/trace-mapping` dependency is gone.
- f9db1db: A `push_web` metric channel (browser notifications). `postgresStats` counts an iOS or web push as delivered when the device reported it (an iOS notification service extension, a browser's service worker), not when APNs or the push service accepted it; email and Android keep the transport's acceptance.
- f9db1db: Workflow Studio is now read-only: it shows the workflow graph, node details, email and push previews, the email envelope and stats, and never changes the project. The source write-back is gone — the `/__studio/envelope` and `/__studio/addresses` routes and POST `/__studio/node` answer 404 / 405 (`GET /__studio/node` remains, only to map a node to its line on disk), along with the inspector and envelope editors, the edit dialogs and row menus (`WorkflowList` / `EmailList` lose `onEdit`, `TemplatesPage` loses `addresses`, `onSaveEnvelope` and `onManageAddresses`), the address-book editor, the test-send dialog and the no-op Publish button. There is no test send either, since a test send has effects outside the project. Edit workflows, templates and the config in your editor; Vite picks the change up and the studio refreshes.
- f9db1db: The studio reads schema-driven templates: registry entries made with `emailTemplate({...})` / `pushTemplate({...})` are listed by their `title` and `description`, and previewed from props validated with the SDK's own `parseTemplateProps` / `renderPushContent` — the parsed value is what the component or `content` receives, a push's notification comes from `content()` with no `{prop}` filling, and every email shows the project's `emails.from` / `replyTo`. A preview-props editor on the template page tries other props in memory only; the first load, every edit and every HMR change of a component, `content` or schema validate again, and a refusal shows the failing field paths instead of the last good render. Thumbnails in the workflow inspector use the same validated content. Template references are now kept per channel and key, so an email and a push sharing a key no longer merge usages, and template links carry `?channel=`. `TemplatesPage` takes `EmailTemplate` / `PushTemplate` registries and gains `selectedChannel`, `emailDefaults`, `previewProps`, `onPreviewPropsChange` and a structured `preview.failure`.
- f9db1db: Breaking: `workflow.stats.ts` runs on the studio's dev server (Node) instead of in the browser, so it can query the project's database or API with credentials from the environment. The page calls each defined `StatsSource` method over `POST /__studio/stats/<method>` (same-origin only, JSON in and out); a throwing method answers 500 with its message.

### Patch Changes

- f9db1db: Postgres stats count conversions by `converted_at` (falling back to status `goal` for older rows) and skip instances that never reached a node in the node counts; metric rows are keyed by template too, and a stats HMR update invalidates the cached queries.
- f9db1db: The studio's Vite server disables env files with `envDir: false` instead of the deprecated `envFile` option, so it no longer prints a deprecation warning on start.
- f9db1db: The Studio pre-bundles `@react-email/render` and `react-dom/server` and scans the project config for dependencies at startup, so the first email preview no longer fails with "Failed to fetch dynamically imported module" (Vite's outdated-optimize-dep 504) while Vite re-optimizes.
- f9db1db: Canvas labels for `reachable(...)` conditions and compound branch conditions, a Wait Until node titled with what it waits for, and a "latest device" note on pushes sent with `devices: 'latest'`.
- f9db1db: The Templates page lists every registered template, referenced by a workflow or not yet — the IR only adds where each is used — so a template can be previewed before a flow uses it; templates a workflow references without registering still show as missing. An unknown key in the URL says so instead of falling back to the first template, and the preview-props editor starts from the props the preview renders with. A registry can also be exported as one `{ email, push }` object (`export const registry = {...}` beside `t = templates(registry)`): the studio imports each channel as a property of that export, so a small project needs no per-channel index modules. The missing-registry hints name the `email` / `push` registries.
- f9db1db: Two Studio fixes: the preview-props editor no longer remounts (losing focus and caret) when the typed text first becomes valid JSON — its text is owned by the editor once edited and it is keyed by template only — and the project refreshes on changes to every file the last load actually evaluated (the config and its transitive imports in Vite's SSR graph, watched explicitly), so a `--config` outside the working directory or a shared module it imports no longer leaves the canvas on stale IR; the config's own workspace is also added to `server.fs.allow`.
- f9db1db: The Segments list names each segment by its label, else its id made readable (`used_api` → "Used api": underscores become spaces, the first letter is capitalized in CSS; no more "Untitled"), and its second line is the segment's description in the regular face — shown only when there is one — instead of the condition in monospace.

  The Segments page and the Home count list every deployed segment, whether a workflow uses it yet or not ("Not used by any workflow"), plus referenced ones that are not deployed; previously only segments a workflow referenced appeared. The Message Metrics table keys its rows by node and channel, so a push node reported for iOS and Android renders two rows without a duplicate-key warning.

- f9db1db: Postgres stats: one pool per connection string across dev-server reloads with a 20s idle timeout (it used to leak connections), opens and clicks only count for copies that reached the recipient, and day ranges follow local calendar days across DST changes.
- f9db1db: Studio fixes: a JSON error in the preview-props editor is dropped when switching templates, Discord/Slack previews only treat `_`, `*` and `~` as markers at word boundaries (so `snake_case` stays text), `schema --check` ignores formatter-only differences without collapsing real ones, and registry exports whose names are not identifiers are imported with quoted names.
- f9db1db: The templates list drops its ID column: each row shows the template's name, description and status, and the search still matches the key.
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
- Updated dependencies [f9db1db]
  - sendwend@0.1.0

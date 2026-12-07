---
'@sendwend/core': patch
'sendwend': minor
'@sendwend/studio': patch
---

### Features

- Store `provider_message_id` on `workflow.message` (nullable additive column) and propagate provider message IDs from `EmailSender` (`EmailTransport.send`), `ApnsPushSender` (`apns-id`), and `FcmPushSender` (`name`) through `SendResult` and `PostgresReporting.settleMessage`.
- Report `reentry` field changes and `subscriptions.topics` diffs in `plan()`.

### Bug fixes

- **Studio & reporting (B5a)**: forward `email.preferencesUrl` in `loadSnapshot`; return `{ messageId }` from `reportingObserver` for email copies even when `WORKFLOW_ORIGIN` is unset; fail `sendwend plan` with non-zero exit code when database migrations are missing; fix `postgresStats` concurrent anchor clobbering, half-open `[from, to)` boundaries, eastern DST local-day calculation, and 14-day trend query bounds with carry-forward segment baseline.
- **DSL, contract & in-flight checks (B5b)**: allow optional/nullable refs on range and substring condition operators while rejecting `undefined` and non-scalar right-hand sides; forbid declaring reserved `profile.userId` in `defineContract` and align `parseProfilePatch` unknown-key handling with Zod (`strictObject` refuse / `object` strip / `looseObject` scalar-validate); guard `null` literals in `checkMessage`, `checkEmit`, and `triggerRefUses`, and enforce strict field names + `u.<path>` validation on emitted ref values; expand `segment` references recursively in `checkInFlight` awaited-event checks.
- **Tracking, email, HTTP, batch & Postgres (B5c)**: normalize trailing slashes and validate path segment count and integer positions in `handleTracking`; use callback replacement for `</body>`, escape single quotes in attributes, and reject unsafe characters in `unsubscribeHeaders`; catch `URIError` (400) and decode `/preview/:id` in HTTP routes and Studio `sourcePosition`; reject `NaN`/`Infinity` in `isScalarOrNull`; remove misleading `prepare: true` defaults on `sql.unsafe` wrappers and validate Postgres schema identifiers.
- **Tooling & docs (B5d)**: normalize statement-ending semicolons in `sendwend generate --check`; omit `undefined`-valued keys in `canonicalJSON`; update outdated Studio README and JSDoc comments.

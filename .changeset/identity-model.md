---
'sendwend': major
'@sendwend/studio': minor
---

The engine keys everything by a subject: an internal UUID per person, signed in or not. The ids the app knows them by (`userId`, `visitorId`) map to it in a new `identity` table; a new `subject` table holds each one's kind (`user` or `anonymous`). Every fact and journey table's `user_id` column is now `subject_id`, and the `visitor` table and the device's `user_id` / `visitor_id` columns are gone: a device always has an owner subject.

- Sign-in: a visitor signing in as a new user becomes that user in place, and nothing moves. Signing in as an existing user moves the visitor's rows to the user once, as before.
- Sign-out (`devices.unbind`) hands the device to a new anonymous subject instead of clearing its owner.
- A user id no longer has a reserved `visitor:` prefix.
- `POST /users/forget` with a `visitorId` that has signed in answers 409: forget the user by `userId`.
- Actions get `{ userId, subject, idempotencyKey }`: `userId` is the app's id, read when the action runs, and undefined for a visitor who never signed in. `u.userId` in conditions and props reads the same. Journey params carry `subject`, and `userId` when known at entry (for `runtime(params)`).
- Engine and store interfaces say `subject` where they said `userId` for the person a row is about (`JourneyContext`, `OutboundMessage`, observer events, `EventInput`, `EntryInput`, `MessageRecord`, `DateCandidate`, `OwedStart`, `UserErasedError`). The store gains `resolveSubject`, `findSubject`, `userIdOf` and `pruneAnonymous`, and loses `linkVisitor`, `linkedUser`, `touchVisitor` and `pruneVisitors`; `unbindDevice` takes the time.
- The Studio shows and finds people by their user id, a visitor by their subject id.

There is no migration for existing data: regenerate the drizzle file, migrate, empty the engine's tables and redeploy.

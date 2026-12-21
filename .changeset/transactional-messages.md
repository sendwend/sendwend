---
'@sendwend/core': minor
'sendwend': minor
'@sendwend/studio': patch
---

Send transactional messages by API. `POST /messages/email` and `POST /messages/push` send a template declared `transactional: true` to one user now (an email to the address the request gives), outside any journey, through the same at-most-once delivery as journey copies. A repeated request with the same `Idempotency-Key` header sends nothing and answers with the first request's copies, and every refusal carries a `code`.

A message sent this way is delivered at least once unless its template says `redelivery: 'skip'`: a send the provider failed or never answered is tried twice more inside the request.

`JourneyClient` gains `messages.sendEmail` and `messages.sendPush`. They never throw: they resolve to `{ data }` or `{ error }`, and a request that failed on the way (an unreachable host, a timeout, a 5xx) is retried twice under the same `Idempotency-Key`, one made by the client when the call passes none. With the new `templates` option (or `templateTypes<typeof templates>()`), they accept only a transactional template's id and that template's props. `messages.opened` replaces `messageOpened`, which is deprecated. `JourneyClientError` now carries the host's `code`.

Template ids are now literal types (`emailTemplate({ id: 'sign_in_code', ... }).id` is `'sign_in_code'`). The Studio shows a transactional copy's workflow as `$transactional`, without a link.

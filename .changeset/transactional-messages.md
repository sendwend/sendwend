---
'@sendwend/core': minor
'sendwend': minor
'@sendwend/studio': patch
---

Send transactional messages by API. `POST /messages/email` and `POST /messages/push` send a template declared `transactional: true` to one user now (an email to the address the request gives), outside any journey, through the same at-most-once delivery as journey copies. A repeated request with the same `Idempotency-Key` header sends nothing and answers with the first request's copies, and every refusal carries a `code`.

A message sent this way is delivered at least once unless its template says `redelivery: 'skip'`: a copy the provider never answered for answers `provider_unavailable`, and a retry with the same key sends it.

`JourneyClient` gains `messages.sendEmail` and `messages.sendPush`. They never throw: they resolve to `{ data, error }`, where `error` carries the host's `code` and whether a retry may succeed (`retryable`). With the new `templates` option (or `templateTypes<typeof templates>()`), they accept only a transactional template's id and that template's props. `messages.opened` replaces `messageOpened`, which is deprecated. `JourneyClientError` now carries the host's `code`.

Template ids are now literal types (`emailTemplate({ id: 'sign_in_code', ... }).id` is `'sign_in_code'`). The Studio shows a transactional copy's workflow as `$transactional`, without a link.

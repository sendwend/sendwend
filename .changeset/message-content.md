---
'sendwend': minor
'@sendwend/core': minor
'@sendwend/studio': minor
---

What each email and push copy said is now kept for a while, so you can see the message a person actually got. A new `message_content` table holds, under the copy's id, where it went (the address, the device token, a web subscription's endpoint) and its content: an email's sender, subject and HTML as rendered, before tracking; a push's title, body, image and link. The built-in senders report it through `MessageTracking.commit(content)` just before the transport takes the copy, and the Postgres reporting writes it (`JourneyReporting.recordContent`). The subject (or a push's title) and a push's body are also kept in plain `title` and `body` columns for listing and search. Keeping content never stops a send: a failed write is logged and the copy still goes. Erasing a user erases it.

Content is kept 30 days by default: `defineConfig({ messages: { contentRetentionDays } })`, `0` to keep none. The scheduled sweep forgets older content a batch at a time by the copy's UUID v7 id (`store.pruneMessageContent`); the copies and their numbers stay.

Email and push templates take `sensitive: true` (false by default) for copies that must not be kept, such as sign-in codes and reset links: they are recorded as before, with no content.

**Migration required:** one new table, `message_content`. Regenerate the drizzle file (`sendwend generate`) and run the migration before the new version serves; `POST /bundle/deploy` answers 503 without it.

The Studio has a Message log in the sidebar: every copy sent to a person, newest first, grouped by day, with where each got to (clicked, human opened, machine opened, delivered, sent, undelivered, skipped). Search matches every word against the person, the address, the subject or push text, the template, the workflow and the ids, and it and the channel and status filters stay in the address. A copy opens on its own page with its delivery record and what it said, previewed as the template page does (the email in its frame, a push on the lock screen it went to). A message on a person's timeline links to it. Two new stats functions back it, `messageLog` and `message`, both implemented by `postgresStats`.

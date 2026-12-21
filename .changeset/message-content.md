---
'sendwend': minor
'@sendwend/core': minor
'@sendwend/studio': minor
---

What each email and push copy said is now kept for a while, so you can see the message a person actually got. A new `message_content` table holds, under the copy's id, where it went (the address, the device token, a web subscription's endpoint) and its content: an email's sender, subject and HTML as rendered, before tracking; a push's title, body, image and link. The built-in senders report it through `MessageTracking.commit(content)` just before the transport takes the copy, and the Postgres reporting writes it (`JourneyReporting.recordContent`). Erasing a user erases it.

Content is kept 30 days by default: `defineConfig({ messages: { contentRetentionDays } })`, `0` to keep none. The scheduled sweep forgets older content a batch at a time by the copy's UUID v7 id (`store.pruneMessageContent`); the copies and their numbers stay.

Email and push templates take `sensitive: true` (false by default) for copies that must not be kept, such as sign-in codes and reset links: they are recorded as before, with no content.

**Migration required:** one new table, `message_content`. Regenerate the drizzle file (`sendwend generate`) and run the migration before the new version serves; `POST /bundle/deploy` answers 503 without it.

The Studio has a Messages page in the sidebar: every copy sent to a person, newest first, searchable by recipient, person, subject and template, narrowed by channel and status. A copy opens on its own page with its delivery record and what it said (the email in a frame, the push as its notification). A message on a person's timeline links to it. Two new stats functions back it, `messageLog` and `message`, both implemented by `postgresStats`.

---
'sendwend': minor
---

Bounces and complaints stop email. `POST /feedback/resend` takes Resend's webhooks (signed with `RESEND_WEBHOOK_SECRET`) and `POST /feedback/ses` takes SES's notifications over SNS (signature checked, only from the topics in `SES_FEEDBACK_TOPIC_ARN`). A permanent bounce or a spam complaint gives the copy's owner the channel-wide email opt-out, so no email with a topic goes to them and `reachable('email')` turns false; transactional email still goes out. A complaint also marks the copy unsubscribed, and a bounce marks it undelivered with the reason `bounced`. The copy is found by the provider's message id, through a new partial index, `message_provider_message_id_index`: regenerate the drizzle schema and migrate (on a large table, create it `CONCURRENTLY`, as the README shows). Table specs gain `partialIndexes`, rendered in both the DDL and the drizzle schema.

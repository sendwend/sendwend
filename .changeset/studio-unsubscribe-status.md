---
'@sendwend/studio': minor
---

The People page filters by unsubscribe status (all, unsubscribed, subscribed, unknown), and the Opted out column and the person page show each person's email status. The status comes from Sendwend's opt-outs alone: unsubscribed means Sendwend holds an opt-out of all email; subscribed means no such opt-out and an email address, so the engine would email them; unknown means no opt-out and no email address, so the status does not apply. `postgresStats` filters in SQL, and `PeopleQuery.emailStatus` and `Person.emailSubscription` let a custom stats source do the same.

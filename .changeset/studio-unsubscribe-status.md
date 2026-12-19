---
'@sendwend/studio': minor
---

The People page filters by unsubscribe status (all, unsubscribed, subscribed, unknown), and the Opted out column and the person page show each person's email status. Unsubscribed means Sendwend holds an opt-out of all email. Subscribed needs positive evidence: no opt-out, an email address, and a profile with `unsubscribed: false`. Everyone else is unknown, never subscribed, because a missing opt-out can also mean the status was never imported. A profile with `unsubscribed: true` but no opt-out is flagged, because the engine would still send to it. `postgresStats` filters in SQL, and `PeopleQuery.emailStatus` and `Person.emailSubscription` let a custom stats source do the same.

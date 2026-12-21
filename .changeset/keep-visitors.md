---
'sendwend': minor
---

Visitors who never sign in are no longer deleted after 90 idle days. The sweep used to forget them with everything recorded about them, which took their events, entries and messages out of every historical count. They are now kept as users are, so their history is there when they sign in; they cost two small rows beside their events, and the segment sweep goes through users alone. `store.pruneAnonymous(before, limit)` is still there for a host that wants idle visitors gone; the sweep now only forgets merged subjects 90 days after the merge (`store.pruneMerged`).

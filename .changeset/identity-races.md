---
'sendwend': patch
---

Close the gaps around sign-in in the identity model. Forgetting a visitor who signs in at the same moment no longer erases the user (the check and the tombstone share the sign-in's lock). A new user who signs in enters their segments, and the waits on `userId` wake, at once rather than at their next write. `GET /subscriptions/:userId` no longer creates a user it has never seen. A batch about a visitor that was on its way while they merged into a known user is refused (`SubjectMergedError`) and applied to the user, instead of landing on a subject nobody can reach; the merged subject stays, marked `merged`, until the idle-visitor prune drops it. A late batch no longer moves a visitor's `seen_at` back.

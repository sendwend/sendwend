---
'@sendwend/studio': minor
'sendwend': minor
---

Studio: test a workflow from its canvas. Enter an email or user id (or none, for a made-up person), and the journey runs in memory on a fast clock: the canvas lights the path taken, the panel lists every step, why each branch went the way it did, and every message, which can be sent to yourself with the template test send. Any branch, filter, wait or cohort can be forced the other way. `sendwend/testing`'s simulator gains `trace`, `overrides` and `mockActions` for it.

`@sendwend/studio` now depends on `@electric-sql/pglite` (it was a dev dependency): the test run's simulator answers conditions with it.

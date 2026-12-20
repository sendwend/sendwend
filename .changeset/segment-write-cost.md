---
'sendwend': patch
---

A write's segment refresh no longer reads every row of `segment_subject`. The check for a user's first write was an `OR` around a subquery, which Postgres could not turn into an anti join, so it hashed the whole table on every write; the refresh statement went from 4.2 ms to 0.9 ms of execution at 10,000 users, and it now stays flat as the user base grows. Resolving a known user or visitor is one read (with their erasure state) instead of an insert attempt, and the host no longer asks the erasure state a second time. Ingesting one event for a known user, 5 segments deployed, Postgres 16 on the same machine: p50 9.4 ms to 5.3 ms. `bench/segments.mjs` measures seeding, per-write refresh and the clock sweep against any build.

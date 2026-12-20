---
'sendwend': major
---

A new segment engine. One SQL statement, under the user's lock, evaluates the segments a write can move (only those whose conditions read what it changed; all of them on a user's first write) and records entries and exits. The same statement serves live writes, the sweep's re-checks of timed conditions (`segment_state.recheck_at`, so a `within` window is caught when it closes instead of on a full pass) and the seeding of new or changed segments (128 users per step from a cursor on the segment). Each entry carries an occurrence id, and the starts it owes are rows of `segment_start` retried by the sweep with backoff; a failed start is logged and retried instead of being thrown to the ingest caller, and leaving drops the starts still owed.

Breaking: `sweep_pass` is removed; `segment_state` and `segment_subject` are added; `segment.seed_cursor` and `segment_member.occurrence` are added; `segment_start` is rebuilt. The store's per-segment methods are replaced by `store.segments`, `sweepSegmentsPaged` / `SweepPage` / `SegmentCandidate` are no longer exported, and a segment entry's occurrence is `$segment:<segment>:<occurrence>`. Empty the segment tables and redeploy.

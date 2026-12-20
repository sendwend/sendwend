---
'sendwend': major
---

Journey conditions are answered in SQL. A branch, a wait, a goal, an exit, a trigger's `where` and `filter`, and a date trigger's filter are now compiled by the same compiler as segments into one statement over the user (`store.conditionHolds`). The JavaScript evaluator is gone, so there is one set of condition semantics: no cross-type coercion (`'5' > 3` is false), strings compare by code point, and `exists` holds for any JSON value.

Breaking: `evaluateCondition`, `matchesWhere`, `EvaluateOptions` and `JourneyFactSource` are removed. `FactSource` drops `countEvents` and `getSegmentCondition` and gains `holds(condition, options)` and `segments()`. The store drops `getSegmentCondition`, `listSegments` and `pageEventPayloads`, and `DateCandidate` no longer has `certain`. `sendwend/testing` now needs `@electric-sql/pglite` (an optional peer dependency) to run conditions. In fast-forward, segment windows are scaled by the segment engine itself (`store.segments.scaled(factor)`).

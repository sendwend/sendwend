---
'@sendwend/studio': minor
---

A segment's page opens faster with a database far away. `postgresStats` gains `keepWarm` (`sendwend dev --keep-warm`, or `STATS_KEEP_WARM=1`), off by default: it keeps the connections open and touched while the Studio runs, so a page after a pause does not open them again, at the cost of a serverless database that never suspends while the Studio is open. `people`, `profiles`, `segments`, `reports` and `metrics` send their queries together instead of one after another, a segment's members are counted on the membership table, and the members list fetches its next page ahead. At 300 ms to the database, opening a segment after 25 seconds idle went from 2.2 s to 0.6 s with `keepWarm`, with the same results.

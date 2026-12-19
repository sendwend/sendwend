---
'@sendwend/studio': minor
---

A segment's page opens about as fast after a pause as when paging, with a database far away. `postgresStats` keeps its connections open and ready while the Studio runs (they used to close after 20 seconds idle, and every page after a pause opened them again); `keepWarm: false` lets them close after 10 minutes instead. `people`, `profiles`, `segments`, `reports` and `metrics` send their queries together instead of one after another, a segment's members are counted on the membership table, and the members list fetches its next page ahead. At 300 ms to the database, opening a segment after 25 seconds idle went from 2.2 s to 0.6 s, with the same results.

---
'@sendwend/studio': patch
---

Fix the People page crashing with postgres.js 3.x once anyone has an opt-out: the opt-out lists and the search texts are now read as JSON, so they come back as arrays whatever the driver version (3.x with `fetch_types: false` returned Postgres arrays as text).

---
'sendwend': minor
---

`workflow({ status })` takes `'draft'`, `'stopped'` and `'archived'` besides the default `'running'`: the deploy keeps the workflow's IR but writes no route for its trigger (event, segment or date), so nobody new enters, while any journeys already in it run on to their end. `'running'` leaves the IR and its contentHash as they were; the others add `status` to the IR, and `plan` reports the change as `fields: ['status']`.

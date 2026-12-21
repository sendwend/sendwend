---
'sendwend': minor
---

`workflow({ status: 'stopped' })` stops a workflow without removing it: the deploy keeps its IR but writes no route for its trigger (event, segment or date), so nobody new enters while the journeys already in it run on to their end. `'running'` is the default and leaves the IR and its contentHash as they were; `'stopped'` adds `status` to the IR, and `plan` reports the change as `fields: ['status']`.

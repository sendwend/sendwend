---
'sendwend': minor
'@sendwend/core': minor
'@sendwend/studio': minor
---

Broadcasts: `trigger.broadcast({ filter })` is a one-off send to an audience that a person launches after the deploy. `journeys.broadcasts.preview(id)` counts the audience, `launch(id, { confirm, at? })` starts it now or later (refused with `audience_changed` when the audience moved more than a tenth from `confirm`), `get(id)` lists its launches, and `cancel(id)` stops the one under way. From its time a launch runs as a date trigger does, one launch at a time, each person once per launch. The host serves `/broadcasts/:id`, `/preview`, `/launch` and `/cancel`; `sendwend broadcast preview|launch|status|cancel <id>` drives them from the terminal. Launches are kept in the date trigger's run table, so this needs no migration. The Studio shows a broadcast's trigger.

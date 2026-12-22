---
'sendwend': minor
'@sendwend/core': minor
'@sendwend/studio': minor
---

Broadcasts: `broadcast({ id, audience })`, listed under the config's new `broadcasts`, is a send to an audience that a person launches after the deploy. It takes the same steps as a workflow, and `compileBundle` takes `broadcasts` too. `journeys.broadcasts.preview(id)` counts the audience, `launch(id, { confirm, at? })` starts it now or later (refused with `audience_changed` when the audience moved more than a tenth from `confirm`, and with `broadcast_changed` when the broadcast or a segment its audience reads was deployed again since), `get(id)` lists its launches, and `cancel(id)` stops the one under way. From its time a launch runs as a date trigger does, one launch at a time, each person once per launch. The host serves `/broadcasts/:id`, `/preview`, `/launch` and `/cancel`; `sendwend broadcast launch|status|cancel <id>` drives them from the terminal (a launch without `--confirm` prints the count and sends nothing). Launches are kept in the date trigger's run table, so this needs no migration. The Studio shows a broadcast's trigger.

The Studio has a Broadcasts page in its sidebar: each broadcast's audience, its launches (from the new `broadcastRuns` stats method, which the Postgres stats source serves), its content, its metrics, and the commands that preview and launch it. The Workflows page no longer lists broadcasts.

A broadcast's Studio page counts its audience as the host's preview does (the new `broadcastAudience` stats method, served by the Postgres stats source through the engine's own count, exported as `countBroadcastAudience` from `sendwend/store`), and fills that count into the launch command.

The audience count also comes per time zone (`broadcastAudienceByTimeZone` in `sendwend/store`, from each user's `time_zone` property), which the Studio page lists. `sendwend broadcast preview` is gone: the page shows the count, and `launch` without `--confirm` prints it and sends nothing.

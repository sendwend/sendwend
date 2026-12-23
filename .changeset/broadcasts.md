---
'sendwend': minor
'@sendwend/core': minor
'@sendwend/studio': minor
---

Broadcasts: `broadcast({ id, audience })`, listed under the config's new `broadcasts`, is a send to an audience that a person launches after the deploy. It takes the same steps as a workflow, and `compileBundle` takes `broadcasts` too. `journeys.broadcasts.preview(id)` counts the audience, `launch(id, { confirm, at? })` starts it now or later (refused with `audience_changed` when the audience moved more than a tenth from `confirm`, and with `broadcast_changed` when the broadcast or a segment its audience reads was deployed again since), `get(id)` lists its launches, and `cancel(id)` stops the one under way. From its time a launch runs as a date trigger does, one launch at a time, each person once per launch. The host serves `/broadcasts/:id`, `/preview`, `/launch` and `/cancel`. Launches are kept in the date trigger's run table, so this needs no migration. The Studio lists broadcasts on a page of their own, with each one's audience, launches, content and metrics.

The Studio has a Broadcasts page in its sidebar: each broadcast's audience, its launches (from the new `broadcastRuns` stats method, which the Postgres stats source serves), its content, its metrics, and the commands that preview and launch it. The Workflows page no longer lists broadcasts.

A broadcast's Studio page counts its audience as the host's preview does (the new `broadcastAudience` stats method, served by the Postgres stats source through the engine's own count, exported as `countBroadcastAudience` from `sendwend/store`), and fills that count into the launch command.

The audience count also comes per time zone (`broadcastAudienceByTimeZone` in `sendwend/store`, from each user's `time_zone` property), which the Studio page lists.

A launch refuses an `at` more than five minutes in the past (`invalid_request`) instead of sending at once, and a time an earlier launch that sent already had (`launch_time_taken`); a launch canceled before it started anyone (by the entry ledger) can be launched again at its time. A page that ends after its run was canceled still counts whom it started. A deploy that changes a broadcast's audience (its filter, or a segment the filter reads) while a launch is scheduled or sending ends that launch (shown as canceled), so no page goes to an audience nobody confirmed, and it is confirmed again with the new count; a deploy that changes only its content keeps it. Stopping or removing a broadcast ends its launch too. A launch a deploy ended reports `canceledBy: 'deploy'`. The Postgres store counts the audience in one statement (`countDateCandidates`).

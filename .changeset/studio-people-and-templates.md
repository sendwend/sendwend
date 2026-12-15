---
'@sendwend/studio': minor
---

### Features

- **People**: a page of everyone the engine knows, searched by name, email or id and narrowed by segment, and a page per person with their numbers, segments, opt-outs and a timeline of events, journeys, messages, opens and clicks.
- **Segments**: a segment's page shows its size, joins, deliveries and open rate over time, who can be reached, and its members.
- **Home**: event volume, delivery latency and failures over 7, 30 or 90 days.
- **Templates**: a list or a grid of live previews, for every channel. Preview props sit beside the envelope, and the preview holds still while they are edited. A template whose `locale` prop is an enum offers its languages in a menu.
- **Dark emails**: the dark preview shows an email's own `prefers-color-scheme: dark` styles; one that has none is still inverted.
- Search on the Workflows, Segments and Templates pages asks the stats source (`search`), and language and theme move to the sidebar: the Settings page is gone.
- `StatsSource` gains the optional `performance`, `segment`, `people`, `person`, `timeline` and `search`; `postgresStats` answers all of them. A source without them works as before.
- A redesigned interface, with its design system at `/design-system`.

### Bug fixes

- An email preview opens at its full height without waiting for its images, and the phone width no longer cuts its end off.
- Slack and Discord posts no longer count in open rates or as messages to the person whose journey posted them.
- A person's language is read from their profile's `locale`, the same field templates take it from, rather than from `language`.
- iOS notifications wrap where a real one does; the Slack preview uses Slack's typeface and colors.

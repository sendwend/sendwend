# Playground

A larger project opened in Sendwend Studio: seven journeys (onboarding, checkout recovery,
re-engagement, win-back, a dated Christmas promo, …), 28 email, push, Slack and Discord templates
and 13 segments, with made-up report numbers from `workflow.stats.ts`. Nothing is sent; it is for
browsing the DSL and the studio.

```bash
# from the repository root
pnpm install
pnpm --filter sendwend --filter @sendwend/core --filter @sendwend/studio build
pnpm --filter workflow-playground dev   # http://localhost:4321
```

The workflows are in `src/workflows/`, the templates in `src/email/`, `src/push/`, `src/slack/` and
`src/discord/`, and `workflow.config.ts` registers them. Edit a workflow and the canvas updates.

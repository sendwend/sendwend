---
'@sendwend/studio': minor
'sendwend': patch
---

The studio's command is now `sendwend`, and `sendwend-studio` is gone: `sendwend dev` starts the studio, `sendwend generate` writes the drizzle schema and `sendwend plan` runs the deploy check. A command is now required (`sendwend` alone prints the help, an unknown one exits 1), so replace `sendwend-studio` with `sendwend dev` in scripts. The generated schema file's header and the SDK's messages name the new command; regenerate the schema once so `generate --check` passes.

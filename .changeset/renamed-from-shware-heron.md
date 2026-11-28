---
'sendwend': patch
'@sendwend/studio': patch
---

These packages were `@shware/workflow` and `@shware/workflow-ui`, and continue their version
numbers. To move, replace the package names in `package.json` and in every import
(`@shware/workflow/cloudflare` is `sendwend/cloudflare`, and so on); the studio's command is now
`sendwend-studio`. Nothing else changed in this release.

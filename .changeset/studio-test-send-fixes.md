---
'@sendwend/studio': patch
---

Studio, test sends: a template whose layout calls `useEmailContext()` renders in a workspace that links `sendwend`, where it failed before. A send goes only through the provider the popover named: if `.env` changed since, it is refused, so an email never reaches react.email's relay unannounced. Closing the popover while sending no longer hides a failure or lets a second copy go out. The test copy has the preferences link the preview shows, and push, Discord and Slack template pages no longer have an empty row on a phone.

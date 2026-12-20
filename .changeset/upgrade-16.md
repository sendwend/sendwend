---
'sendwend': patch
---

Ship `upgrade/16.0.sql`, a data-preserving migration from the 15.x tables to 16.0: every user id, visitor and device owner gets a UUIDv7 subject, `identity` maps the app's ids to it, `user_id` becomes `subject_id` with the indexes renamed, and the `visitor` table goes, in one transaction that refuses while journeys are running. The README's "Upgrading to 16.0" section now walks through the upgrade step by step and lists the code changes from 15.x.

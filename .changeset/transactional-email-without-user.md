---
'@sendwend/core': minor
'sendwend': minor
---

`messages.sendEmail` takes an email without a `userId`, for a message sent before the account exists, such as a sign-up code. The copy belongs to an anonymous subject of the address's own, keyed by a SHA-256 digest of the address (identity kind `email`), and is never merged into the user who later signs up with it. `POST /messages/email` and `POST /messages/push` now refuse a field they do not read.

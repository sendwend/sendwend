---
'sendwend': major
---

Email transports share one name, `emailTransport`, and the import path picks the provider: `sendwend/cloudflare` (Cloudflare Email), `sendwend/aws` (Amazon SES) and the new `sendwend/resend` (Resend, with the copy's idempotency key sent as `Idempotency-Key`).

Breaking: `cloudflareEmailTransport` and `sesEmailTransport` are removed, and so are the `sendwend/transports/cloudflare-email` and `sendwend/transports/ses` subpaths. Import `emailTransport` from `sendwend/cloudflare` or `sendwend/aws` instead.

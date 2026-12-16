---
'sendwend': major
---

Email transports share one name, `emailTransport`, and the import path picks the provider: `sendwend/cloudflare` (Cloudflare Email), `sendwend/aws` (Amazon SES) and the new `sendwend/resend` (Resend, with the copy's idempotency key sent as `Idempotency-Key`). `sendwend/transports/ses` and `sendwend/transports/cloudflare-email` export the same `emailTransport` alone, for sending through a provider from another platform.

Breaking: `cloudflareEmailTransport` and `sesEmailTransport` are removed. Import `emailTransport` instead.

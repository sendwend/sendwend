---
'sendwend': major
---

Email transports share one name, `emailTransport`, and the import path picks the provider: `sendwend/cloudflare` (Cloudflare Email), `sendwend/aws` (Amazon SES) and the new `sendwend/resend` (Resend, with the copy's idempotency key sent as `Idempotency-Key`). `sendwend/transports` exports each one alone, named by provider (`sesEmailTransport`, `cloudflareEmailTransport`, `resendEmailTransport`), for sending through a provider from another platform.

Breaking: `sendwend/aws` no longer exports `sesEmailTransport` and `sendwend/cloudflare` no longer exports `cloudflareEmailTransport` (import `emailTransport`), and the `sendwend/transports/ses` and `sendwend/transports/cloudflare-email` subpaths are replaced by `sendwend/transports`.

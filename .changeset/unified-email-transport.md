---
'sendwend': minor
---

Every email provider now exports the same `emailTransport`, and the import path picks the provider: `sendwend/aws` (Amazon SES), `sendwend/cloudflare` (Cloudflare Email) and the new `sendwend/resend` (Resend, with the copy's idempotency key sent as `Idempotency-Key`). `sendwend/transports/ses`, `sendwend/transports/cloudflare-email` and `sendwend/transports/resend` export it too, for a host that sends through one provider from another platform. `sesEmailTransport` and `cloudflareEmailTransport` stay as deprecated aliases.

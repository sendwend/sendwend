---
'@sendwend/studio': minor
---

Home gains a Deliverability section: bounce, spam complaint and unsubscribe rates, the suppression list, a sender standing against the providers' limits, SPF/DKIM/DMARC checks for every sending domain, and alerts when a rate or a record needs attention. Bounces and complaints are read from the email provider's suppression list (Resend, Cloudflare Email Service, SES); `StatsSource` gains an optional `deliverability` method, which `postgresStats` implements.

---
'@sendwend/studio': minor
---

Home gains a Deliverability section: bounce, spam complaint and unsubscribe rates, the suppression list, and an alert when a rate passes a provider's limit. A status button at the page's top right gives the sender standing and opens the SPF/DKIM/DMARC checks of every sending domain; a record or key that is not set up is a strip across the top of Home until it is fixed. Bounces and complaints are read from the email provider's suppression list (Resend, Cloudflare Email Service, SES); `StatsSource` gains an optional `deliverability` method, which `postgresStats` implements.

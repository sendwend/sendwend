---
'@sendwend/studio': minor
'sendwend': patch
---

Studio: an email template's page has **Send test** at the top right, as react-email's preview does. It renders the template on the dev server with the props on the page, exactly as the Worker would, and sends that copy to the address you give through Resend, Cloudflare Email or Amazon SES, whichever the project's `.env` / `.dev.vars` configures (`SENDWEND_TEST_TRANSPORT` picks one of several). Credentials stay on the dev server. `sendwend/transports` now also exports `unsubscribeHeaders`.

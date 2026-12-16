/**
 * `sendwend/resend` — email through Resend. Export name matches `sendwend/aws` (SES) and
 * `sendwend/cloudflare` (Cloudflare Email): switching provider is switching the import path.
 *
 *   import { emailTransport } from 'sendwend/resend';
 *   email: (env) => emailTransport({ apiKey: env.RESEND_API_KEY }),
 */
export { ResendSendError, emailTransport } from '../transports/resend';
export type { EmailTransportOptions, ResendEmailTransportOptions } from '../transports/resend';
export type { EmailMessage, EmailTransport } from '../email-sender';

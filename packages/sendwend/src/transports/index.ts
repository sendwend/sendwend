/**
 * `sendwend/transports` — every email transport alone, named by provider, with nothing of a
 * platform's host: for sending through a provider from another platform (SES from a Worker,
 * Cloudflare Email's REST API from Node or a Lambda). On a provider's own platform, import
 * `emailTransport` from `sendwend/aws`, `sendwend/cloudflare` or `sendwend/resend` instead.
 *
 *   import { sesEmailTransport } from 'sendwend/transports';
 */
export {
  CloudflareEmailError,
  emailTransport as cloudflareEmailTransport,
} from './cloudflare-email';
export type { CloudflareEmailTransportOptions, EmailBindingLike } from './cloudflare-email';
export { ResendSendError, emailTransport as resendEmailTransport } from './resend';
export type { ResendEmailTransportOptions } from './resend';
export { SesSendError, emailTransport as sesEmailTransport } from './ses';
export type { AwsCredentialProvider, AwsCredentials, SesEmailTransportOptions } from './ses';
export { unsubscribeHeaders } from '../email-sender';
export type { EmailMessage, EmailTransport } from '../email-sender';

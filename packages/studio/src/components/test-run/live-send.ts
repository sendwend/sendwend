import type { FoundOwner } from '../../server/test-send-push';
import type { WebhookStatus } from '../../server/test-send-webhook';
import { messageOf } from '../../utils/message-of';
import { studioGet, studioPost } from '../../utils/studio-client';

/**
 * A test run that really sends: each message the walk reaches goes out through the same endpoints
 * as a template's "Send test", to the person tested. Nothing else of the run is real.
 */

/** Why a message could not be sent from here: the run goes on without it. */
export type NotSetUp =
  | 'noAddress'
  | 'noProvider'
  | 'noWebhook'
  | 'noPerson'
  | 'noDevice'
  | 'unsupported';

/** What became of one message the walk reached, shown on its row. */
export type LiveSend =
  | { state: 'sending' }
  | { state: 'sent'; to?: string }
  | { state: 'failed'; reason: string }
  /** `detail` is the server's own words, when it gave any. */
  | { state: 'notSetUp'; why: NotSetUp; detail?: string };

export interface LiveMessage {
  channel: string;
  template: string;
  props?: unknown;
  recipient?: string;
}

/* As server/test-send.ts answers; not imported from there, which the page must not reach. */
interface EmailStatus {
  provider: string | null;
  reason?: string;
}

/** Phones only: a browser's push needs the page's own consent, asked on the template's page. */
const NATIVE = ['ios', 'android'] as const;

/** Send one message of the walk for real; `who` is who the run was found for. */
export async function liveSend(message: LiveMessage, who: string | undefined): Promise<LiveSend> {
  const props = message.props === undefined ? {} : { props: message.props };
  try {
    switch (message.channel) {
      case 'email': {
        const to = message.recipient ?? (who?.includes('@') === true ? who : undefined);
        if (to === undefined) return { state: 'notSetUp', why: 'noAddress' };
        const status = await studioGet<EmailStatus>('/__studio/test-send', {});
        if (status.provider === null) {
          return {
            state: 'notSetUp',
            why: 'noProvider',
            ...(status.reason === undefined ? {} : { detail: status.reason }),
          };
        }
        const sent = await studioPost<{ to: string }>('/__studio/test-send/email', {
          key: message.template,
          to,
          provider: status.provider,
          ...props,
        });
        return { state: 'sent', to: sent.to };
      }
      case 'slack':
      case 'discord': {
        const own = await studioGet<WebhookStatus>('/__studio/test-send', {
          channel: message.channel,
          key: message.template,
        });
        if (own.state !== 'ready' || own.id === undefined) {
          return { state: 'notSetUp', why: 'noWebhook' };
        }
        await studioPost<unknown>(`/__studio/test-send/${message.channel}`, {
          key: message.template,
          own: own.id,
          ...props,
        });
        return { state: 'sent' };
      }
      case 'push': {
        if (who === undefined || who === '') return { state: 'notSetUp', why: 'noPerson' };
        /* Their latest device on either platform. */
        for (const platform of NATIVE) {
          const owners = await studioPost<FoundOwner[]>('/__studio/test-send/devices', {
            who,
            platform,
          });
          const device = owners.at(0)?.devices.at(0);
          if (device === undefined) continue;
          await studioPost<unknown>('/__studio/test-send/push', {
            key: message.template,
            platform,
            who,
            device: device.ref,
            ...props,
          });
          return { state: 'sent' };
        }
        return { state: 'notSetUp', why: 'noDevice' };
      }
      default:
        return { state: 'notSetUp', why: 'unsupported' };
    }
  } catch (error) {
    return { state: 'failed', reason: messageOf(error) };
  }
}

import { studioGet, studioPost } from '../app/studio';

/**
 * A test run that really sends: each message the walk reaches goes out through the same endpoints as
 * a template's "Send test", to the person tested. Nothing else of the run is real.
 */

/** What became of one message the walk reached, shown on its row. */
export type LiveSend =
  | { state: 'sending' }
  | { state: 'sent'; to?: string }
  | { state: 'failed'; reason: string }
  /* Nowhere to send it to: the run goes on without it. */
  | { state: 'notSetUp'; reason: string };

export interface LiveMessage {
  channel: string;
  template: string;
  props?: unknown;
  recipient?: string;
}

interface WebhookStatus {
  state: 'ready' | 'missing' | 'invalid' | 'failed';
  id?: string;
}

interface FoundOwner {
  devices: { ref: string }[];
}

const NATIVE = ['ios', 'android'] as const;

const failure = (error: unknown): LiveSend => ({
  state: 'failed',
  reason: error instanceof Error ? error.message : String(error),
});

/** Send one message of the walk for real; `who` is who the run was found for. */
export async function liveSend(message: LiveMessage, who: string | undefined): Promise<LiveSend> {
  const props = message.props === undefined ? {} : { props: message.props };
  try {
    switch (message.channel) {
      case 'email': {
        const to = message.recipient ?? (who?.includes('@') === true ? who : undefined);
        if (to === undefined) return { state: 'notSetUp', reason: 'no email address' };
        const status = await studioGet<{ provider: string | null; reason?: string }>(
          '/__studio/test-send',
          {}
        );
        if (status.provider === null)
          return { state: 'notSetUp', reason: status.reason ?? 'no email provider' };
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
        if (own.state !== 'ready' || own.id === undefined)
          return { state: 'notSetUp', reason: `no ${message.channel} webhook` };
        await studioPost<unknown>(`/__studio/test-send/${message.channel}`, {
          key: message.template,
          own: own.id,
          ...props,
        });
        return { state: 'sent' };
      }
      case 'push': {
        if (who === undefined || who === '') return { state: 'notSetUp', reason: 'no person' };
        /* Their latest device on either platform; a browser's push needs the page's own consent. */
        for (const platform of NATIVE) {
          const owners = await studioPost<FoundOwner[]>('/__studio/test-send/devices', {
            who,
            platform,
          });
          const device = owners[0]?.devices[0] as { ref: string } | undefined;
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
        return { state: 'notSetUp', reason: 'no device' };
      }
      default:
        return { state: 'notSetUp', reason: `${message.channel} is not sent from a test` };
    }
  } catch (error) {
    return failure(error);
  }
}

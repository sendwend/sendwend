import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { studioGet, studioPost } from '../../utils/studio-client';
import { Input } from '../input';
import type { TestProps } from './index';
import { Field, Loading, Names, Note, TextButton } from './parts';
import { SendShell, useTestSend } from './shell';

/** Slack's and Discord's Send test: to the template's own webhook, or one given for this send. */

const SERVICE = {
  slack: { name: 'Slack', example: 'https://hooks.slack.com/services/…' },
  discord: { name: 'Discord', example: 'https://discord.com/api/webhooks/…' },
} as const;

interface WebhookStatus {
  state: 'ready' | 'missing' | 'invalid' | 'failed';
  variables: string[];
  id?: string;
}

/** Where the message goes: the webhook given above, or the template's own. */
function WebhookNote({ own, given }: { own: WebhookStatus; given: boolean }) {
  const { t } = useTranslation();
  if (given) {
    return (
      <Note title={t('emails.testSend.toGiven')}>
        <p className="mt-1">{t('emails.testSend.everyoneSees')}</p>
        <p className="mt-1">{t('emails.testSend.notStored')}</p>
      </Note>
    );
  }
  return (
    <Note title={t(`emails.testSend.own.${own.state}`)}>
      {own.variables.length > 0 && <Names names={own.variables} />}
      <p className="mt-1">
        {t(
          own.state === 'ready' ? 'emails.testSend.everyoneSees' : 'emails.testSend.noWebhookHint'
        )}
      </p>
    </Note>
  );
}

export function WebhookTest({
  channel,
  templateKey,
  props,
  blocked = false,
  label,
  inline,
}: TestProps & { channel: 'slack' | 'discord' }) {
  const { t } = useTranslation();
  const service = SERVICE[channel];
  /* A webhook is a secret: held while the page is open, never stored. */
  const [webhook, setWebhook] = useState('');
  const webhookId = useId();
  const given = webhook.trim();
  /* Asked for in place of the template's own. */
  const [replacing, setReplacing] = useState(false);
  const statusKey = ['test-send-status', channel, templateKey];
  const [open, setOpen] = useState(false);
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => studioGet<WebhookStatus>('/__studio/test-send', { channel, key: templateKey }),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const mutation = useTestSend({
    open,
    setOpen,
    stale: [statusKey],
    send: () => {
      const body = {
        key: templateKey,
        /* The one shown, so that a send does not go to another set meanwhile. */
        ...(asking ? { webhook: given } : { own: own?.id }),
        ...(props === undefined ? {} : { props }),
      };
      return channel === 'slack'
        ? studioPost<unknown>('/__studio/test-send/slack', body)
        : studioPost<unknown>('/__studio/test-send/discord', body);
    },
    onSent: () => toast.success(t('emails.testSend.posted', { service: service.name })),
  });
  const own = status.data;
  const ownReady = own?.state === 'ready';
  /* A URL already typed stays in charge, also when the template's own turns up meanwhile. */
  const asking = replacing || webhook !== '' || (own === undefined ? status.isError : !ownReady);

  return (
    <SendShell
      label={label}
      inline={inline}
      title={t('emails.testSend.postTitle', { service: service.name })}
      open={open}
      setOpen={setOpen}
      mutation={mutation}
      ready={asking ? given !== '' : ownReady}
      blocked={blocked}
    >
      {asking && (
        <Field id={webhookId} label={t('emails.testSend.webhook', { service: service.name })}>
          <Input
            id={webhookId}
            size="sm"
            type="url"
            autoFocus={replacing}
            autoComplete="off"
            spellCheck={false}
            placeholder={service.example}
            value={webhook}
            onChange={(event) => setWebhook(event.target.value)}
          />
        </Field>
      )}
      {own === undefined ? (
        <Loading error={status.error} />
      ) : (
        <WebhookNote own={own} given={asking && (ownReady || given !== '')} />
      )}
      {ownReady && (
        <TextButton
          disabled={mutation.isPending}
          onClick={() => {
            setReplacing(!asking);
            setWebhook('');
            mutation.reset();
          }}
        >
          {t(asking ? 'emails.testSend.useOwn' : 'emails.testSend.useOther')}
        </TextButton>
      )}
    </SendShell>
  );
}

import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { studioGet, studioPost } from '../../utils/studio-client';
import { Input } from '../input';
import { rememberRecipient, storedRecipient } from '../test-recipient';
import type { TestProps } from './index';
import { Field, Loading, Note } from './parts';
import { SendShell, useTestSend } from './shell';

/** An email's Send test: to an address, through the provider the dev server reports. */

/** The provider names as the dev server reports them (see server/test-send.ts). */
type Provider = 'resend' | 'cloudflare' | 'ses' | 'react-email';

const PROVIDER_NAME: Record<Provider, string> = {
  resend: 'Resend',
  cloudflare: 'Cloudflare Email',
  ses: 'Amazon SES',
  'react-email': 'react.email',
};

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

interface SendResult {
  provider: Provider;
  to: string;
  subject: string;
  providerMessageId?: string;
}

/** The variables each provider of the project's own reads, as `.env` names them. */
function ProviderVariables() {
  return (
    <ul className="mt-1.5 flex flex-col gap-1 text-muted">
      <li>
        Resend: <code className="font-mono text-[11px]">RESEND_API_KEY</code>
      </li>
      <li>
        Cloudflare Email: <code className="font-mono text-[11px]">CLOUDFLARE_ACCOUNT_ID</code>,{' '}
        <code className="font-mono text-[11px]">CLOUDFLARE_API_TOKEN</code>
      </li>
      <li>
        Amazon SES: <code className="font-mono text-[11px]">AWS_REGION</code>,{' '}
        <code className="font-mono text-[11px]">AWS_ACCESS_KEY_ID</code>,{' '}
        <code className="font-mono text-[11px]">AWS_SECRET_ACCESS_KEY</code>
      </li>
    </ul>
  );
}

export function EmailTest({ templateKey, props, blocked = false, label, inline }: TestProps) {
  const { t } = useTranslation();
  const [to, setTo] = useState(storedRecipient);
  const toId = useId();
  const [open, setOpen] = useState(false);
  const status = useQuery({
    queryKey: ['test-send-status', 'email'],
    queryFn: () =>
      studioGet<{ provider: Provider | null; reason?: string }>('/__studio/test-send', {}),
    /* Read again on every open: an edit to .env applies without a restart. */
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const provider = status.data?.provider ?? null;
  const mutation = useTestSend({
    open,
    setOpen,
    stale: [['test-send-status', 'email']],
    send: () =>
      studioPost<SendResult>('/__studio/test-send/email', {
        key: templateKey,
        to: to.trim(),
        provider,
        ...(props === undefined ? {} : { props }),
      }),
    onSent: (result) => {
      rememberRecipient(result.to);
      toast.success(
        t('emails.testSend.sent', { to: result.to, provider: PROVIDER_NAME[result.provider] })
      );
    },
  });

  return (
    <SendShell
      label={label}
      inline={inline}
      title={t('emails.testSend.title')}
      open={open}
      setOpen={setOpen}
      mutation={mutation}
      ready={provider !== null && ADDRESS.test(to.trim())}
      blocked={blocked}
    >
      <Field id={toId} label={t('emails.testSend.recipient')}>
        <Input
          id={toId}
          size="sm"
          type="email"
          autoComplete="email"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- the popover opens to type into
          autoFocus
          placeholder="you@example.com"
          value={to}
          onChange={(event) => setTo(event.target.value)}
        />
      </Field>
      {status.data === undefined ? (
        <Loading error={status.error} />
      ) : provider === null ? (
        <Note title={t('emails.testSend.noProvider')}>
          {status.data.reason !== undefined && <p className="mt-1">{status.data.reason}</p>}
          <p className="mt-1">{t('emails.testSend.noProviderHint')}</p>
          <ProviderVariables />
        </Note>
      ) : provider === 'react-email' ? (
        inline === true ? (
          /* In a test run's row: one line that says who sends it and who keeps it; the rest folded. */
          <Note>
            <p>{t('emails.testSend.relayShort')}</p>
            <details className="mt-1">
              <summary className="cursor-pointer text-muted hover:text-secondary">
                {t('emails.testSend.details')}
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                <li>{t('emails.testSend.relaySender')}</li>
                <li>{t('emails.testSend.relayStored')}</li>
                <li>{t('emails.testSend.relayAccepted')}</li>
              </ul>
              <p className="mt-1.5">{t('emails.testSend.relayOwn')}</p>
              <ProviderVariables />
              <p className="mt-1.5 text-muted">
                <code className="font-mono text-[11px]">SENDWEND_TEST_RELAY=off</code>{' '}
                {t('emails.testSend.relayOff')}
              </p>
            </details>
          </Note>
        ) : (
          <Note title={t('emails.testSend.relay')}>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              <li>{t('emails.testSend.relaySender')}</li>
              <li>{t('emails.testSend.relayStored')}</li>
              <li>{t('emails.testSend.relayAccepted')}</li>
            </ul>
            <p className="mt-1.5">{t('emails.testSend.relayOwn')}</p>
            <ProviderVariables />
            <p className="mt-1.5 text-muted">
              <code className="font-mono text-[11px]">SENDWEND_TEST_RELAY=off</code>{' '}
              {t('emails.testSend.relayOff')}
            </p>
          </Note>
        )
      ) : (
        <p className="text-xs text-muted">
          {t('emails.testSend.via', { provider: PROVIDER_NAME[provider] })}
        </p>
      )}
    </SendShell>
  );
}

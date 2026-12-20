import {
  FloatingFocusManager,
  FloatingPortal,
  type ReferenceType,
  autoUpdate,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { LoaderCircle, Send } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { StudioRequestError, studioGet, studioPost } from '../app/studio';
import type { Props } from '../utils/template-content';
import { Button } from './button';
import { superellipse } from './corner-shape';
import { Input } from './input';

/** The provider names as the dev server reports them (see server/test-send.ts). */
type Provider = 'resend' | 'cloudflare' | 'ses';

const PROVIDER_NAME: Record<Provider, string> = {
  resend: 'Resend',
  cloudflare: 'Cloudflare Email',
  ses: 'Amazon SES',
};

const RECIPIENT_KEY = 'sendwend-studio-test-recipient';
const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

interface SendResult {
  provider: Provider;
  to: string;
  subject: string;
  providerMessageId?: string;
}

export interface TestSendButtonProps {
  /** The email template's key, as the templates page has it. */
  templateKey: string;
  /** The props the preview shows: the editor's, or absent for the template's own `preview`. */
  props: Props | undefined;
  /** The subject the preview renders, the field's placeholder. */
  subject: string | undefined;
  /** The preview shows no render of these props (invalid JSON, a refused prop): nothing to send. */
  blocked?: boolean;
}

/**
 * "Send test" at the top right of an email template, the way react-email's preview has it: a
 * popover with the recipient and the subject, sending the preview's current props. The dev server
 * renders the template itself and sends it through the provider the project's environment
 * configures; the page only learns which one.
 */
export function TestSendButton({
  templateKey,
  props,
  subject,
  blocked = false,
}: TestSendButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(() => localStorage.getItem(RECIPIENT_KEY) ?? '');
  /* Empty sends the template's own subject; the field is for a one-off tag like "[v2]". */
  const [subjectOverride, setSubjectOverride] = useState('');
  const toId = useId();
  const subjectId = useId();

  const status = useQuery({
    queryKey: ['test-send-status'],
    queryFn: () => studioGet<{ provider: Provider | null }>('/__studio/test-send', {}),
    /* Read again on every open: an edit to .env applies without a restart. */
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const provider = status.data?.provider ?? null;

  const send = useMutation({
    /* The popover shows the reason beside the button; no toast on top of it. */
    meta: { inlineError: true },
    mutationFn: () =>
      studioPost<SendResult>('/__studio/test-send/email', {
        key: templateKey,
        to: to.trim(),
        ...(props === undefined ? {} : { props }),
        ...(subjectOverride.trim() === '' ? {} : { subject: subjectOverride.trim() }),
      }),
    onSuccess: (result) => {
      localStorage.setItem(RECIPIENT_KEY, result.to);
      setOpen(false);
      toast.success(
        t('emails.testSend.sent', { to: result.to, provider: PROVIDER_NAME[result.provider] })
      );
    },
  });

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: (next) => {
      setOpen(next);
      if (next) send.reset();
    },
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
  });
  /* Taken out of `refs` here, as Menu does: they are callbacks, not refs read during render. */
  const {
    setFloating,
    setReference,
  }: {
    setFloating: (this: void, node: HTMLElement | null) => void;
    setReference: (this: void, node: ReferenceType | null) => void;
  } = refs;
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context),
    useDismiss(context),
    useRole(context, { role: 'dialog' }),
  ]);

  const validTo = ADDRESS.test(to.trim());
  const canSend = provider !== null && validTo && !blocked && !send.isPending;
  const error = send.error;

  return (
    <>
      <Button
        ref={setReference}
        size="sm"
        variant="outline"
        className="gap-2"
        {...getReferenceProps()}
      >
        <Send size={14} strokeWidth={2} aria-hidden />
        {t('emails.testSend.button')}
      </Button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <form
              ref={setFloating}
              style={{ ...floatingStyles, ...superellipse }}
              className="z-50 flex w-80 flex-col gap-3 rounded-2xl border border-transparent bg-card p-4 shadow-lg ring-1 ring-edge outline-hidden"
              aria-label={t('emails.testSend.title')}
              {...getFloatingProps()}
              onSubmit={(event) => {
                event.preventDefault();
                if (canSend) send.mutate();
              }}
            >
              <div className="flex flex-col gap-1.5">
                <label htmlFor={toId} className="text-xs font-medium text-secondary">
                  {t('emails.testSend.recipient')}
                </label>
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
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={subjectId} className="text-xs font-medium text-secondary">
                  {t('emails.testSend.subject')}
                </label>
                <Input
                  id={subjectId}
                  size="sm"
                  placeholder={subject ?? ''}
                  value={subjectOverride}
                  onChange={(event) => setSubjectOverride(event.target.value)}
                />
              </div>

              {status.isPending ? (
                <p className="text-xs text-muted">{t('emails.testSend.checking')}</p>
              ) : status.isError ? (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {status.error.message}
                </p>
              ) : provider === null ? (
                <div
                  className="rounded-lg bg-hover p-2.5 text-xs text-secondary"
                  style={superellipse}
                >
                  <p className="font-medium text-primary">{t('emails.testSend.noProvider')}</p>
                  <p className="mt-1">{t('emails.testSend.noProviderHint')}</p>
                  <ul className="mt-1.5 flex flex-col gap-1 text-muted">
                    <li>
                      Resend: <code className="font-mono text-[11px]">RESEND_API_KEY</code>
                    </li>
                    <li>
                      Cloudflare Email:{' '}
                      <code className="font-mono text-[11px]">CLOUDFLARE_ACCOUNT_ID</code>,{' '}
                      <code className="font-mono text-[11px]">CLOUDFLARE_API_TOKEN</code>
                    </li>
                    <li>
                      Amazon SES: <code className="font-mono text-[11px]">AWS_REGION</code>,{' '}
                      <code className="font-mono text-[11px]">AWS_ACCESS_KEY_ID</code>,{' '}
                      <code className="font-mono text-[11px]">AWS_SECRET_ACCESS_KEY</code>
                    </li>
                  </ul>
                </div>
              ) : (
                <p className="text-xs text-muted">
                  {t('emails.testSend.via', { provider: PROVIDER_NAME[provider] })}
                </p>
              )}

              {blocked && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t('emails.testSend.blocked')}
                </p>
              )}
              {error !== null && (
                <div role="alert" className="text-xs text-red-600 dark:text-red-400">
                  <p>{error.message}</p>
                  {error instanceof StudioRequestError && error.issues !== undefined && (
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {error.issues.map((issue, index) => (
                        <li key={`${issue.path}:${index}`}>
                          {issue.path !== '' && (
                            <code className="mr-1.5 font-mono">{issue.path}</code>
                          )}
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <Button
                type="submit"
                size="sm"
                variant="default"
                disabled={!canSend}
                className="gap-2"
              >
                {send.isPending ? (
                  <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
                ) : (
                  <Send size={14} strokeWidth={2} aria-hidden />
                )}
                {send.isPending ? t('emails.testSend.sending') : t('emails.testSend.send')}
              </Button>
            </form>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

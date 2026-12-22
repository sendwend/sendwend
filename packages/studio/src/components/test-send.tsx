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
import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { LoaderCircle, Send } from 'lucide-react';
import {
  type CSSProperties,
  type ComponentProps,
  type HTMLProps,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { StudioRequestError, studioGet, studioPost } from '../app/studio';
import {
  type LocalPush,
  PushServiceError,
  registerPush,
  showLocally,
  subscribe,
} from '../app/test-push';
import type { Props, TemplateChannel } from '../utils/template-content';
import { Button } from './button';
import { superellipse } from './corner-shape';
import { Input } from './input';
import { TabList } from './tabs/tab-list';
import { Textarea } from './textarea';

/** The provider names as the dev server reports them (see server/test-send.ts). */
type Provider = 'resend' | 'cloudflare' | 'ses' | 'react-email';

const PROVIDER_NAME: Record<Provider, string> = {
  resend: 'Resend',
  cloudflare: 'Cloudflare Email',
  ses: 'Amazon SES',
  'react-email': 'react.email',
};

const RECIPIENT_KEY = 'sendwend-studio-test-recipient';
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

export interface TestSendButtonProps {
  channel: TemplateChannel;
  /** The template's key, as the templates page has it. */
  templateKey: string;
  /** The props the preview shows: the editor's, or absent for the template's own `preview`. */
  props: Props | undefined;
  /** The preview shows no render of these props (invalid JSON, a refused prop): nothing to send. */
  blocked?: boolean;
  /** A push as the preview shows it, for a browser that no push service reaches. */
  push?: LocalPush | undefined;
  /** The button's words in place of "Send test" (a test run says where it really goes). */
  label?: string | undefined;
  /** `xs`: in a row of a test run's steps, smaller, its form opening in the row, not over it. */
  size?: 'sm' | 'xs';
}

/**
 * "Send test" at the top right of a template, the way react-email's preview has it: a popover that
 * says where the copy goes and sends the preview's current props there. The dev server renders the
 * template itself and sends it as the project would; the page never sees a credential.
 */
export function TestSendButton({ channel, ...props }: TestSendButtonProps) {
  switch (channel) {
    case 'email':
      return <EmailTest {...props} />;
    case 'push':
      return <PushTest {...props} />;
    case 'slack':
    case 'discord':
      return <WebhookTest channel={channel} {...props} />;
  }
}

type TestProps = Omit<TestSendButtonProps, 'channel'>;

/* ---------------------------------- Shell --------------------------------- */

/** One send of an open popover: its failure shown in place, or as a toast once closed. */
function useTestSend<T>({
  open,
  setOpen,
  send,
  onSent,
  stale,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  send: () => Promise<T>;
  onSent: (result: T) => void;
  /** The queries to read again when what the page showed no longer holds. */
  stale: readonly (readonly string[])[];
}) {
  const queryClient = useQueryClient();
  /* Whether the popover is there to show a failure; false once this template's page is left. */
  const shown = useRef(false);
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);

  return useMutation({
    /* The popover shows the reason beside the button; a toast only when it is closed. */
    meta: { inlineError: true },
    mutationFn: send,
    onSuccess: (result) => {
      setOpen(false);
      onSent(result);
    },
    onError: (failure) => {
      if (!shown.current) toast.error(failure.message);
      if (failure instanceof StudioRequestError && [409, 412].includes(failure.status)) {
        for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

interface ShellProps<T> {
  label?: string | undefined;
  size?: 'sm' | 'xs';
  title: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  mutation: UseMutationResult<T, Error, void>;
  /** Everything the send needs is there. */
  ready: boolean;
  blocked: boolean;
  children: ReactNode;
}

/**
 * The send form, wherever it is shown: a popover over a template's page, or in place of the button
 * in a test run's step (`size="xs"`). Only the shell differs; the form is the same one.
 */
function TestSendPopover<T>(props: ShellProps<T>) {
  return props.size === 'xs' ? <InlineShell {...props} /> : <PopoverShell {...props} />;
}

/** What a send asks for and says, and its Send button, with no notion of where it is shown. */
function SendForm<T>({
  size = 'sm',
  title,
  mutation,
  ready,
  blocked,
  children,
  formRef,
  formProps,
  className,
  style,
  onCancel,
}: Pick<ShellProps<T>, 'size' | 'title' | 'mutation' | 'ready' | 'blocked' | 'children'> & {
  formRef?: Ref<HTMLFormElement>;
  formProps?: HTMLProps<HTMLFormElement>;
  className: string;
  style?: CSSProperties;
  /** Given, a Cancel button beside Send. */
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const canSend = ready && !blocked && !mutation.isPending;
  const { error } = mutation;
  const send = (
    <Button
      type="submit"
      size={size}
      variant={onCancel === undefined ? 'default' : 'accent'}
      disabled={!canSend}
      className="gap-2"
    >
      {mutation.isPending ? (
        <LoaderCircle size={14} strokeWidth={2} className="animate-spin" aria-hidden />
      ) : (
        <Send size={size === 'xs' ? 12 : 14} strokeWidth={2} aria-hidden />
      )}
      {mutation.isPending ? t('emails.testSend.sending') : t('emails.testSend.send')}
    </Button>
  );
  return (
    <form
      ref={formRef}
      style={style}
      className={className}
      aria-label={title}
      {...formProps}
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) mutation.mutate();
      }}
    >
      {children}

      {blocked && (
        <p className="text-xs text-amber-700 dark:text-amber-400">{t('emails.testSend.blocked')}</p>
      )}
      {error !== null && (
        <div role="alert" className="text-xs wrap-anywhere text-red-600 dark:text-red-400">
          <p>{error.message}</p>
          {error instanceof StudioRequestError && error.issues !== undefined && (
            <ul className="mt-1 flex flex-col gap-0.5">
              {error.issues.map((issue, index) => (
                <li key={`${issue.path}:${index}`}>
                  {issue.path !== '' && <code className="mr-1.5 font-mono">{issue.path}</code>}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {onCancel === undefined ? (
        send
      ) : (
        <div className="flex justify-end gap-2">
          <Button size={size} variant="outline" onClick={onCancel}>
            {t('emails.testSend.cancel')}
          </Button>
          {send}
        </div>
      )}
    </form>
  );
}

/** In a test run's step: the form takes the button's place, and Cancel or Escape gives it back. */
function InlineShell<T>({ label, open, setOpen, mutation, ...form }: ShellProps<T>) {
  const { t } = useTranslation();
  const ref = useRef<HTMLFormElement>(null);
  /* Opened, the whole form is brought into view; it grows as what it reads comes in. */
  useEffect(() => {
    const node = ref.current;
    if (!open || node === null) return;
    const reveal = () => node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    const done = setTimeout(() => observer.disconnect(), 1500);
    return () => {
      clearTimeout(done);
      observer.disconnect();
    };
  }, [open]);

  if (!open) {
    return (
      <Button
        size="xs"
        variant="outline"
        className="max-w-full min-w-0 gap-1.5"
        title={label}
        onClick={() => {
          /* A send still on its way stays one: reset, the button would send a second copy. */
          if (!mutation.isPending) mutation.reset();
          setOpen(true);
        }}
      >
        <Send size={12} strokeWidth={2} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{label ?? t('emails.testSend.button')}</span>
      </Button>
    );
  }
  return (
    <SendForm
      {...form}
      size="xs"
      mutation={mutation}
      formRef={ref}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3"
      style={superellipse}
      formProps={{
        onKeyDown: (event) => {
          if (event.key === 'Escape') setOpen(false);
        },
      }}
      onCancel={() => setOpen(false)}
    />
  );
}

/** Over a template's page: a popover from the button, closed by a press outside or Escape. */
function PopoverShell<T>({ label, open, setOpen, mutation, ...form }: ShellProps<T>) {
  const { t } = useTranslation();
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: (next) => {
      setOpen(next);
      /* A send still on its way stays one: reset, the button would send a second copy. */
      if (next && !mutation.isPending) mutation.reset();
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

  return (
    <>
      <Button
        ref={setReference}
        size="sm"
        variant="outline"
        className="max-w-full min-w-0 gap-2"
        title={label}
        {...getReferenceProps()}
      >
        <Send size={14} strokeWidth={2} className="shrink-0" aria-hidden />
        <span className="min-w-0 truncate">{label ?? t('emails.testSend.button')}</span>
      </Button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <SendForm
              {...form}
              size="sm"
              mutation={mutation}
              formRef={setFloating}
              style={{ ...floatingStyles, ...superellipse }}
              className="z-50 flex w-96 max-w-[calc(100vw-16px)] flex-col gap-3 rounded-2xl border border-transparent bg-card p-4 shadow-lg ring-1 ring-edge outline-hidden"
              formProps={getFloatingProps() as HTMLProps<HTMLFormElement>}
            />
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-secondary">
        {label}
      </label>
      {children}
    </div>
  );
}

/** What the send does, or what it still needs. */
function Note({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rounded-lg bg-hover p-2.5 text-xs text-secondary" style={superellipse}>
      {title !== undefined && <p className="font-medium text-primary">{title}</p>}
      {children}
    </div>
  );
}

/** Names of variables or config entries, as they are written. */
function Names({ names }: { names: readonly string[] }) {
  return (
    <ul className="mt-1 flex flex-col gap-0.5">
      {names.map((name) => (
        <li key={name}>
          <code className="font-mono text-[11px] wrap-anywhere">{name}</code>
        </li>
      ))}
    </ul>
  );
}

function Loading({ error, text }: { error: Error | null; text?: string }) {
  const { t } = useTranslation();
  return error === null ? (
    <p className="text-xs text-muted">{text ?? t('emails.testSend.checking')}</p>
  ) : (
    <p role="alert" className="text-xs text-red-600 dark:text-red-400">
      {error.message}
    </p>
  );
}

/* ---------------------------------- Email --------------------------------- */

function EmailTest({ templateKey, props, blocked = false, label, size }: TestProps) {
  const { t } = useTranslation();
  const [to, setTo] = useState(() => localStorage.getItem(RECIPIENT_KEY) ?? '');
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
      localStorage.setItem(RECIPIENT_KEY, result.to);
      toast.success(
        t('emails.testSend.sent', { to: result.to, provider: PROVIDER_NAME[result.provider] })
      );
    },
  });

  return (
    <TestSendPopover
      label={label}
      size={size}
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
        size === 'xs' ? (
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
    </TestSendPopover>
  );
}

/** The other way to say where a test goes, under the one shown. */
function TextButton(props: Omit<ComponentProps<'button'>, 'type' | 'className'>) {
  return (
    <button
      type="button"
      className="self-start rounded-sm text-xs text-secondary underline decoration-edge-strong underline-offset-4 outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 disabled:pointer-events-none disabled:opacity-50 dark:focus-visible:ring-white/30"
      {...props}
    />
  );
}

/* ---------------------------- Slack and Discord ---------------------------- */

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

function WebhookTest({
  channel,
  templateKey,
  props,
  blocked = false,
  label,
  size,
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
    <TestSendPopover
      label={label}
      size={size}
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
    </TestSendPopover>
  );
}

/* ----------------------------------- Push ---------------------------------- */

type Platform = 'web' | 'ios' | 'android';

interface PushStatus {
  web: { publicKey: string; own: boolean };
  ios: { missing: string[] };
  android: { missing: string[] };
  /** Whether people can be looked up, and if not, why. */
  lookup: 'ready' | 'no_source' | 'no_devices' | 'failed';
  lookupError?: string;
}

interface FoundOwner {
  id: string;
  name?: string;
  email?: string;
  devices: { ref: string; ending: string; updatedAt?: string }[];
}

const PLATFORM_KEY = 'sendwend-studio-test-platform';
const PERSON_KEY = 'sendwend-studio-test-person';
const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const storedPlatform = (): Platform =>
  PLATFORMS.find((platform) => platform === localStorage.getItem(PLATFORM_KEY)) ?? 'web';

function PushTest({ templateKey, props, blocked = false, push, label, size }: TestProps) {
  const { t } = useTranslation();
  const id = useId();
  const [platform, setPlatform] = useState(storedPlatform);
  /* One per platform: an iPhone's token is no use to FCM. Not stored; it names a device. */
  const [tokens, setTokens] = useState<Record<Platform, string>>({ web: '', ios: '', android: '' });
  const statusKey = ['test-send-status', 'push'];

  /* Whose device: what is typed, and what was last looked up. Remembered, as an email's recipient is. */
  const [who, setWho] = useState(() => localStorage.getItem(PERSON_KEY) ?? '');
  const [asked, setAsked] = useState(who);
  const [chosen, setChosen] = useState<string | undefined>();
  const [byToken, setByToken] = useState(false);
  const [open, setOpen] = useState(false);
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () =>
      studioGet<PushStatus>('/__studio/test-send', { channel: 'push', key: templateKey }),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const lookup = status.data?.lookup;
  const byPerson = platform !== 'web' && !byToken && lookup === 'ready';
  const people = useQuery({
    queryKey: ['test-send-devices', platform, asked],
    queryFn: () =>
      studioPost<FoundOwner[]>('/__studio/test-send/devices', { who: asked, platform }),
    enabled: open && byPerson && asked !== '',
    staleTime: 0,
    retry: false,
  });
  /* The latest first, as the server orders them, and that one unless another is chosen. */
  const devices = (people.data ?? []).flatMap((owner) =>
    owner.devices.map((device) => ({ ...device, owner }))
  );
  const device = devices.find(({ ref }) => ref === chosen) ?? devices[0];
  /* Devices found for someone else than the field names now are not theirs to send to. */
  const current = who.trim() === asked;

  const post = (
    to: { platform: Platform } & (
      | { token: string; publicKey?: string }
      | { who: string; device: string }
    )
  ) =>
    studioPost<{ platform: Platform }>('/__studio/test-send/push', {
      key: templateKey,
      ...to,
      ...(props === undefined ? {} : { props }),
    });
  const mutation = useTestSend<{ platform: Platform; person?: string; local?: string }>({
    open,
    setOpen,
    stale: [statusKey, ['test-send-devices']],
    send: async () => {
      if (byPerson) {
        return {
          ...(await post({ platform, who: asked, device: device?.ref ?? '' })),
          person: asked,
        };
      }
      if (platform !== 'web') return post({ platform, token: tokens[platform].trim() });
      const publicKey = status.data?.web.publicKey ?? '';
      const registration = await registerPush();
      const attempt = async (renew: boolean) => {
        const subscription = await subscribe(registration, publicKey, renew);
        return post({ platform: 'web', token: JSON.stringify(subscription), publicKey });
      };
      const statusOf = (error: unknown) =>
        error instanceof StudioRequestError ? error.status : undefined;
      try {
        return await attempt(false).catch((error: unknown) => {
          /* The push service no longer knows this subscription: once more, with a new one. */
          if (statusOf(error) !== 410) throw error;
          return attempt(true);
        });
      } catch (error) {
        /*
         * A push service not reached, or one that will not keep a subscription, says nothing of the
         * template: the browser shows the notification itself. Anything else is an answer to show.
         */
        const unreached =
          error instanceof PushServiceError || [410, 504].includes(statusOf(error) ?? 0);
        if (push === undefined || !unreached) throw error;
        await showLocally(registration, push);
        return { platform: 'web', local: (error as Error).message };
      }
    },
    /* The platform and person it went to, not what the popover shows by now. */
    onSent: ({ platform: sentTo, person, local }) => {
      localStorage.setItem(PLATFORM_KEY, sentTo);
      if (person !== undefined) localStorage.setItem(PERSON_KEY, person);
      if (local === undefined) toast.success(t(`emails.testSend.pushed.${sentTo}`));
      else toast.warning(t('emails.testSend.shownLocally', { reason: local }));
    },
  });
  const missing = platform === 'web' ? [] : status.data?.[platform].missing;

  return (
    <TestSendPopover
      label={label}
      size={size}
      title={t('emails.testSend.pushTitle')}
      open={open}
      setOpen={setOpen}
      mutation={mutation}
      ready={
        status.data !== undefined &&
        missing?.length === 0 &&
        (byPerson
          ? current && device !== undefined && people.isSuccess && !people.isFetching
          : platform === 'web' || tokens[platform].trim() !== '')
      }
      blocked={blocked}
    >
      <TabList
        id={`${id}-platform`}
        /* A send on its way belongs to the tab it was made from, as its failure does. */
        items={PLATFORMS.map((value) => ({
          value,
          label: t(`emails.testSend.platform.${value}`),
          disabled: mutation.isPending && value !== platform,
        }))}
        value={platform}
        variant="segmented"
        size="sm"
        fill
        panel={false}
        label={t('emails.testSend.device')}
        onChange={(next) => {
          /* The tab in front can be clicked again: reset, Send would send a second copy. */
          if (mutation.isPending) return;
          setPlatform(next);
          mutation.reset();
        }}
      />
      {byPerson && (
        <>
          <Field id={`${id}-who`} label={t('emails.testSend.who')}>
            <div className="flex gap-2">
              <Input
                id={`${id}-who`}
                size="sm"
                className="min-w-0 flex-1"
                autoComplete="off"
                spellCheck={false}
                placeholder="you@example.com"
                value={who}
                onChange={(event) => setWho(event.target.value)}
                onKeyDown={(event) => {
                  /* Enter finds them; it sends only once their device is on screen. */
                  if (event.key !== 'Enter' || current) return;
                  event.preventDefault();
                  setAsked(who.trim());
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={who.trim() === '' || people.isFetching}
                onClick={() => {
                  if (current) void people.refetch();
                  else setAsked(who.trim());
                }}
              >
                {t('emails.testSend.find')}
              </Button>
            </div>
          </Field>
          {current && asked !== '' && (
            <FoundDevices
              name={`${id}-device`}
              pending={people.isPending}
              error={people.error}
              owners={people.data ?? []}
              chosen={device?.ref}
              disabled={mutation.isPending}
              platform={t(`emails.testSend.platform.${platform}`)}
              onChoose={setChosen}
            />
          )}
        </>
      )}
      {platform !== 'web' && !byPerson && status.data !== undefined && (
        <Field id={`${id}-token`} label={t('emails.testSend.token')}>
          <Textarea
            id={`${id}-token`}
            size="sm"
            rows={2}
            spellCheck={false}
            className="font-mono text-xs"
            value={tokens[platform]}
            onChange={(event) => setTokens((all) => ({ ...all, [platform]: event.target.value }))}
          />
        </Field>
      )}
      {platform !== 'web' && lookup === 'ready' && (
        <TextButton
          disabled={mutation.isPending}
          onClick={() => {
            setByToken(!byToken);
            mutation.reset();
          }}
        >
          {t(byToken ? 'emails.testSend.usePerson' : 'emails.testSend.useToken')}
        </TextButton>
      )}
      {platform !== 'web' && lookup !== undefined && lookup !== 'ready' && (
        <p className="text-xs wrap-anywhere text-muted">
          {t(`emails.testSend.lookup.${lookup}`, { reason: status.data?.lookupError ?? '' })}
        </p>
      )}
      {status.data === undefined || missing === undefined ? (
        <Loading error={status.error} />
      ) : platform === 'web' ? (
        <Note>
          <p>{t('emails.testSend.webHint')}</p>
          <p className="mt-1">
            {t(status.data.web.own ? 'emails.testSend.webOwnKey' : 'emails.testSend.webStudioKey')}
          </p>
        </Note>
      ) : missing.length > 0 ? (
        <Note title={t('emails.testSend.pushMissing')}>
          <Names names={missing} />
          <p className="mt-1">{t('emails.testSend.pushMissingHint')}</p>
        </Note>
      ) : (
        <Note>
          <p>
            {platform === 'ios' ? t('emails.testSend.iosHint') : t('emails.testSend.androidHint')}
          </p>
        </Note>
      )}
    </TestSendPopover>
  );
}

/** Who was found, and their devices on this platform to choose from. */
function FoundDevices({
  name,
  pending,
  error,
  owners,
  chosen,
  disabled,
  platform,
  onChoose,
}: {
  name: string;
  pending: boolean;
  error: Error | null;
  owners: readonly FoundOwner[];
  chosen: string | undefined;
  disabled: boolean;
  /** The platform's name, for saying there is none. */
  platform: string;
  onChoose: (ref: string) => void;
}) {
  const { t, i18n } = useTranslation();
  if (pending || error !== null)
    return <Loading error={error} text={t('emails.testSend.finding')} />;
  if (owners.length === 0) {
    return (
      <p className="text-xs text-amber-700 dark:text-amber-400">{t('emails.testSend.nobody')}</p>
    );
  }
  return (
    <fieldset disabled={disabled} className="flex flex-col gap-2">
      <legend className="sr-only">{t('emails.testSend.device')}</legend>
      {owners.map((owner) => (
        <div key={owner.id} className="flex flex-col gap-1">
          <p className="text-xs wrap-anywhere text-secondary">
            <span className="font-medium text-primary">
              {owner.name ?? owner.email ?? owner.id}
            </span>
            {owner.name !== undefined && owner.email !== undefined && ` · ${owner.email}`}
          </p>
          {owner.devices.length === 0 ? (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {t('emails.testSend.noDevices', { platform })}
            </p>
          ) : (
            owner.devices.map((device) => (
              <label
                key={device.ref}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs ring-1 ring-edge transition-colors hover:bg-hover has-checked:bg-hover has-checked:ring-edge-strong has-focus-visible:ring-3"
              >
                <input
                  type="radio"
                  name={name}
                  className="accent-primary"
                  checked={device.ref === chosen}
                  onChange={() => onChoose(device.ref)}
                />
                <span className="flex-1 font-mono">…{device.ending}</span>
                {device.updatedAt !== undefined && (
                  <span className="text-muted">
                    {t('emails.testSend.registered', {
                      date: new Date(device.updatedAt).toLocaleDateString(i18n.language),
                    })}
                  </span>
                )}
              </label>
            ))
          )}
        </div>
      ))}
      {owners.some(({ devices }) => devices.length > 0) && (
        <p className="text-xs text-muted">{t('emails.testSend.realPerson')}</p>
      )}
    </fieldset>
  );
}

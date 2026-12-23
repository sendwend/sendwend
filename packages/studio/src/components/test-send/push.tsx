import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { StudioRequestError, studioGet, studioPost } from '../../utils/studio-client';
import { PushServiceError, registerPush, showLocally, subscribe } from '../../utils/test-push';
import { Button } from '../button';
import { Input } from '../input';
import { TabList } from '../tabs/tab-list';
import { Textarea } from '../textarea';
import type { TestProps } from './index';
import { Field, Loading, Names, Note, TextButton } from './parts';
import { SendShell, useTestSend } from './shell';

/** A push's Send test: to this browser, a token pasted in, or a person's device looked up. */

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

export function PushTest({ templateKey, props, blocked = false, push, label, inline }: TestProps) {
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
  const device = devices.find(({ ref }) => ref === chosen) ?? devices.at(0);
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
    <SendShell
      label={label}
      inline={inline}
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
    </SendShell>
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

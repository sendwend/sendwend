import { useTranslation } from 'react-i18next';
import { IOS_WALLPAPER, IosBanner, wallpaperDots } from './push-preview';
import { ThumbnailStatus, ThumbnailWindow } from './thumbnail-window';

/**
 * The banner is drawn at its spec size (386pt wide) and zoomed to the card.
 * `zoom` rather than `transform`: it scales layout too, so the wrapper is as
 * tall as what it shows and the banner centres without measuring anything.
 */
const BANNER_ZOOM = 0.68;

export interface PushThumbnailProps {
  /** App identity on the banner; the project title upstream. */
  appName: string;
  /**
   * The notification: the template's `content` over its validated preview props.
   */
  title: string;
  body: string;
  /** Why there is no notification to draw: the template refused its preview props. */
  error?: string | undefined;
  /** False when the IR references a template the push registry does not register. */
  registered: boolean;
  scheme: 'light' | 'dark';
  /** Open the full preview — the button under the window. */
  onOpen: () => void;
}

/** The banner on its wallpaper, filling the box it is given. */
export function PushFace({
  appName,
  title,
  body,
  scheme,
}: Pick<PushThumbnailProps, 'appName' | 'title' | 'body' | 'scheme'>) {
  const dark = scheme === 'dark';
  return (
    <div
      className="relative flex h-full items-center"
      style={{ background: dark ? IOS_WALLPAPER.dark : IOS_WALLPAPER.light }}
    >
      {wallpaperDots('100% 0%', dark).map((layer, index) => (
        <div
          // oxlint-disable-next-line no-array-index-key -- fixed layers, never reordered
          key={index}
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={layer}
        />
      ))}
      {/* Light behind the glass, so the banner's blur has something to smear. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background: dark
            ? 'radial-gradient(circle at 20% 30%, rgba(190,242,100,0.34), transparent 45%), radial-gradient(circle at 85% 80%, rgba(74,222,128,0.22), transparent 45%)'
            : 'radial-gradient(circle at 20% 30%, rgba(163,230,53,0.38), transparent 45%), radial-gradient(circle at 85% 80%, rgba(132,204,22,0.26), transparent 45%)',
        }}
      />
      <div className="relative w-full px-[12px]" style={{ zoom: BANNER_ZOOM }}>
        <IosBanner appName={appName} title={title} body={body} dark={dark} />
      </div>
    </div>
  );
}

/**
 * A push at postage-stamp size: the iOS banner on its wallpaper, nothing else.
 * The full page draws both platforms' lock screens; at this size the phone
 * chrome would say nothing the banner does not, so only the banner is shown.
 */
export function PushThumbnail({
  appName,
  title,
  body,
  error,
  registered,
  scheme,
  onOpen,
}: PushThumbnailProps) {
  const { t } = useTranslation();
  /* A refused template draws no banner: there is no notification to show. */
  const drawn = registered && error === undefined;
  return (
    <ThumbnailWindow onOpen={registered ? onOpen : undefined}>
      {error !== undefined && registered ? (
        <ThumbnailStatus tone="error">
          <span className="whitespace-pre-line">{error}</span>
        </ThumbnailStatus>
      ) : drawn ? (
        <PushFace appName={appName} title={title} body={body} scheme={scheme} />
      ) : (
        <ThumbnailStatus>{t('emails.pushNotRegistered')}</ThumbnailStatus>
      )}
    </ThumbnailWindow>
  );
}

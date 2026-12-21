import { Camera, ChevronDown, Flashlight, Lock } from 'lucide-react';
import { type CSSProperties, type ReactNode, useState } from 'react';
import iphoneFrameUrl from '../app/assets/devices/iphone-17-pro.png';
import pixelBackUrl from '../app/assets/devices/pixel-10-pro-back.webp';
import pixelMaskUrl from '../app/assets/devices/pixel-10-pro-mask.webp';

/**
 * Push-notification preview: the two platforms' lock screens, side by side.
 *
 * Emails render themselves — the preview is an iframe around real output. A
 * push has no document of its own: what the user sees is the OS's chrome
 * around two strings, so the preview must *draw* that chrome. Both platforms
 * are shown at once because their layouts genuinely differ (iOS stacks
 * notifications at the bottom of the lock screen, Android under the clock)
 * and the copy has to survive both.
 *
 * The hardware is the vendors' own artwork, not ours: Apple's iPhone 17 Pro
 * product bezel (developer.apple.com/design/resources, PNG with a transparent
 * screen cutout the content shows through — the Dynamic Island is part of the
 * bezel) and Google's Pixel 10 Pro device frame (AOSP's device-art-resources,
 * the artwork behind Android Studio's screenshot framing: a `back` body layer
 * under the content and a screen-sized `mask` overlay painting the corner
 * bezels and the punch-hole camera over it).
 *
 * The software is drawn to the platforms' own design kits, at true scale:
 * screen content renders at the device's logical resolution (402pt / 412dp)
 * and is scaled into the frame's window, so every measurement below is the
 * spec's own number. iOS notification metrics come from the iOS 26 Figma kit
 * and a real device's notifications (see `IosBanner`); Android lock-screen metrics
 * follow Google's official Android UI Kit on Figma (leading 40dp app icon,
 * bold 14sp title with an inline "• now", 14sp content line, a circled
 * expander). Collapsed banners carry no rich image on either platform.
 */
export interface PushPreviewProps {
  /** The project's name, upstream; the banner's icon is the Sendwend mark, so nothing draws it. */
  appName: string;
  /** The notification title, as `content` returned it. */
  title: string;
  body: string;
  scheme: 'light' | 'dark';
  zoom: number;
  /** Which lock screens to draw; both by default. A sent copy shows the one it went to. */
  platforms?: readonly PushPlatform[];
}

export type PushPlatform = 'ios' | 'android';

/** The keynote clock: every device mockup shows 9:41. */
const CLOCK = '9:41';
/** Rendered device width; the frames' aspect ratios set everything else. */
const DEVICE_W = 280;

/** One frame asset's geometry: canvas size and the screen window inside it. */
interface FrameGeometry {
  w: number;
  h: number;
  screen: { x: number; y: number; w: number; h: number };
  /**
   * Corner radius of the screen window, in the artwork's pixels. The content
   * must round itself off: the window's corner arcs pass inside its bounding
   * box, and past them the artwork is transparent (the outside of the device),
   * so square content corners would poke out of the hardware.
   */
  screenRadius: number;
  /** Logical width (pt / dp): screen content renders at this and scales down. */
  logicalW: number;
}

/** Measured from the bezel PNG (alpha scan of the transparent cutout). */
const IPHONE: FrameGeometry = {
  w: 1350,
  h: 2760,
  screen: { x: 72, y: 69, w: 1206, h: 2622 },
  screenRadius: 185,
  logicalW: 402,
};
/** From the frame's layout descriptor (display size/offset, corner_radius). */
const PIXEL: FrameGeometry = {
  w: 1410,
  h: 2968,
  screen: { x: 59, y: 60, w: 1280, h: 2856 },
  screenRadius: 99,
  logicalW: 412,
};

/**
 * Apple's continuous corner — a true squircle, not the studio's subtler 1.2.
 * Falls back to plain border-radius where `corner-shape` is unsupported.
 */
const squircle = { cornerShape: 'superellipse(2)' } as CSSProperties;

/** App icon stand-in: the Sendwend mark on the brand's lime, sized by the caller. */
export function AppIcon({
  size,
  radius,
  shape,
  className,
}: {
  size: number;
  radius: number;
  shape?: CSSProperties;
  className?: string;
}) {
  return (
    <div
      aria-hidden
      className={`flex shrink-0 items-center justify-center ${className ?? ''}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        // lime-300 into lime-400, the ink is lime-950: the accent and its on-accent text
        background: 'linear-gradient(135deg,#d9f99d 0%,#bef264 45%,#a3e635 100%)',
        color: '#1a2e05',
        boxShadow: 'inset 0 0 0 0.5px rgba(26,46,5,0.18)',
        ...shape,
      }}
    >
      {/*
        The Sendwend mark, its paths copied from assets/brand/icon.svg: this file ships in the
        library build, which has no SVG loader. It draws in currentColor, the icon's ink.
      */}
      <svg
        viewBox="0 0 24 24"
        style={{ width: size * 0.7, height: size * 0.7 }}
        fill="currentColor"
      >
        <path d="M3.55322 10.7372C3.55323 10.5965 3.59026 10.4583 3.66061 10.3365C3.73095 10.2147 3.83212 10.1135 3.95396 10.0432C4.0758 9.97281 4.21401 9.93579 4.35469 9.93579C4.49537 9.93579 4.63358 9.97281 4.75541 10.0432L7.34475 11.5381C7.4666 11.6084 7.56777 11.7096 7.63811 11.8315C7.70846 11.9533 7.74548 12.0915 7.74548 12.2322V17.5784C7.74548 17.7191 7.70843 17.8573 7.63808 17.9792C7.56774 18.101 7.46657 18.2021 7.34475 18.2725C7.22289 18.3428 7.0847 18.3799 6.94402 18.3799C6.80333 18.3799 6.66511 18.3428 6.54329 18.2725L3.95395 16.7776C3.83212 16.7072 3.73094 16.606 3.6606 16.4842C3.59025 16.3624 3.55322 16.2241 3.55322 16.0835V10.7372Z" />
        <path d="M7.03662 7.40812C7.03662 7.26743 7.07367 7.12924 7.14402 7.00739C7.21436 6.88557 7.31553 6.7844 7.43735 6.71405C7.5592 6.64371 7.69739 6.60669 7.83808 6.60669C7.97877 6.60669 8.11699 6.64371 8.23881 6.71405L12.801 9.34802C12.9228 9.41837 13.024 9.51954 13.0943 9.64136C13.1646 9.76321 13.2017 9.9014 13.2017 10.0421V20.1986C13.2017 20.3393 13.1646 20.4775 13.0943 20.5994C13.024 20.7212 12.9228 20.8223 12.801 20.8927C12.6791 20.963 12.5409 21.0001 12.4002 21.0001C12.2596 21.0001 12.1213 20.963 11.9995 20.8927L10.1192 19.8071C9.99731 19.7367 9.89614 19.6356 9.8258 19.5137C9.75545 19.3919 9.71843 19.2537 9.71843 19.113V12.3395C9.71843 12.1988 9.68141 12.0606 9.61107 11.9388C9.54072 11.8169 9.43955 11.7158 9.3177 11.6454L7.43735 10.5598C7.3155 10.4895 7.21433 10.3883 7.14399 10.2664C7.07364 10.1446 7.03662 10.0064 7.03662 9.86571V7.40812Z" />
        <path d="M10.9819 3.80144C10.9819 3.66075 11.019 3.52255 11.0893 3.40071C11.1597 3.27888 11.2608 3.17771 11.3827 3.10737C11.5045 3.03703 11.6427 3 11.7834 3C11.9241 3 12.0623 3.03703 12.1841 3.10737L20.0446 7.64561C20.1665 7.71596 20.2676 7.81713 20.338 7.93898C20.4083 8.0608 20.4453 8.19902 20.4453 8.33971V15.3893C20.4453 15.53 20.4083 15.6682 20.338 15.79C20.2676 15.9119 20.1665 16.013 20.0446 16.0834L16.2531 18.2724C16.1781 18.3157 16.0931 18.3385 16.0065 18.3385C15.9199 18.3385 15.8348 18.3157 15.7599 18.2724C15.6849 18.2291 15.6226 18.1669 15.5794 18.0919C15.536 18.0169 15.5133 17.9319 15.5133 17.8453V10.3774C15.5133 10.2367 15.4762 10.0985 15.4059 9.97666C15.3356 9.85481 15.2344 9.75364 15.1125 9.6833L11.3827 7.52986C11.2608 7.45952 11.1596 7.35835 11.0893 7.2365C11.019 7.11468 10.9819 6.97646 10.9819 6.83577V3.80144Z" />
      </svg>
    </div>
  );
}

/**
 * One device: the frame artwork with the software screen composited into its
 * window. The hardware says which platform it is; `label` says it to a screen
 * reader. Children render at the device's logical resolution and are scaled to
 * fit, so their styles use real pt / dp values.
 */
function Device({
  label,
  dark,
  geometry,
  underlay,
  overlay,
  overlayPlacement = 'frame',
  screenShape,
  wallpaper,
  pattern,
  children,
}: {
  label: string;
  dark: boolean;
  geometry: FrameGeometry;
  underlay?: string;
  overlay: string;
  /** Whether the overlay artwork spans the whole frame or just the screen window. */
  overlayPlacement?: 'frame' | 'screen';
  /** Extra corner treatment for the screen content (the iPhone's squircle). */
  screenShape?: CSSProperties;
  wallpaper: string;
  /** Decoration layers over the wallpaper, under the screen's content. */
  pattern?: CSSProperties[];
  children: ReactNode;
}) {
  const scale = DEVICE_W / geometry.w;
  const screenRect: CSSProperties = {
    position: 'absolute',
    left: geometry.screen.x * scale,
    top: geometry.screen.y * scale,
    width: geometry.screen.w * scale,
    height: geometry.screen.h * scale,
  };
  const frameRect: CSSProperties = {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
  };
  /* Logical canvas: spec-true units inside, one scale() to the frame window. */
  const logicalScale = (geometry.screen.w * scale) / geometry.logicalW;
  const logicalH = (geometry.screen.h / geometry.screen.w) * geometry.logicalW;
  return (
    <div role="group" aria-label={label} className="shrink-0" style={{ width: DEVICE_W }}>
      <div
        className="relative"
        style={{
          width: DEVICE_W,
          height: Math.round(geometry.h * scale),
          filter: dark
            ? 'drop-shadow(0 20px 40px rgba(0,0,0,0.55))'
            : 'drop-shadow(0 20px 40px rgba(15,23,42,0.3))',
        }}
      >
        {underlay !== undefined && <img src={underlay} alt="" style={frameRect} />}
        <div
          style={{
            // clip, not hidden: a hidden box still scrolls when focus lands on the expander inside.
            overflow: 'clip',
            ...screenRect,
            borderRadius: geometry.screenRadius * scale,
            background: wallpaper,
            ...screenShape,
          }}
        >
          {pattern?.map((layer, index) => (
            <div
              // oxlint-disable-next-line no-array-index-key -- fixed layers, never reordered
              key={index}
              aria-hidden
              className="pointer-events-none absolute inset-0"
              style={layer}
            />
          ))}
          <div
            className="relative flex flex-col"
            style={{
              width: geometry.logicalW,
              height: logicalH,
              transform: `scale(${logicalScale})`,
              transformOrigin: 'top left',
            }}
          >
            {children}
          </div>
        </div>
        <img
          src={overlay}
          alt=""
          className="pointer-events-none"
          style={overlayPlacement === 'screen' ? screenRect : frameRect}
        />
      </div>
    </div>
  );
}

/**
 * iOS lock-screen wallpaper, cut from the brand's lime; the inspector's push thumbnail uses the
 * same one. Light runs pale to sage downward: the dark-olive clock sits on the palest part and
 * the white glass banner on the deepest, since light glass on an equally light ground disappears.
 * Dark is near-black ink with a lime aurora breaking in from the top corner.
 */
export const IOS_WALLPAPER = {
  light: [
    'radial-gradient(110% 55% at 100% 0%, rgba(217,249,157,0.55) 0%, rgba(217,249,157,0) 65%)',
    'linear-gradient(175deg,#f1f6e2 0%,#e2ebc8 45%,#bfd294 100%)',
  ].join(','),
  dark: [
    'radial-gradient(110% 55% at 100% 0%, rgba(190,242,100,0.55) 0%, rgba(132,204,22,0.16) 40%, rgba(132,204,22,0) 65%)',
    'radial-gradient(80% 40% at 0% 100%, rgba(163,230,53,0.18) 0%, rgba(163,230,53,0) 70%)',
    'linear-gradient(170deg,#18210d 0%,#0c1007 55%,#050605 100%)',
  ].join(','),
};

/** Dot ink: lime light on the dark wallpaper, an olive shade on the light one. */
const dotInk = (dark: boolean) => (dark ? 'rgba(190,242,100,0.28)' : 'rgba(63,98,18,0.2)');

const dotGrid = (ink: string, radius: number): string =>
  `radial-gradient(circle, ${ink} 0 ${radius}px, transparent ${radius + 0.5}px) 0 0 / 10px 10px`;

/**
 * A small patch of dots in the corner the wallpaper's light comes from, the workflow canvas's own
 * texture, and only there. Two layers on one 10px grid make the transition: fuller dots right in
 * the corner, finer ones beyond, and both fade out well before the clock. Screen pixels.
 */
export const wallpaperDots = (origin: string, dark: boolean): CSSProperties[] => [
  {
    background: dotGrid(dotInk(dark), 0.6),
    maskImage: `radial-gradient(circle at ${origin}, black 0%, rgba(0,0,0,0.55) 16%, rgba(0,0,0,0.18) 30%, transparent 44%)`,
  },
  {
    background: dotGrid(dotInk(dark), 1.1),
    maskImage: `radial-gradient(circle at ${origin}, black 0%, rgba(0,0,0,0.4) 12%, transparent 24%)`,
  },
];

const IOS_FACE: CSSProperties = {
  fontFamily: "-apple-system, 'SF Pro Text', system-ui, sans-serif",
};

/**
 * The banner alone, measured off an iPhone's notification list (iOS 26, 3x):
 * 14pt side margins, 14 before the 38pt icon, 11 after it and 17 at the right
 * edge, every line 18 tall, the card never under 66. SF 15 at -0.23 gives each
 * line of that list its real width, so copy wraps here where it does there. The lock screen composes it; the inspector thumbnail shows it bare.
 */
export function IosBanner({
  title,
  body,
  dark,
}: Omit<PushPreviewProps, 'zoom' | 'scheme'> & { dark: boolean }) {
  const primary = dark ? 'rgba(255,255,255,0.96)' : 'rgba(0,0,0,0.9)';
  const secondary = dark ? 'rgba(235,235,245,0.6)' : '#4D4D4D';
  return (
    <div
      className="relative mx-[14px] shrink-0 rounded-[40px] py-[12px] pr-[17px] pl-[14px]"
      style={{
        ...IOS_FACE,
        /* Liquid glass: brighter than the wallpaper, heavy blur, a specular rim. */
        background: dark ? 'rgba(110,115,135,0.34)' : 'rgba(255,255,255,0.72)',
        backdropFilter: 'blur(28px) saturate(180%)',
        WebkitBackdropFilter: 'blur(28px) saturate(180%)',
        boxShadow: dark
          ? '0 8px 32px rgba(0,0,0,0.35), inset 0 0 0 1px rgba(255,255,255,0.16)'
          : // On the pale wallpaper the glass needs its own edge: an olive hairline and a lift.
            '0 8px 28px rgba(26,46,5,0.16), 0 0 0 0.5px rgba(26,46,5,0.1), inset 0 0 0 1px rgba(255,255,255,0.7)',
        ...squircle,
      }}
    >
      <div className="flex min-h-[42px] items-center gap-[11px]">
        <AppIcon size={38} radius={12} shape={squircle} />
        <div className="min-w-0 flex-1 text-[15px] leading-[18px] tracking-[-0.23px]">
          {/* The time shares the title's line only: the body runs the card's full width under it. */}
          <div className="flex items-baseline gap-[12px]">
            <div className="min-w-0 flex-1 truncate font-semibold" style={{ color: primary }}>
              {title}
            </div>
            <span className="shrink-0 text-[13px] tracking-normal" style={{ color: secondary }}>
              now
            </span>
          </div>
          <div className="line-clamp-4" style={{ color: primary }}>
            {body}
          </div>
        </div>
      </div>
    </div>
  );
}

function IosDevice({
  appName,
  title,
  body,
  dark,
}: Omit<PushPreviewProps, 'zoom' | 'scheme'> & { dark: boolean }) {
  return (
    <Device
      label="iOS"
      dark={dark}
      geometry={IPHONE}
      overlay={iphoneFrameUrl}
      screenShape={squircle}
      wallpaper={dark ? IOS_WALLPAPER.dark : IOS_WALLPAPER.light}
      pattern={wallpaperDots('100% 0%', dark)}
    >
      <div className="relative flex min-h-0 flex-1 flex-col" style={IOS_FACE}>
        {/*
          Wallpaper glow, sitting behind the banner: frosted glass is invisible
          over a flat gradient — the blur needs detail to smear. Two soft light
          blobs give the backdrop-filter something to show.
        */}
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div
            className="absolute rounded-full"
            style={{
              left: 20,
              top: 540,
              width: 240,
              height: 240,
              background: `radial-gradient(circle, ${
                dark ? 'rgba(190,242,100,0.34)' : 'rgba(163,230,53,0.38)'
              }, transparent 65%)`,
            }}
          />
          <div
            className="absolute rounded-full"
            style={{
              right: -40,
              top: 640,
              width: 280,
              height: 280,
              background: `radial-gradient(circle, ${
                dark ? 'rgba(74,222,128,0.22)' : 'rgba(132,204,22,0.26)'
              }, transparent 65%)`,
            }}
          />
        </div>
        {/*
          Lock-screen clock, at the kit's measured offsets (Examples/
          Notifications): the 22pt medium date sits at y76 (26 tall), the
          clock's glyphs at y119 with a 73pt cap height (a ~100pt face) — a
          17pt visual gap between them.
        */}
        <div
          className="mt-[76px] shrink-0 text-center"
          style={
            dark
              ? { color: 'rgba(255,255,255,0.95)', textShadow: '0 1px 18px rgba(0,0,0,0.18)' }
              : { color: 'rgba(26,46,5,0.88)' }
          }
        >
          <div className="text-[22px] leading-[26px] font-medium">Monday, June 9</div>
          <div className="mt-[3px] text-[100px] leading-[100px] font-semibold tracking-[-2px]">
            {CLOCK}
          </div>
        </div>
        {/* Wallpaper breathes; notifications rise from the bottom on iOS. */}
        <div className="min-h-0 flex-1" />
        <IosBanner appName={appName} title={title} body={body} dark={dark} />
        {/* Flashlight / camera (50pt), and the home indicator. */}
        <div className="mt-[24px] mb-[12px] flex shrink-0 items-center justify-between px-[52px]">
          {[Flashlight, Camera].map((Icon, index) => (
            <span
              key={index}
              className="flex size-[50px] items-center justify-center rounded-full backdrop-blur-md"
              style={{ background: 'rgba(20,20,24,0.34)', color: 'rgba(255,255,255,0.92)' }}
            >
              <Icon size={22} strokeWidth={2} aria-hidden />
            </span>
          ))}
        </div>
        <div
          className="mx-auto mb-[9px] h-[5px] w-[148px] shrink-0 rounded-full"
          style={{ background: 'rgba(255,255,255,0.9)' }}
        />
      </div>
    </Device>
  );
}

function AndroidDevice({
  title,
  body,
  dark,
}: Omit<PushPreviewProps, 'zoom' | 'scheme'> & { dark: boolean }) {
  const face: CSSProperties = { fontFamily: "Roboto, 'Google Sans', system-ui, sans-serif" };
  const primary = dark ? 'rgba(255,255,255,0.95)' : 'rgba(27,27,31,0.95)';
  const secondary = dark ? 'rgba(255,255,255,0.65)' : 'rgba(68,71,78,0.8)';
  /* Material You: the clock picks up the wallpaper's tone, dark on light. */
  const clockColor = dark ? 'rgba(236,252,203,0.95)' : 'rgba(26,46,5,0.9)';
  /* The expander works, as on the device: open shows the whole title and body. */
  const [expanded, setExpanded] = useState(false);
  return (
    <Device
      label="Android"
      dark={dark}
      geometry={PIXEL}
      underlay={pixelBackUrl}
      overlay={pixelMaskUrl}
      overlayPlacement="screen"
      wallpaper={
        dark
          ? 'radial-gradient(100% 50% at 0% 0%, rgba(190,242,100,0.22) 0%, rgba(190,242,100,0) 70%), linear-gradient(170deg,#1a2410 0%,#10150b 58%,#080a06 100%)'
          : 'radial-gradient(100% 50% at 0% 0%, rgba(217,249,157,0.5) 0%, rgba(217,249,157,0) 70%), linear-gradient(170deg,#e4ecd2 0%,#eef4de 55%,#f5f9ea 100%)'
      }
      pattern={wallpaperDots('0% 0%', dark)}
    >
      <div className="flex min-h-0 flex-1 flex-col" style={face}>
        {/* Lock-screen clock: date over the clock, per the kit's templates. */}
        <div className="mt-[88px] shrink-0 text-center" style={{ color: clockColor }}>
          <div className="text-[16px] leading-[22px] font-medium">Mon, Jun 9</div>
          <div className="text-[64px] leading-[1.1] font-normal">{CLOCK}</div>
        </div>
        {/*
          Lock-screen notification, to Google's Android UI Kit: a full-width
          card with 12dp margins, a leading 40dp app icon, a bold 14sp title
          with the "• now" inline, a 14sp content line, then the circled
          expander. App name never appears — the icon is the identity,
          exactly as on the real lock screen.
        */}
        <div
          className="mx-[12px] mt-[28px] shrink-0 rounded-[16px] p-[12px] backdrop-blur-md"
          style={{
            /* A step lighter than the wallpaper's darkest stop, so the card reads at night. */
            background: dark ? 'rgba(64,68,76,0.78)' : 'rgba(255,255,255,0.92)',
            boxShadow: dark
              ? '0 4px 16px rgba(0,0,0,0.3), inset 0 0 0 1px rgba(255,255,255,0.08)'
              : '0 4px 16px rgba(0,0,0,0.12)',
          }}
        >
          <div className={`flex gap-[12px] ${expanded ? 'items-start' : 'items-center'}`}>
            <AppIcon size={40} radius={12} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-[6px]">
                <span
                  className={`min-w-0 text-[14px] leading-[20px] font-bold ${expanded ? '' : 'truncate'}`}
                  style={{ color: primary }}
                >
                  {title}
                </span>
                <span className="shrink-0 text-[14px] leading-[20px]" style={{ color: secondary }}>
                  • now
                </span>
              </div>
              <div
                className={`text-[14px] leading-[20px] ${expanded ? 'mt-[2px]' : 'line-clamp-2'}`}
                style={{ color: primary }}
              >
                {body}
              </div>
            </div>
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={expanded ? 'Collapse notification' : 'Expand notification'}
              onClick={() => setExpanded((open) => !open)}
              className="flex size-[28px] shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
              style={{
                background: dark ? 'rgba(255,255,255,0.12)' : 'rgba(27,27,31,0.08)',
                color: secondary,
              }}
            >
              <ChevronDown
                size={16}
                strokeWidth={2.5}
                aria-hidden
                className="transition-transform duration-200"
                style={{ transform: expanded ? 'rotate(180deg)' : undefined }}
              />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1" />
        {/* The lock glyph above the gesture area. */}
        <div
          className="mb-[18px] flex shrink-0 justify-center"
          style={{ color: dark ? 'rgba(255,255,255,0.85)' : 'rgba(28,44,40,0.8)' }}
        >
          <Lock size={18} strokeWidth={2.5} aria-hidden />
        </div>
      </div>
    </Device>
  );
}

export function PushPreview({
  appName,
  title,
  body,
  scheme,
  zoom,
  platforms = ['ios', 'android'],
}: PushPreviewProps) {
  const dark = scheme === 'dark';
  return (
    <div
      className="flex flex-wrap items-start justify-center gap-12"
      style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
    >
      {platforms.includes('ios') && (
        <IosDevice appName={appName} title={title} body={body} dark={dark} />
      )}
      {platforms.includes('android') && (
        <AndroidDevice appName={appName} title={title} body={body} dark={dark} />
      )}
    </div>
  );
}

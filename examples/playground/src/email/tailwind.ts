import { type TailwindConfig, pixelBasedPreset } from '@react-email/components';

/**
 * The one Tailwind config every email renders with (through `Shell` in
 * layout.tsx). `pixelBasedPreset` turns Tailwind's rem scale into px — email
 * clients disagree about the root font size, px they all honour. Sendwend's
 * brand colours live here, so templates say `text-ink`, never a hex value.
 */
export const tailwindConfig: TailwindConfig = {
  presets: [pixelBasedPreset],
  theme: {
    extend: {
      colors: {
        /** The button, its edge and the text on it: the Studio's accent. */
        lime: '#bef264',
        'lime-edge': '#a3e635',
        'on-lime': '#1a2e05',
        /** Headings, inline emphasis. */
        ink: '#18181b',
        /** Body copy. */
        body: '#3f3f46',
        /** Fine print, the header's note. */
        muted: '#71717a',
        /** The footer. */
        faint: '#a1a1aa',
        link: '#4d7c0f',
        /** The card's border, and the page behind it. */
        line: '#e4e4e7',
        page: '#f4f4f5',
      },
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"Segoe UI"',
          'Roboto',
          'Helvetica',
          'Arial',
          '"PingFang SC"',
          '"Microsoft YaHei"',
          'sans-serif',
        ],
      },
    },
  },
};

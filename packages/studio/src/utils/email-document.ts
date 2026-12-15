/**
 * Emails without dark styles are authored light, and a mail client that forces dark recolors
 * them. This approximates it: invert the document, re-invert imagery. The white background
 * matters: email bodies are often transparent, and the white behind them is the iframe
 * element's own, where the filter cannot reach.
 */
const DARK_SIMULATION =
  '<style>html{background:#fff;filter:invert(0.92) hue-rotate(180deg)}img,video{filter:invert(1) hue-rotate(180deg)}</style>';

const SCHEME_QUERY = /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi;

/**
 * A rendered email as a client in `scheme` shows it. A frame answers `prefers-color-scheme` with
 * the viewer's own setting, not the preview's, so the email's queries are replaced by ones that
 * always or never hold: its dark styles show in the dark preview and only there. An email that
 * has none is recolored instead, as clients that force dark do.
 */
export function emailDocument(html: string, scheme: 'light' | 'dark'): string {
  let hasDark = false;
  const settled = html.replace(SCHEME_QUERY, (_, asked: string) => {
    if (asked.toLowerCase() === 'dark') hasDark = true;
    return asked.toLowerCase() === scheme ? '(min-width:0px)' : '(max-width:0px)';
  });
  const simulated = scheme === 'dark' && !hasDark;
  /* Canvas and default text color too, which a `color-scheme` meta takes from the viewer. */
  const used = simulated ? 'light' : scheme;
  return `${settled}<style>:root{color-scheme:${used}}</style>${simulated ? DARK_SIMULATION : ''}`;
}

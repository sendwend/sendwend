import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

/*
 * The frame is sized to its document and never scrolls itself — the page is
 * the one scroller. Without this a document whose real height has a
 * fractional part overflows the integer height we set by a fraction of a
 * pixel, which is nothing at all with overlay scrollbars and a permanent bar
 * for anyone whose OS always shows them. The thumbnail carries the same line
 * for the same reason.
 */
const NO_SCROLL = '<style>html,body{overflow:hidden}</style>';

/** The frame opens on about:blank, which is complete before the email is there. */
const isParsed = (doc: Document | null | undefined): doc is Document =>
  doc?.URL === 'about:srcdoc' && doc.readyState !== 'loading';

/**
 * A rendered email in a frame as tall as its document, so long emails scroll in the page — which
 * can pad past the floating toolbar; an iframe scrolling internally cannot.
 *
 * Measured as soon as the document is parsed: `load` waits for every image, and a slow logo held
 * the frame at its minimum height until it arrived. Until that first measure the frame is
 * invisible, so it never shows at a height that is not the email's. Measured again on `load`
 * (images without a size) and when the width changes (the device toggle). The document itself is
 * not observed: one sized to its viewport would grow with every height set.
 *
 * Only the first document is loaded. A later one (other props, the dark toggle) takes the place of
 * the one shown and is measured before the browser paints: a load per keystroke blanked the email
 * each time.
 */
export function EmailFrame({
  title,
  html,
  className,
  style,
}: {
  title: string;
  html: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  /* What the frame loads, and what it shows now. */
  const [source, setSource] = useState(html);
  const shown = useRef(html);

  const measure = useCallback(() => {
    const frame = ref.current;
    const root = frame?.contentDocument?.documentElement;
    if (frame === null || root === undefined) return;
    /* getBoundingClientRect keeps the fraction scrollHeight rounds off; ceil it. */
    const content = Math.ceil(root.getBoundingClientRect().height);
    /* The frame's own border is outside the document. */
    if (content > 0) setHeight(content + frame.offsetHeight - frame.clientHeight);
  }, []);

  useLayoutEffect(() => {
    if (html === shown.current) return;
    shown.current = html;
    const doc = ref.current?.contentDocument;
    if (!isParsed(doc)) {
      setSource(html);
      return;
    }
    const next = new DOMParser().parseFromString(`${html}${NO_SCROLL}`, 'text/html');
    doc.replaceChild(doc.adoptNode(next.documentElement), doc.documentElement);
    measure();
    /* The frame's own `load` does not fire for these: an image still on its way has no height yet. */
    for (const image of doc.images) {
      if (image.complete) continue;
      image.addEventListener('load', measure);
      image.addEventListener('error', measure);
    }
  }, [html, measure]);

  /* A loading document: look each frame until it is parsed. `load` still measures if none comes. */
  useEffect(() => {
    let request = 0;
    const look = () => {
      const doc = ref.current?.contentDocument;
      if (isParsed(doc)) measure();
      else request = requestAnimationFrame(look);
    };
    request = requestAnimationFrame(look);
    return () => cancelAnimationFrame(request);
  }, [source, measure]);

  useEffect(() => {
    const frame = ref.current;
    if (frame === null) return;
    let width = frame.clientWidth;
    const observer = new ResizeObserver(() => {
      if (frame.clientWidth === width) return;
      width = frame.clientWidth;
      measure();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={`${source}${NO_SCROLL}`}
      /*
       * Same-origin so the document's height is readable; no allow-scripts, so
       * nothing in the email runs — a script in a template would otherwise run
       * as the studio page and could read /__studio/stats. Same as the thumbnail.
       */
      sandbox="allow-same-origin"
      onLoad={measure}
      className={className}
      style={{
        ...style,
        height,
        visibility: height === undefined ? 'hidden' : undefined,
      }}
    />
  );
}

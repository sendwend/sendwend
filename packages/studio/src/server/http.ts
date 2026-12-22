import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * What every `/__studio` endpoint shares: reading a request's body, answering JSON, and refusing a
 * request another website could have caused.
 */

/** A refusal with the HTTP status it is answered with. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** The request's body as text; past `limit` characters it is refused with a 413. */
export function readBody(req: IncomingMessage, limit = 1_000_000): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > limit) reject(new RequestError(413, 'the body is too large'));
    });
    req.on('end', () => resolveBody(body));
    req.on('error', reject);
  });
}

/** Answer `body` as JSON, never cached: every answer reads the project or the network as it is now. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

/** The message of anything thrown. */
export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `Sec-Fetch-Site` values no other site can produce: our own page, or a direct navigation. */
const OWN_FETCH_SITES = new Set(['same-origin', 'none']);

function headerValue(raw: string | string[] | undefined): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value === '' ? undefined : value;
}

/**
 * Refuse any request another website could have caused, and say why.
 *
 * The node endpoint reads the developer's source files to answer, so a page
 * they merely *visit* should not be able to probe it. Vite's CORS handling
 * decides who may read a response; this decides whether the request is served
 * at all.
 *
 *   - `Sec-Fetch-Site` is attached by the browser and cannot be set from
 *     script, so anything but `same-origin` (our page) or `none` (the address
 *     bar) is a request some other page caused — including `same-site`, which
 *     covers another port on localhost.
 *   - `Origin` covers clients that send no fetch metadata: present and not our
 *     own host means cross-origin. Absent is allowed on purpose — a same-origin
 *     GET and a terminal `curl` both have no Origin at all, and a cross-origin
 *     browser request always has one.
 */
export function studioRequestRejection(req: Pick<IncomingMessage, 'headers'>): string | undefined {
  const site = headerValue(req.headers['sec-fetch-site']);
  if (site !== undefined && !OWN_FETCH_SITES.has(site)) {
    return `refused: sec-fetch-site is '${site}', so another site caused this request`;
  }
  const origin = headerValue(req.headers.origin);
  if (origin !== undefined) {
    const host = headerValue(req.headers.host);
    let originHost: string | undefined;
    try {
      originHost = new URL(origin).host;
    } catch {
      /* Opaque origins ('null' from a sandboxed frame or file://) never match. */
      originHost = undefined;
    }
    if (host === undefined || originHost?.toLowerCase() !== host.toLowerCase()) {
      return `refused: cross-origin request from ${origin}`;
    }
  }
  return undefined;
}

/**
 * Answer a request that is not one of `methods`, or that another site caused, with its refusal.
 * True when it was refused, and the handler has nothing more to do.
 */
export function refused(
  req: IncomingMessage,
  res: ServerResponse,
  methods: readonly string[],
  wrongMethod: string
): boolean {
  if (!methods.includes(req.method ?? '')) {
    res.setHeader('allow', methods.join(', '));
    sendJson(res, 405, { error: wrongMethod });
    return true;
  }
  const rejection = studioRequestRejection(req);
  if (rejection !== undefined) {
    sendJson(res, 403, { error: rejection });
    return true;
  }
  return false;
}

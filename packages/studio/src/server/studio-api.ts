import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import type { Plugin } from 'vite';
import type { DomainAuth } from '../config';
import { checkDomain, isDomain } from './domain-auth';
import { isInsideProject } from './fs-access';
import { messageOf, refused, sendJson } from './http';

const READ = ['GET', 'HEAD'];

/** How long a domain's DNS answer is reused. */
const DOMAIN_AUTH_TTL_MS = 5 * 60_000;

/**
 * The studio's dev-server API — read-only. The studio views source and never
 * writes it: edits happen in the editor, and Vite's watcher and HMR bring them
 * to the page. (The test send, `/__studio/test-send`, is its own plugin: it
 * sends a copy to an inbox and writes nothing either.) Two endpoints: one resolves a node's captured position to a line on
 * disk for display, the other reads a sending domain's SPF, DKIM and DMARC; everything else under `/__studio` answers 404, so the
 * write routes earlier versions served (`/__studio/envelope`,
 * `/__studio/addresses`, POST `/__studio/node`) are gone rather than hidden.
 */
export function studioApiPlugin(cwd: string): Plugin {
  return {
    name: 'sendwend-studio:studio-api',
    configureServer(server) {
      /*
       * The client sends the position the DSL captured (NodeMetaIR.loc). The
       * project is evaluated on the server with source maps enabled, so that
       * is already a line on disk; this checks the path stays inside the
       * project and answers it relative to it. Navigation only: the panel
       * shows the row when this answers and leaves it out when it does not.
       */
      server.middlewares.use('/__studio/node', (req, res) => {
        if (refused(req, res, READ, 'the studio is read-only: GET only')) return;
        const params = new URL(req.url ?? '/', 'http://internal').searchParams;
        const found = sourcePosition(cwd, params.get('file') ?? '', Number(params.get('line')));
        if ('error' in found) {
          sendJson(res, 422, { error: found.error });
          return;
        }
        sendJson(res, 200, { file: relative(cwd, found.file), line: found.line });
      });

      /*
       * SPF, DKIM and DMARC of a domain the templates send from, for Home's Deliverability
       * section. A DNS read, nothing else; answers are kept a few minutes so every visit to Home
       * does not ask again.
       */
      const domainAuth = new Map<string, { at: number; answer: Promise<DomainAuth> }>();
      server.middlewares.use('/__studio/domain-auth', (req, res) => {
        if (refused(req, res, READ, 'the studio is read-only: GET only')) return;
        const domain = (
          new URL(req.url ?? '/', 'http://internal').searchParams.get('domain') ?? ''
        ).toLowerCase();
        if (!isDomain(domain)) {
          sendJson(res, 422, { error: `'${domain}' is not a domain` });
          return;
        }
        let cached = domainAuth.get(domain);
        if (cached === undefined || Date.now() - cached.at > DOMAIN_AUTH_TTL_MS) {
          cached = { at: Date.now(), answer: checkDomain(domain) };
          domainAuth.set(domain, cached);
        }
        const { answer } = cached;
        void (async () => {
          try {
            sendJson(res, 200, await answer);
          } catch (error) {
            domainAuth.delete(domain);
            sendJson(res, 502, { error: messageOf(error) });
          }
        })();
      });

      /* Registered after the routes above, so it only sees what none of them took. */
      server.middlewares.use('/__studio', (_req, res) => {
        sendJson(res, 404, { error: 'no such studio endpoint' });
      });
    },
  };
}

type Located = { file: string; line: number } | { error: string };

/**
 * Check a captured position before answering with it.
 *
 * The path is validated against cwd before anything is touched: it arrives
 * from the browser, and an endpoint that follows an arbitrary path is a
 * read-anywhere endpoint.
 */
function sourcePosition(cwd: string, rawFile: string, line: number): Located {
  let path = rawFile;
  try {
    if (/^https?:\/\//.test(path)) path = new URL(path).pathname;
    const fsPrefix = '/@fs';
    if (path.startsWith(fsPrefix)) path = path.slice(fsPrefix.length);
    path = resolve(cwd, decodeURIComponent(path));
  } catch {
    return { error: 'invalid source file path' };
  }

  if (!isInsideProject(cwd, path)) return { error: 'source file is outside the project' };
  if (!existsSync(path)) return { error: `no such source file: ${path}` };
  if (!Number.isInteger(line) || line < 1) return { error: 'expected a line number' };
  return { file: path, line };
}

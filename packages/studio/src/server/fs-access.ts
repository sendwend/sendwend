import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { normalizePath, searchForWorkspaceRoot } from 'vite';

/**
 * What of the disk the studio's page may reach: the paths a request names are kept inside the
 * project, and Vite's `server.fs` allows only what the page imports and denies credentials.
 */

/** The two `node:path` functions containment needs, so the suite can hand in `path.win32`. */
interface PathOps {
  isAbsolute: (path: string) => boolean;
  relative: (from: string, to: string) => string;
}

/**
 * Is `candidate` `root` itself or something below it?
 *
 * Asked through `relative`, never a string prefix. A prefix test needs a
 * trailing separator (or `/proj-evil` passes for `/proj`), and the separator it
 * appends is the wrong one on Windows, where `resolve()` returns `C:\proj\…`:
 * that mismatch failed every path on Windows, which is how the whole
 * /__studio/node surface came to answer "outside the project" there.
 */
export function isInsideDir(
  root: string,
  candidate: string,
  ops: PathOps = { isAbsolute, relative }
): boolean {
  const rel = ops.relative(root, candidate);
  if (rel === '') return true;
  /* An absolute answer means there is no way down from root — another drive. */
  if (ops.isAbsolute(rel)) return false;
  /* Segment-wise, so a file legitimately named '..rc' is not read as an escape. */
  return rel.split(/[/\\]/)[0] !== '..';
}

/**
 * Keep a path that arrived from the browser inside the project.
 *
 * The scope is `cwd` — the project the studio was started in — and not the
 * workspace root `searchForWorkspaceRoot` walks up to: in a monorepo that root
 * is the whole repo, so a studio started in `apps/marketing` accepted
 * `file=../../packages/billing/src/rates.ts` and read it.
 */
export function isInsideProject(cwd: string, candidate: string): boolean {
  const root = resolve(cwd);
  const path = resolve(candidate);
  if (!isInsideDir(root, path)) return false;
  /*
   * Then again on the real paths: a symlink inside the project may point
   * anywhere, and the check above only ever sees the link's own path. A path
   * that does not exist has nothing to resolve — the caller reports that.
   */
  if (!existsSync(path)) return true;
  return isInsideDir(realpathSync(root), realpathSync(path));
}

/** Vite's own `server.fs.deny` default; setting the option replaces it, so it is spelled out. */
const VITE_DEFAULT_DENY = ['.env', '.env.*', '*.{crt,pem}', '**/.git/**'];

/**
 * What `server.fs.deny` refuses whatever the project: Vite's default, plus the credentials a
 * journey project keeps beside its code. `fs.allow` spans the project and its linked workspace
 * packages (see {@link studioFsAllow}), so without these
 * `/@fs/<path>/.dev.vars` (local Worker secrets), an APNs `.p8` or a Firebase service account would
 * be one request away for any page that can reach the port. The same goes for what sits beside
 * any project: registry and network tokens (`.npmrc`, `.netrc`), direnv's `.envrc` (which
 * `.env.*` does not match), key stores, and the Worker's `cloudflare.config.ts` with its
 * variables (and a leftover Wrangler config).
 */
export const STUDIO_FS_DENY: readonly string[] = [
  ...VITE_DEFAULT_DENY,
  '**/.dev.vars*',
  '**/.secrets.*',
  '**/.envrc',
  '**/.npmrc',
  '**/.netrc',
  '**/cloudflare.config.ts',
  '**/.cloudflare/**',
  '**/wrangler.{toml,json,jsonc}',
  '**/workflow.stats.{ts,tsx,js,mjs}',
  '**/*.p8',
  '**/*.plist',
  '**/google-services.json',
  '**/*.pfx',
  '**/*.p12',
  '**/*.jks',
  '**/*.keystore',
  '**/*.pem',
  '**/*.key',
];

/**
 * `server.fs.deny` patterns for files the page must never be served.
 *
 * `fs.allow` covers the project so the browser can import the template
 * registries, which also made `GET /@fs/<cwd>/workflow.stats.ts`
 * answer with the stats source — a file the README calls server-only, and the
 * one place a connection string is likely to be written as a literal. The
 * browser never imports the config or the stats file (the virtual module
 * imports the registries by their own paths; a registry written inline in the
 * config is refused for this reason), so both are denied outright.
 *
 * Patterns go through picomatch, so the path is spelled literally: its glob
 * characters escaped, slashes normalized the way Vite normalizes the file it
 * checks. A symlinked file is denied under both of its names.
 */
export function projectFileDeny(paths: readonly (string | undefined)[]): string[] {
  const deny = new Set<string>();
  for (const path of paths) {
    if (path === undefined) continue;
    const literal = resolve(path);
    deny.add(normalizePath(literal));
    if (existsSync(literal)) deny.add(normalizePath(realpathSync(literal)));
  }
  return [...deny].map((path) => path.replace(/[\\*?[\]{}()!+@]/g, '\\$&'));
}

/** Whether `path` lies inside some `node_modules` directory (a store entry, not a workspace link). */
function inNodeModules(path: string): boolean {
  return path.split(sep).includes('node_modules');
}

/**
 * Real paths of the workspace packages `dir` links in through `node_modules` (pnpm's
 * `workspace:` dependencies, npm/yarn workspaces), followed transitively. A link that resolves
 * into a `node_modules` directory is a store entry, covered by the store's own allow entry.
 */
function linkedWorkspacePackages(dir: string, found = new Set<string>()): Set<string> {
  const modules = join(dir, 'node_modules');
  let names: string[];
  try {
    names = readdirSync(modules);
  } catch {
    return found;
  }
  const entries = names.flatMap((name) => {
    if (!name.startsWith('@')) return [join(modules, name)];
    try {
      return readdirSync(join(modules, name)).map((child) => join(modules, name, child));
    } catch {
      return [];
    }
  });
  for (const entry of entries) {
    let real: string;
    try {
      if (!lstatSync(entry).isSymbolicLink()) continue;
      real = realpathSync(entry);
    } catch {
      continue; // a dangling link
    }
    if (inNodeModules(real) || found.has(real)) continue;
    found.add(real);
    linkedWorkspacePackages(real, found);
  }
  return found;
}

/**
 * `server.fs.allow` for the studio: only what the page actually imports.
 *
 * - the studio package itself (the app source, its css and fonts);
 * - the consuming project: the directory the studio is started from, and the config's own
 *   directory when `--config` points outside it (the registries the browser imports live there);
 * - the workspace packages those link in (a template importing `@acme/contract` from a sibling
 *   workspace package), followed transitively;
 * - the `node_modules` of each workspace root involved: under pnpm every dependency's real path is
 *   in the virtual store `node_modules/.pnpm` beside the workspace root rather than below the app,
 *   and with npm/yarn or a hoisted pnpm layout they are directly in `node_modules`.
 *
 * Nothing else in the workspace: a sibling app's source and secrets are not one `/@fs/` request
 * away. The deny list still applies inside every one of these.
 */
export function studioFsAllow(options: {
  cwd: string;
  configPath: string;
  packageRoot: string;
  appRoot: string;
}): string[] {
  const { cwd, configPath, packageRoot, appRoot } = options;
  const projectDirs = [cwd, dirname(configPath)];
  const allow = new Set<string>([packageRoot, appRoot, ...projectDirs]);
  for (const dir of [...projectDirs, packageRoot]) {
    for (const linked of linkedWorkspacePackages(dir)) allow.add(linked);
    allow.add(join(searchForWorkspaceRoot(dir), 'node_modules'));
  }
  return [...allow];
}

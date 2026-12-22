import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type ViteDevServer, createServer } from 'vite';
import svgr from 'vite-plugin-svgr';
import { STUDIO_FS_DENY, projectFileDeny, studioFsAllow } from './server/fs-access';
import { studioRequestRejection } from './server/http';
import { projectPlugin } from './server/project-plugin';
import { activeStatsLoader, resolveBuiltinStats } from './server/stats-source';
import { studioApiPlugin } from './server/studio-api';
import { testSendPlugin } from './server/test-send';

export {
  STUDIO_FS_DENY,
  isInsideDir,
  isInsideProject,
  projectFileDeny,
  studioFsAllow,
} from './server/fs-access';
export { studioRequestRejection } from './server/http';
export { projectPlugin } from './server/project-plugin';
export { type BuiltinStatsOptions, resolveBuiltinStats } from './server/stats-source';
export { studioApiPlugin } from './server/studio-api';

/**
 * The studio dev server.
 *
 * Rather than shipping a prebuilt SPA and a JSON API, the CLI runs Vite over
 * the app source with the project injected as a virtual module: compiled on
 * the server, the template registries imported by the browser from their own
 * modules. Vite serves our app and the user's react-email components as one
 * graph — HMR on every one of them for free, and email previews render with
 * exactly the component code on disk.
 */

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));

/** `src/app` when running from source in the monorepo, the published copy otherwise. */
function resolveAppRoot(): string {
  const candidates = [resolve(packageRoot, 'src/app'), resolve(packageRoot, '../src/app')];
  const found = candidates.find((path) => existsSync(resolve(path, 'index.html')));
  if (!found) throw new Error('sendwend: could not locate the app root');
  return found;
}

const CONFIG_CANDIDATES = [
  'workflow.config.ts',
  'workflow.config.tsx',
  'workflow.config.js',
  'workflow.config.mjs',
];

/**
 * The project file — `export default defineConfig({...})` from
 * `sendwend`. Required: it is the only place the studio reads
 * definitions from.
 */
export function findConfig(cwd: string, explicit?: string): string {
  if (explicit !== undefined) {
    const path = resolve(cwd, explicit);
    if (!existsSync(path)) throw new Error(`sendwend: config not found at ${path}`);
    return path;
  }
  const found = CONFIG_CANDIDATES.map((name) => resolve(cwd, name)).find((path) =>
    existsSync(path)
  );
  if (found === undefined) {
    throw new Error(
      `sendwend: no workflow.config.ts in ${cwd}.\n` +
        `Export defineConfig({ workflows, templates }) from 'sendwend' there, or pass --config <path>.`
    );
  }
  return found;
}

const STATS_CANDIDATES = ['workflow.stats.ts', 'workflow.stats.tsx', 'workflow.stats.js'];

/**
 * The studio's optional stats source, apart from the project: an explicit
 * path must exist; otherwise `workflow.stats.ts` beside the config, if any.
 */
export function findStats(cwd: string, explicit?: string): string | undefined {
  if (explicit !== undefined) {
    const path = resolve(cwd, explicit);
    if (!existsSync(path)) throw new Error(`sendwend: stats source not found at ${path}`);
    return path;
  }
  return STATS_CANDIDATES.map((name) => resolve(cwd, name)).find((path) => existsSync(path));
}

export interface StartOptions {
  cwd?: string;
  config?: string;
  /** The studio's stats source (default ./workflow.stats.ts beside config, if present). */
  stats?: string;
  /** Built-in Postgres stats connection string (used when no `workflow.stats.ts` is present). */
  databaseUrl?: string;
  /** Path to `cloudflare.config.ts`, whose Hyperdrive `dev.connectionString` feeds built-in stats. */
  cloudflareConfig?: string;
  /** Runtime mode for built-in stats timeScale (`development` for `--cf-config`, `production` otherwise). */
  environment?: string;
  /** IANA time zone for built-in stats day bucketing. */
  timeZone?: string;
  /** Keep built-in stats' connections open and touched while the Studio runs (`--keep-warm`). */
  keepWarm?: boolean;
  port?: number;
  open?: boolean;
}

export async function startStudio(options: StartOptions = {}): Promise<ViteDevServer> {
  const cwd = options.cwd ?? process.cwd();
  // The config is required (findConfig throws); the stats source is optional.
  // The resolved path is what the plugin loads — resolving again from cwd
  // inside it is what once made --config point at a file it does not name.
  const configPath = findConfig(cwd, options.config);
  const statsPath =
    options.stats !== undefined ? findStats(cwd, options.stats) : findStats(dirname(configPath));
  const builtinStats =
    statsPath === undefined ? await resolveBuiltinStats(cwd, options) : undefined;
  const appRoot = resolveAppRoot();

  const server = await createServer({
    root: appRoot,
    configFile: false,
    envDir: false,
    plugins: [
      react(),
      svgr(),
      tailwindcss(),
      projectPlugin(configPath, statsPath, builtinStats, [cwd, dirname(configPath)]),
      /* Before the studio API: its catch-all answers 404 for every other /__studio path. */
      testSendPlugin({
        cwd,
        configPath,
        rejection: studioRequestRejection,
        stats: activeStatsLoader(configPath, statsPath, builtinStats),
      }),
      studioApiPlugin(cwd),
    ],
    server: {
      port: options.port ?? 4321,
      open: options.open ?? false,
      fs: {
        allow: studioFsAllow({ cwd, configPath, packageRoot, appRoot }),
        deny: [...STUDIO_FS_DENY, ...projectFileDeny([configPath, statsPath])],
      },
      // The studio is its own origin and calls no one else's; no page elsewhere may read it
      cors: false,
    },
    // The app and the user's project each have their own react; one copy only. One
    // sendwend too: the preview's <EmailProvider> and the project's layout calling
    // useEmailContext() must share the context object
    resolve: { dedupe: ['react', 'react-dom', 'sendwend'] },
    /*
     * @react-email/render imports react-dom/server lazily, so the dep scan never
     * sees it: the first email preview made Vite discover it, re-optimize and
     * change the deps hash under a page that still held the old one — the
     * preview then failed with "Failed to fetch dynamically imported module"
     * (a 504 Outdated Optimize Dep) until a reload. Bundling both up front
     * keeps the hash stable from the first request. The project's config is
     * scanned too (never served — only crawled), so its templates'
     * dependencies (@react-email/components, zod, …) are bundled before the
     * first preview rather than discovered by it.
     */
    optimizeDeps: {
      entries: ['index.html', configPath],
      include: ['@react-email/render', 'react-dom/server'],
    },
  });

  await server.listen();
  return server;
}

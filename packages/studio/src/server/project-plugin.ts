import { dirname, resolve } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import type { DeliverabilityReport } from '../config';
import { RequestError, messageOf, readBody, refused, sendJson } from './http';
import {
  STATS_METHODS,
  type StatsMethod,
  loadSnapshot,
  ssrModulesOf,
  virtualModule,
} from './project';
import { addFeedback } from './provider-feedback';
import { type BuiltinStatsOptions, activeStatsLoader } from './stats-source';
import { readProjectEnv } from './test-send';

const VIRTUAL_ID = 'virtual:workflow-config';
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

const NODE_MODULES = /[/\\]node_modules[/\\]/;

/**
 * Every file the last project load evaluated: the config and, transitively,
 * whatever it imported in Vite's SSR module graph — wherever those files live.
 * Dependencies under node_modules are left out: they change with an install,
 * not an edit.
 */
function evaluatedFiles(dev: ViteDevServer, configPath: string): Set<string> {
  const files = new Set<string>([resolve(configPath)]);
  const graph = dev.environments.ssr.moduleGraph;
  const queue = [...(graph.getModulesByFile(configPath) ?? [])];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const mod = queue.pop();
    if (mod === undefined) continue;
    if (mod.file !== null) {
      if (NODE_MODULES.test(mod.file)) continue;
      files.add(resolve(mod.file));
    }
    for (const imported of mod.importedModules) {
      if (!seen.has(imported)) {
        seen.add(imported);
        queue.push(imported);
      }
    }
  }
  return files;
}

/**
 * Serve `virtual:workflow-config` and keep it current.
 *
 * The project is evaluated on the server (ssrLoadModule) and compiled there;
 * see server/project.ts for what reaches the browser. After every load the
 * plugin records the files that load evaluated — the config and everything it
 * imported, inside the working directory or not (`--config ../shared/...`,
 * a contract in a sibling package) — and watches them. A change to any of
 * them drops those evaluated modules and pushes a fresh snapshot over HMR, so
 * adding a workflow or a template to the registration list shows up without a
 * reload. Template components also update through their own client-side HMR,
 * as any module does.
 */
export function projectPlugin(
  configPath: string,
  statsPath: string | undefined,
  builtinStats?: BuiltinStatsOptions,
  /** Where the provider keys are read for bounces and complaints, as the test send reads them. */
  envDirs: readonly string[] = [dirname(configPath)]
): Plugin {
  let server: ViteDevServer | undefined;
  let evaluated = new Set<string>([resolve(configPath)]);

  const loadActiveStats = activeStatsLoader(configPath, statsPath, builtinStats);

  return {
    name: 'sendwend-studio:project',
    resolveId: (id) => (id === VIRTUAL_ID ? RESOLVED_ID : null),
    async load(id) {
      if (id !== RESOLVED_ID || server === undefined) return null;
      const dev = server;
      const snapshot = await loadSnapshot({
        configPath,
        load: (file) => dev.ssrLoadModule(file),
        modules: ssrModulesOf(dev),
      });
      evaluated = evaluatedFiles(dev, configPath);
      let methods: StatsMethod[] | undefined;
      if (statsPath !== undefined || builtinStats !== undefined) {
        const stats = await loadActiveStats(dev);
        if (stats !== undefined) {
          methods = STATS_METHODS.filter((method) => typeof stats[method] === 'function');
        }
        if (statsPath !== undefined) {
          for (const file of evaluatedFiles(dev, statsPath)) evaluated.add(file);
        }
      }
      dev.watcher.add([...evaluated]);
      return virtualModule(snapshot, methods);
    },
    configureServer(dev) {
      server = dev;
      /* Positions the DSL captures while the project is evaluated are then lines on disk. */
      process.setSourceMapsEnabled(true);
      for (const file of [configPath, statsPath]) {
        if (file !== undefined) dev.watcher.add(file);
      }
      const refresh = (file: string): void => {
        if (!evaluated.has(resolve(file))) return;
        const virtual = dev.moduleGraph.getModuleById(RESOLVED_ID);
        if (virtual === undefined) return;
        /*
         * ssrLoadModule keeps an evaluated module until it is invalidated, and
         * the config caches everything it imported — so every evaluated module
         * goes, not just the file that changed.
         */
        for (const path of evaluated) {
          for (const mod of dev.moduleGraph.getModulesByFile(path) ?? []) {
            dev.moduleGraph.invalidateModule(mod);
          }
        }
        dev.moduleGraph.invalidateModule(virtual);
        void dev.reloadModule(virtual);
      };
      dev.watcher.on('change', refresh);
      dev.watcher.on('add', refresh);
      dev.watcher.on('unlink', refresh);

      /*
       * The stats source runs here, not in the browser: it reads the project's
       * own database or API, with credentials the page must never hold. The
       * page calls one method per request — the arguments as a JSON array, the
       * answer as JSON — and only the StatsSource method names are served.
       */
      dev.middlewares.use('/__studio/stats/', (req, res) => {
        void (async () => {
          if (refused(req, res, ['POST'], 'stats calls are POST')) return;
          const method = (req.url ?? '').replace(/^\//, '').split('?')[0] as StatsMethod;
          if (
            (statsPath === undefined && builtinStats === undefined) ||
            !STATS_METHODS.includes(method)
          ) {
            sendJson(res, 404, { error: `no stats method '${method}'` });
            return;
          }
          try {
            const args: unknown = JSON.parse((await readBody(req)) || '[]');
            if (!Array.isArray(args)) {
              sendJson(res, 400, { error: 'the body is the arguments, as a JSON array' });
              return;
            }
            const stats = await loadActiveStats(dev);
            const fn = stats?.[method];
            if (fn === undefined) {
              sendJson(res, 404, { error: `stats source defines no '${method}'` });
              return;
            }
            let answer = (await fn(...args)) ?? null;
            if (method === 'deliverability' && answer !== null) {
              answer = await addFeedback(
                answer as DeliverabilityReport,
                readProjectEnv(envDirs),
                builtinStats?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
              );
            }
            sendJson(res, 200, answer);
          } catch (error) {
            dev.config.logger.error(`[sendwend] stats ${method} failed: ${String(error)}`);
            sendJson(res, error instanceof RequestError ? error.status : 500, {
              error: messageOf(error),
            });
          }
        })();
      });
    },
  };
}

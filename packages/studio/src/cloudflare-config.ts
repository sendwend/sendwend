import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAndParseConfig } from '@cloudflare/config';

/**
 * Reads the Worker's `cloudflare.config.ts` (the config of Cloudflare's `cf` CLI) and `.dev.vars`
 * files for `sendwend dev --cf-config` and `sendwend check-env`.
 */

export const CLOUDFLARE_CONFIG_FILE = 'cloudflare.config.ts';

/** What sendwend needs from a Worker's config: its name, plain variables, secrets and Postgres. */
export interface CloudflareWorkerSummary {
  /** The Worker's name, which `cf workers secrets list --worker` takes. */
  name?: string;
  /** `bindings.text()` and `bindings.json()` values, by binding name (JSON stringified). */
  vars: Record<string, string>;
  /** Names declared with `bindings.secret()`. */
  secrets: string[];
  /** The first `bindings.hyperdrive({ dev: { connectionString } })` local connection string. */
  hyperdriveDevConnectionString?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Summarize a parsed `cloudflare.config.ts` (the result of `loadAndParseConfig`). */
export function summarizeCloudflareConfig(parsed: unknown): CloudflareWorkerSummary {
  const worker = isRecord(parsed) && isRecord(parsed.worker) ? parsed.worker : {};
  const summary: CloudflareWorkerSummary = { vars: {}, secrets: [] };
  if (typeof worker.name === 'string') summary.name = worker.name;
  const env = isRecord(worker.env) ? worker.env : {};
  for (const [name, binding] of Object.entries(env)) {
    if (!isRecord(binding)) continue;
    if (binding.type === 'text' && typeof binding.value === 'string') {
      summary.vars[name] = binding.value;
    } else if (binding.type === 'json') {
      summary.vars[name] =
        typeof binding.value === 'string' ? binding.value : JSON.stringify(binding.value);
    } else if (binding.type === 'secret') {
      summary.secrets.push(name);
    } else if (
      binding.type === 'hyperdrive' &&
      summary.hyperdriveDevConnectionString === undefined &&
      isRecord(binding.dev) &&
      typeof binding.dev.connectionString === 'string' &&
      binding.dev.connectionString.trim().length > 0
    ) {
      summary.hyperdriveDevConnectionString = binding.dev.connectionString;
    }
  }
  return summary;
}

/**
 * Load `cloudflare.config.ts` the way `cf` does, evaluated in `mode` (`cf dev` uses
 * `development`, `cf deploy` uses `production`), and summarize it.
 */
export async function readCloudflareConfig(
  filePath: string,
  mode: string
): Promise<CloudflareWorkerSummary> {
  const { config } = await loadAndParseConfig(filePath, { isPreview: false, mode });
  return summarizeCloudflareConfig(config);
}

/** Resolve `--cf-config`, or find `cloudflare.config.ts` in the given directories. */
export function findCloudflareConfig(
  cwd: string,
  dirs: readonly string[],
  explicit?: string
): string | undefined {
  if (explicit !== undefined) {
    const path = resolve(cwd, explicit);
    if (!existsSync(path)) throw new Error(`sendwend: Cloudflare config not found at ${path}`);
    return path;
  }
  return dirs.map((dir) => resolve(dir, CLOUDFLARE_CONFIG_FILE)).find((path) => existsSync(path));
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Parse a `.dev.vars` file (`KEY=value` lines, ignoring comments and blanks). */
export function parseDevVars(raw: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (key === '') continue;
    vars[key] = unquote(line.slice(eq + 1));
  }
  return vars;
}

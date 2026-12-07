import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import {
  type JourneyConfig,
  type RequiredEnvVar,
  isConfig,
  requiredEnv,
  validateConfigEnv,
} from 'sendwend';
import { runnerImport } from 'vite';
import * as z from 'zod/mini';
import type * as core from 'zod/v4/core';
import { findConfig } from './server';
import { parseDevVars, readWranglerConfig } from './wrangler';

/**
 * `sendwend check-env` — CI and local preflight check for required environment variables (S3).
 *
 * Derives built-in required variables from `workflow.config.ts` (`requiredEnv`), merges any
 * app-specific Zod `envSchema` (`--env`), and verifies them either against a Cloudflare Worker's
 * `wrangler` config + deployed secrets (`wrangler secret list`) or against local `.dev.vars` +
 * `process.env` (`--local`).
 */

export interface CheckEnvOptions {
  cwd?: string;
  config?: string;
  /** Optional path to a module exporting a Zod object schema (default export, `envSchema`, or `schema`). */
  envSchema?: string;
  /** Path to `wrangler.jsonc` / `wrangler.json` / `wrangler.toml`. */
  wrangler?: string;
  /** Target runtime mode (default `'production'`, or `'development'` with `--local`). */
  mode?: string;
  /** Validate against local `.dev.vars` + `process.env` (checking both presence and values). */
  local?: boolean;
  /** Injectable secret reader for tests (defaults to `wrangler secret list --format json`). */
  listSecrets?: (wranglerPath: string) => readonly string[];
  /** Injectable local env map for tests (defaults to `.dev.vars` merged with `process.env`). */
  localEnv?: Record<string, string | undefined>;
}

export interface CheckEnvReport {
  mode: string;
  source: 'local' | 'wrangler';
  required: RequiredEnvVar[];
  present: string[];
  missing: RequiredEnvVar[];
  issues: string[];
}

const WRANGLER_CANDIDATES = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'];

function isZodObject(value: unknown): value is core.$ZodObject {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_zod' in value &&
    (value as { _zod?: { def?: { type?: unknown } } })._zod?.def?.type === 'object'
  );
}

function canBeOmitted(schema: core.$ZodType): boolean {
  const type = schema._zod.def.type;
  return type === 'optional' || type === 'default' || type === 'prefault';
}

/** Extract required keys from a Zod object schema (e.g. `envSchema` for webhook URLs). */
export function requiredKeysFromSchema(schema: core.$ZodObject): RequiredEnvVar[] {
  const shape = (schema._zod.def as core.$ZodObjectDef).shape;
  const out: RequiredEnvVar[] = [];
  for (const [name, field] of Object.entries(shape)) {
    if (canBeOmitted(field)) continue;
    out.push({
      name,
      reason: 'required by envSchema',
      secret: true,
    });
  }
  return out;
}

function mergeRequired(
  base: readonly RequiredEnvVar[],
  extra: readonly RequiredEnvVar[]
): RequiredEnvVar[] {
  const seen = new Set(base.map((item) => item.name));
  const merged = [...base];
  for (const item of extra) {
    if (!seen.has(item.name)) {
      seen.add(item.name);
      merged.push(item);
    }
  }
  return merged;
}

function defaultListWranglerSecrets(wranglerPath: string): string[] {
  const output = execFileSync(
    'wrangler',
    ['secret', 'list', '--format', 'json', '--config', wranglerPath],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const parsed = JSON.parse(output) as Array<{ name?: unknown }>;
  return Array.isArray(parsed)
    ? parsed.map((entry) => entry.name).filter((name): name is string => typeof name === 'string')
    : [];
}

function findWrangler(cwd: string, configDir: string, explicit?: string): string | undefined {
  if (explicit !== undefined) {
    const path = resolve(cwd, explicit);
    if (!existsSync(path)) throw new Error(`sendwend: wrangler config not found at ${path}`);
    return path;
  }
  for (const dir of [cwd, configDir]) {
    const found = WRANGLER_CANDIDATES.map((name) => resolve(dir, name)).find((path) =>
      existsSync(path)
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

function loadLocalEnv(cwd: string, configDir: string): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  for (const dir of [configDir, cwd]) {
    const devVarsPath = resolve(dir, '.dev.vars');
    if (existsSync(devVarsPath)) {
      Object.assign(merged, parseDevVars(readFileSync(devVarsPath, 'utf8')));
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged;
}

/** Pure evaluator for `sendwend check-env` — easy to test without Vite or child processes. */
export function evaluateEnvCheck(input: {
  config: JourneyConfig;
  envSchema?: core.$ZodObject;
  mode: string;
  source: 'local' | 'wrangler';
  availableNames?: ReadonlySet<string>;
  localEnv?: Record<string, string | undefined>;
}): CheckEnvReport {
  const extra = input.envSchema === undefined ? [] : requiredKeysFromSchema(input.envSchema);
  const required = mergeRequired(requiredEnv(input.config, { mode: input.mode }), extra);

  if (input.source === 'local') {
    const env: Record<string, string | undefined> = {
      ENVIRONMENT: input.mode,
      ...input.localEnv,
    };
    const present = required
      .map((item) => item.name)
      .filter((name) => typeof env[name] === 'string' && env[name].trim().length > 0);
    const presentSet = new Set(present);
    const missing = required.filter((item) => !presentSet.has(item.name));
    const missingNames = new Set(missing.map((item) => item.name));
    const rawIssues = validateConfigEnv(input.config, env, { requireApiToken: true });
    if (input.envSchema !== undefined) {
      const result = z.safeParse(input.envSchema, env);
      if (!result.success) {
        for (const issue of result.error.issues) {
          rawIssues.push(`${issue.path.join('.') || '(root)'}: ${issue.message}`);
        }
      }
    }
    // Avoid repeating "missing/required" messages for keys already listed under `missing`
    const issues = rawIssues.filter((msg) => !missingNames.has(msg.split(':', 1)[0] ?? ''));
    return { mode: input.mode, source: 'local', required, present, missing, issues };
  }

  const available = input.availableNames ?? new Set<string>();
  const present = required.map((item) => item.name).filter((name) => available.has(name));
  const missing = required.filter((item) => !available.has(item.name));
  return { mode: input.mode, source: 'wrangler', required, present, missing, issues: [] };
}

export async function checkEnv(options: CheckEnvOptions = {}): Promise<CheckEnvReport> {
  const cwd = options.cwd ?? process.cwd();
  const configPath = findConfig(cwd, options.config);
  const configDir = dirname(configPath);
  const { module } = await runnerImport<{ default?: unknown }>(configPath);
  if (!isConfig(module.default)) {
    throw new Error(
      `sendwend: ${relative(cwd, configPath)} must \`export default defineConfig({...})\``
    );
  }
  const config: JourneyConfig = module.default;

  let envSchema: core.$ZodObject | undefined;
  if (options.envSchema !== undefined) {
    const schemaPath = resolve(cwd, options.envSchema);
    if (!existsSync(schemaPath)) {
      throw new Error(`sendwend: env schema not found at ${schemaPath}`);
    }
    const schemaMod = await runnerImport<{
      default?: unknown;
      envSchema?: unknown;
      schema?: unknown;
    }>(schemaPath);
    const candidate =
      schemaMod.module.default ?? schemaMod.module.envSchema ?? schemaMod.module.schema;
    if (!isZodObject(candidate)) {
      throw new Error(
        `sendwend: ${relative(cwd, schemaPath)} must export a Zod object schema (default, envSchema, or schema)`
      );
    }
    envSchema = candidate;
  }

  const useLocal = options.local === true;
  if (useLocal) {
    const mode = options.mode ?? 'development';
    const localEnv = options.localEnv ?? loadLocalEnv(cwd, configDir);
    return evaluateEnvCheck({ config, envSchema, mode, source: 'local', localEnv });
  }

  const wranglerPath = findWrangler(cwd, configDir, options.wrangler);
  if (wranglerPath === undefined) {
    // No wrangler config found: fall back to checking local env (process.env + .dev.vars)
    const mode = options.mode ?? 'production';
    const localEnv = options.localEnv ?? loadLocalEnv(cwd, configDir);
    return evaluateEnvCheck({ config, envSchema, mode, source: 'local', localEnv });
  }

  const wranglerConfig = readWranglerConfig(wranglerPath);
  const mode = options.mode ?? wranglerConfig.vars.ENVIRONMENT ?? 'production';
  const secrets = (options.listSecrets ?? defaultListWranglerSecrets)(wranglerPath);
  const availableNames = new Set<string>([...Object.keys(wranglerConfig.vars), ...secrets]);
  return evaluateEnvCheck({ config, envSchema, mode, source: 'wrangler', availableNames });
}

export function formatEnvCheck(report: CheckEnvReport): string[] {
  const lines: string[] = [
    `checked ${report.required.length} required variable(s) for '${report.mode}' (${report.source}):`,
  ];
  if (report.missing.length === 0 && report.issues.length === 0) {
    lines.push('all required environment variables are configured');
    return lines;
  }
  if (report.missing.length > 0) {
    lines.push('missing variables:');
    for (const item of report.missing) {
      const hint = item.secret ? `wrangler secret put ${item.name}` : `set in wrangler vars`;
      lines.push(`  - ${item.name} (${item.reason}) — ${hint}`);
    }
  }
  if (report.issues.length > 0) {
    lines.push('validation issues:');
    for (const issue of report.issues) {
      lines.push(`  - ${issue}`);
    }
  }
  return lines;
}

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
import {
  CLOUDFLARE_CONFIG_FILE,
  findCloudflareConfig,
  parseDevVars,
  readCloudflareConfig,
} from './cloudflare-config';
import { findConfig } from './server';

/**
 * `sendwend check-env` — CI and local preflight check for required environment variables (S3).
 *
 * Derives built-in required variables from `workflow.config.ts` (`requiredEnv`), merges any
 * app-specific Zod `envSchema` (`--env`), and verifies them either against a Cloudflare Worker's
 * `cloudflare.config.ts` + deployed secrets (`cf workers secrets list`) or against local
 * `.dev.vars` + `process.env` (`--local`).
 */

export interface CheckEnvOptions {
  cwd?: string;
  config?: string;
  /** Optional path to a module exporting a Zod object schema (default export, `envSchema`, or `schema`). */
  envSchema?: string;
  /** Path to the Worker's `cloudflare.config.ts` (default: found beside cwd or the project file). */
  cloudflareConfig?: string;
  /** Target runtime mode (default `'production'`, or `'development'` with `--local`). */
  mode?: string;
  /** Validate against local `.dev.vars` + `process.env` (checking both presence and values). */
  local?: boolean;
  /** Injectable secret reader for tests (defaults to `cf workers secrets list`). */
  listSecrets?: (worker: { name?: string; configPath: string }) => readonly string[];
  /** Injectable local env map for tests (defaults to `.dev.vars` merged with `process.env`). */
  localEnv?: Record<string, string | undefined>;
}

export interface CheckEnvReport {
  mode: string;
  source: 'local' | 'cloudflare';
  required: RequiredEnvVar[];
  present: string[];
  missing: RequiredEnvVar[];
  issues: string[];
}

/** Leftover Wrangler configs, named in the error that asks for `cf migrate`. */
const WRANGLER_FILES = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'];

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

/** Parse `cf workers secrets list` output: the API's `[{ name, type }]`, bare or under `result`. */
export function parseSecretList(output: string): string[] {
  const parsed = JSON.parse(output) as unknown;
  const list =
    typeof parsed === 'object' && parsed !== null && 'result' in parsed
      ? (parsed as { result?: unknown }).result
      : parsed;
  return Array.isArray(list)
    ? list
        .map((entry: unknown) =>
          typeof entry === 'object' && entry !== null
            ? (entry as { name?: unknown }).name
            : undefined
        )
        .filter((name): name is string => typeof name === 'string')
    : [];
}

function defaultListSecrets(worker: { name?: string; configPath: string }): string[] {
  const args = ['workers', 'secrets', 'list', ...(worker.name ? ['--worker', worker.name] : [])];
  let output: string;
  try {
    output = execFileSync('cf', args, {
      cwd: dirname(worker.configPath),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const stderr = (error as { stderr?: unknown }).stderr;
    throw new Error(
      `sendwend: \`cf ${args.join(' ')}\` failed. Install cf (\`npm i -D cf\`) and sign in with \`cf auth login\` or CLOUDFLARE_API_TOKEN, or pass --local to check .dev.vars instead.${typeof stderr === 'string' && stderr.trim() ? `\n${stderr.trim()}` : ''}`,
      { cause: error }
    );
  }
  return parseSecretList(output);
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
  source: 'local' | 'cloudflare';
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
  return { mode: input.mode, source: 'cloudflare', required, present, missing, issues: [] };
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

  const cloudflarePath = findCloudflareConfig(cwd, [cwd, configDir], options.cloudflareConfig);
  if (cloudflarePath === undefined) {
    const wrangler = [cwd, configDir]
      .flatMap((dir) => WRANGLER_FILES.map((name) => resolve(dir, name)))
      .find((path) => existsSync(path));
    if (wrangler !== undefined) {
      throw new Error(
        `sendwend: found ${relative(cwd, wrangler)} but no ${CLOUDFLARE_CONFIG_FILE}. Wrangler configs are no longer read: run \`npx cf migrate\` to move the Worker to the cf CLI.`
      );
    }
    // No Worker config found: fall back to checking local env (process.env + .dev.vars)
    const mode = options.mode ?? 'production';
    const localEnv = options.localEnv ?? loadLocalEnv(cwd, configDir);
    return evaluateEnvCheck({ config, envSchema, mode, source: 'local', localEnv });
  }

  // Evaluate the config as `cf deploy` would (production) unless --mode names another mode.
  const worker = await readCloudflareConfig(cloudflarePath, options.mode ?? 'production');
  const mode = options.mode ?? worker.vars.ENVIRONMENT ?? 'production';
  const secrets = (options.listSecrets ?? defaultListSecrets)({
    ...(worker.name !== undefined ? { name: worker.name } : {}),
    configPath: cloudflarePath,
  });
  const availableNames = new Set<string>([...Object.keys(worker.vars), ...secrets]);
  return evaluateEnvCheck({ config, envSchema, mode, source: 'cloudflare', availableNames });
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
      const hint = item.secret
        ? `cf workers secrets update ${item.name} --type secret_text`
        : `add ${item.name}: bindings.text(...) to ${CLOUDFLARE_CONFIG_FILE}`;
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

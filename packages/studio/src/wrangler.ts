import { readFileSync } from 'node:fs';

/**
 * Lightweight parser for Wrangler config files (`wrangler.jsonc`, `wrangler.json`, `wrangler.toml`)
 * and `.dev.vars` files — zero external dependencies, used by `sendwend dev --wrangler` (S5a) and
 * `sendwend check-env` (S3).
 */

export interface WranglerHyperdrive {
  binding?: string;
  localConnectionString?: string;
}

export interface WranglerConfig {
  vars: Record<string, string>;
  hyperdrive: WranglerHyperdrive[];
}

/**
 * Strip `//` line comments, `/* ... *\/` block comments, and trailing commas outside JSON string
 * literals so standard `JSON.parse` can read `wrangler.jsonc`.
 */
export function stripJsonc(input: string): string {
  let out = '';
  let i = 0;
  let inString = false;
  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\' && next !== undefined) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  // Remove trailing commas before `}` or `]` outside strings
  let cleaned = '';
  inString = false;
  for (let j = 0; j < out.length; j++) {
    const ch = out[j];
    if (inString) {
      cleaned += ch;
      if (ch === '\\' && j + 1 < out.length) {
        cleaned += out[++j];
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      cleaned += ch;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k += 1;
      if (out[k] === '}' || out[k] === ']') continue;
    }
    cleaned += ch;
  }
  return cleaned;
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

function parseWranglerToml(raw: string): WranglerConfig {
  const vars: Record<string, string> = {};
  const hyperdrive: WranglerHyperdrive[] = [];
  let section: 'root' | 'vars' | 'hyperdrive' | 'other' = 'root';
  let currentHd: WranglerHyperdrive | undefined;

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (line === '') continue;
    if (line.startsWith('[[')) {
      const name = line.slice(2, -2).trim();
      if (name === 'hyperdrive') {
        section = 'hyperdrive';
        currentHd = {};
        hyperdrive.push(currentHd);
      } else {
        section = 'other';
        currentHd = undefined;
      }
      continue;
    }
    if (line.startsWith('[')) {
      const name = line.slice(1, -1).trim();
      section = name === 'vars' ? 'vars' : 'other';
      currentHd = undefined;
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = unquote(line.slice(eq + 1));
    if (section === 'vars') {
      vars[key] = val;
    } else if (section === 'hyperdrive' && currentHd !== undefined) {
      if (key === 'binding') currentHd.binding = val;
      if (key === 'localConnectionString') currentHd.localConnectionString = val;
    }
  }
  return { vars, hyperdrive };
}

export function readWranglerConfig(filePath: string): WranglerConfig {
  const raw = readFileSync(filePath, 'utf8');
  if (filePath.endsWith('.toml')) return parseWranglerToml(raw);
  const parsed = JSON.parse(stripJsonc(raw)) as {
    vars?: Record<string, unknown>;
    hyperdrive?: Array<{ binding?: unknown; localConnectionString?: unknown }>;
  };
  const vars: Record<string, string> = {};
  if (typeof parsed.vars === 'object') {
    for (const [k, v] of Object.entries(parsed.vars)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        vars[k] = String(v);
      }
    }
  }
  const hyperdrive: WranglerHyperdrive[] = [];
  if (Array.isArray(parsed.hyperdrive)) {
    for (const entry of parsed.hyperdrive) {
      const item: WranglerHyperdrive = {};
      if (typeof entry.binding === 'string') item.binding = entry.binding;
      if (typeof entry.localConnectionString === 'string') {
        item.localConnectionString = entry.localConnectionString;
      }
      hyperdrive.push(item);
    }
  }
  return { vars, hyperdrive };
}

export function readWranglerHyperdriveUrl(filePath: string): string | undefined {
  const { hyperdrive } = readWranglerConfig(filePath);
  return hyperdrive.find(
    (entry) =>
      typeof entry.localConnectionString === 'string' &&
      entry.localConnectionString.trim().length > 0
  )?.localConnectionString;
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

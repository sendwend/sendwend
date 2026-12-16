import * as z from 'zod/mini';
import type * as core from 'zod/v4/core';
import { apnsKeyFromBase64 } from './apns';
import type { JourneyConfig } from './config';
import { serviceAccountFromBase64 } from './fcm';
import { journeyMode } from './host/channels';
import type { JourneyEnv } from './host/platform';

/**
 * Built-in environment validation derived from `workflow.config.ts` (S3):
 *
 * Every configured channel's required secrets are checked at startup in **every** mode
 * (`development` and `production` alike), so a missing or malformed secret fails fast with a
 * complete list of problems rather than settling sends silently as `not_configured`.
 */

export interface RequiredEnvVar {
  /** Environment variable name (e.g. `APNS_PRIVATE_KEY_BASE64`). */
  readonly name: string;
  /** Why the variable is required (names the config block). */
  readonly reason: string;
  /** True for secrets (`bindings.secret()`, set with `cf`); false for plain vars (`bindings.text()`). */
  readonly secret: boolean;
}

export interface EnvCheckOptions {
  /** Runtime mode (`ENVIRONMENT`); defaults to `'production'`. */
  mode?: string | undefined;
  /** True when the host supplies a custom `authorize` callback instead of `API_TOKEN`. */
  customAuthorize?: boolean | undefined;
}

const OPEN_MODES: ReadonlySet<string> = new Set(['development', 'test']);

/**
 * Every built-in environment variable required by `config` in `options.mode`.
 * Used by startup validation and by `sendwend check-env` in CI.
 */
export function requiredEnv(
  config: JourneyConfig,
  options: EnvCheckOptions = {}
): RequiredEnvVar[] {
  const mode = options.mode ?? 'production';
  const list: RequiredEnvVar[] = [];

  if (!OPEN_MODES.has(mode) && options.customAuthorize !== true) {
    list.push({
      name: 'API_TOKEN',
      reason: `API authentication in '${mode}' mode`,
      secret: true,
    });
  }
  if (config.push?.apns !== undefined) {
    list.push({
      name: 'APNS_PRIVATE_KEY_BASE64',
      reason: 'push.apns is configured (.p8 auth key, base64)',
      secret: true,
    });
  }
  if (config.push?.fcm !== undefined) {
    list.push({
      name: 'GOOGLE_APPLICATION_CREDENTIALS_BASE64',
      reason: 'push.fcm is configured (Firebase service account JSON, base64)',
      secret: true,
    });
  }
  if (config.push?.web !== undefined) {
    list.push(
      {
        name: 'VAPID_PUBLIC_KEY',
        reason: 'push.web is configured (VAPID public key)',
        secret: true,
      },
      {
        name: 'VAPID_PRIVATE_KEY',
        reason: 'push.web is configured (VAPID private key)',
        secret: true,
      }
    );
  }
  return list;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHttpUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates the built-in variables required by `config` against `env`.
 * Returns every issue found (names and reasons only — never logs secret values).
 */
export function validateConfigEnv(
  config: JourneyConfig,
  env: Partial<JourneyEnv> & Record<string, unknown>,
  options: { customAuthorize?: boolean | undefined; requireApiToken?: boolean | undefined } = {}
): string[] {
  const issues: string[] = [];
  const mode = journeyMode(env as JourneyEnv);

  if (env.API_TOKEN !== undefined && !isNonEmptyString(env.API_TOKEN)) {
    issues.push('API_TOKEN: must not be empty or whitespace');
  } else if (
    options.requireApiToken === true &&
    !OPEN_MODES.has(mode) &&
    options.customAuthorize !== true &&
    env.API_TOKEN === undefined
  ) {
    issues.push(`API_TOKEN: required in '${mode}' mode (set API_TOKEN or provide authorize)`);
  }

  if (env.WORKFLOW_ORIGIN !== undefined && !isHttpUrl(env.WORKFLOW_ORIGIN)) {
    issues.push('WORKFLOW_ORIGIN: must be an http(s) URL');
  }

  if (config.push?.apns !== undefined) {
    const raw = env.APNS_PRIVATE_KEY_BASE64;
    if (!isNonEmptyString(raw)) {
      issues.push('APNS_PRIVATE_KEY_BASE64: required because push.apns is configured');
    } else {
      try {
        apnsKeyFromBase64(raw);
      } catch (error) {
        issues.push(
          `APNS_PRIVATE_KEY_BASE64: ${error instanceof Error ? error.message : 'invalid base64 .p8 key'}`
        );
      }
    }
  }

  if (config.push?.fcm !== undefined) {
    const raw = env.GOOGLE_APPLICATION_CREDENTIALS_BASE64;
    if (!isNonEmptyString(raw)) {
      issues.push('GOOGLE_APPLICATION_CREDENTIALS_BASE64: required because push.fcm is configured');
    } else {
      try {
        serviceAccountFromBase64(raw);
      } catch (error) {
        issues.push(
          `GOOGLE_APPLICATION_CREDENTIALS_BASE64: ${error instanceof Error ? error.message : 'invalid base64 Firebase service account JSON'}`
        );
      }
    }
  }

  if (config.push?.web !== undefined) {
    if (!isNonEmptyString(env.VAPID_PUBLIC_KEY)) {
      issues.push('VAPID_PUBLIC_KEY: required because push.web is configured');
    }
    if (!isNonEmptyString(env.VAPID_PRIVATE_KEY)) {
      issues.push('VAPID_PRIVATE_KEY: required because push.web is configured');
    }
  }

  return issues;
}

/**
 * Builds a `zod/mini` object schema for the built-in variables `config` requires (for composing
 * with app-specific secrets or inspecting required keys in CI tools).
 */
export function envSchemaFor(
  config: JourneyConfig,
  options: EnvCheckOptions = {}
): core.$ZodObject {
  const shape: Record<string, core.$ZodType> = {
    ENVIRONMENT: z.optional(z.string().check(z.minLength(1))),
    WORKFLOW_ORIGIN: z.optional(z.url()),
  };
  for (const item of requiredEnv(config, options)) {
    shape[item.name] = z.string().check(z.minLength(1));
  }
  return z.object(shape);
}

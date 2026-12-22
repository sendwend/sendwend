import type { TemplateValidationError } from 'sendwend';
import { RequestError } from './http';

/* What every channel's test send shares: the environment, its errors, and the start of a request. */

export type Env = Record<string, string | undefined>;

export class TestSendError extends RequestError {
  constructor(
    status: number,
    message: string,
    readonly issues?: readonly { path: string; message: string }[],
    /** The provider's own word for a refusal. */
    readonly reason?: string
  ) {
    super(status, message);
  }
}

/** The body as an object, with what every channel's request has: the template and its props. */
export function parseBody(body: string): {
  key: string;
  props?: Record<string, unknown>;
  rest: Record<string, unknown>;
} {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new TestSendError(400, 'the body must be JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TestSendError(400, 'the body must be a JSON object');
  }
  const { key, props, ...rest } = value as Record<string, unknown>;
  if (typeof key !== 'string' || key === '')
    throw new TestSendError(400, 'expected a template key');
  if (
    props !== undefined &&
    (typeof props !== 'object' || props === null || Array.isArray(props))
  ) {
    throw new TestSendError(400, 'props must be a JSON object');
  }
  return {
    key,
    ...(props === undefined ? {} : { props: props as Record<string, unknown> }),
    rest,
  };
}

/** By name: the project's `sendwend` may be another instance, whose class is not this one's. */
export const isValidationError = (error: unknown): error is TemplateValidationError =>
  error instanceof Error && error.name === 'TemplateValidationError' && 'issues' in error;

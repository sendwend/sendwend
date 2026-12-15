import type { ConditionIR } from 'sendwend';

/**
 * A condition as one line of code-like text, the way Sendwend's console prints a segment's
 * definition: `performed(sign_up, within 7 days)`, `subscription_status eq "active" and
 * auto_renew_enabled eq true`, `not(performed(login, within 30 days))`.
 */
export function conditionText(c: ConditionIR): string {
  switch (c.type) {
    case 'and':
    case 'or':
      return c.conditions
        .map((child) =>
          child.type === 'and' || child.type === 'or'
            ? `(${conditionText(child)})`
            : conditionText(child)
        )
        .join(` ${c.type} `);
    case 'not':
      return `not(${conditionText(c.condition)})`;
    case 'segment':
      return `in segment ${c.segment}`;
    case 'property':
    case 'payload':
    case 'trigger_payload': {
      const path =
        c.type === 'property' ? c.path : `${c.type === 'payload' ? 'event' : 'trigger'}.${c.path}`;
      const operand =
        c.values !== undefined
          ? `[${c.values.map(scalar).join(', ')}]`
          : c.value !== undefined
            ? scalar(c.value)
            : '';
      return operand === '' ? `${path} ${c.op}` : `${path} ${c.op} ${operand}`;
    }
    case 'performed': {
      const parts = [c.event];
      if (c.count !== undefined) parts.push(`at least ${c.count} times`);
      if (c.within !== undefined)
        parts.push(`within ${humanDuration(c.within.ms, c.within.value)}`);
      if (c.where !== undefined) parts.push(`where ${conditionText(c.where)}`);
      return `performed(${parts.join(', ')})`;
    }
    case 'reachable':
      return `reachable(${c.channel})`;
  }
}

function scalar(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

const UNITS: [number, string][] = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
  [1000, 'second'],
];

/** `7 days` from 604800000 ms; the duration's own text when it is not a whole unit. */
function humanDuration(ms: number, fallback: string): string {
  for (const [size, unit] of UNITS) {
    if (ms >= size && ms % size === 0) {
      const count = ms / size;
      return `${count} ${unit}${count === 1 ? '' : 's'}`;
    }
  }
  return fallback;
}

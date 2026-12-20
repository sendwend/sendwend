import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type postgres from 'postgres';
import { defineConfig } from 'sendwend';
import { renderDrizzleSchema } from 'sendwend/store';
import { describe, expect, test } from 'vitest';
import { generateSchema } from '../src/generate';
import { formatPlan } from '../src/plan';
import { postgresStats } from '../src/postgres';
import { loadSnapshot } from '../src/server/project';

/** Minimal postgres.js tag stub that captures rendered SQL text and bound parameter values. */
function captureSql() {
  const queries: { text: string; params: unknown[] }[] = [];
  const makeQuery = (strings: TemplateStringsArray, values: unknown[]) => {
    const params: unknown[] = [];
    let text = '';
    for (let i = 0; i < strings.length; i++) {
      text += strings[i];
      if (i < values.length) {
        const val = values[i];
        if (val !== null && typeof val === 'object' && '__fragment' in val) {
          const frag = val as { __fragment: string; params: unknown[] };
          text += frag.__fragment;
          params.push(...frag.params);
        } else {
          params.push(val);
          text += `$${params.length}`;
        }
      }
    }
    const obj = {
      __fragment: text,
      params,
      // oxlint-disable-next-line unicorn/no-thenable -- mirrors postgres.js lazy PendingQuery
      then(resolve: (rows: unknown[]) => void) {
        queries.push({ text, params });
        resolve([]);
      },
    };
    return obj;
  };
  const tag = Object.assign(
    (stringsOrIdent: TemplateStringsArray | string, ...values: unknown[]) => {
      if (typeof stringsOrIdent === 'string') {
        return { __fragment: stringsOrIdent, params: [] };
      }
      return makeQuery(stringsOrIdent, values);
    },
    {}
  );
  return { sql: tag as unknown as postgres.Sql, queries };
}

describe('B5a & B5d-1: Studio fixes', () => {
  test('B5a: loadSnapshot forwards email.preferencesUrl alongside unsubscribeUrl', async () => {
    const config = defineConfig({
      title: 'Acme',
      workflows: [],
      email: {
        unsubscribeUrl: 'https://acme.test/unsub',
        preferencesUrl: 'https://acme.test/preferences',
      },
    });
    const snapshot = await loadSnapshot({
      configPath: '/project/workflow.config.ts',
      load: async () => ({ default: config }),
      modules: () => [],
    });
    expect(snapshot.payload.email).toMatchObject({
      unsubscribeUrl: 'https://acme.test/unsub',
      preferencesUrl: 'https://acme.test/preferences',
    });
  });

  test('B5a: formatPlan warns instead of saying safe to deploy when schema migrations are missing', () => {
    const lines = formatPlan({
      pinned: [],
      problems: [],
      schema: ['column "workflow"."message"."provider_message_id" is missing'],
    });
    expect(lines.join('\n')).not.toContain('safe to deploy');
    expect(lines.join('\n')).toContain('needs migrations before deploying');
  });

  test('B5d-1: generateSchema --check treats semicolon-stripped (semi: false) schema file as unchanged', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sendwend-gen-'));
    try {
      const configPath = join(dir, 'workflow.config.ts');
      const sendwendEntry = resolve(import.meta.dirname, '../../sendwend/src/index.ts');
      writeFileSync(
        configPath,
        `import { defineConfig } from ${JSON.stringify(sendwendEntry)};\nexport default defineConfig({ workflows: [] });\n`
      );
      const outPath = join(dir, 'workflow.schema.ts');
      const rendered = renderDrizzleSchema();
      // Simulate a project formatter with semi: false
      const noSemis = rendered.replace(/;[ \t]*$/gm, '');
      expect(noSemis).not.toBe(rendered);
      writeFileSync(outPath, noSemis);

      const status = await generateSchema({
        cwd: dir,
        config: configPath,
        out: outPath,
        check: true,
      });
      expect(status).toBe('unchanged');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('B5a: postgresStats uses half-open >= / < bounds, accurate eastern DST midnight, and 14-day filters', async () => {
    const { sql, queries } = captureSql();
    const key = 'postgres://test-b5-capture/db';
    const pools = ((
      globalThis as { __workflowStatsPools?: Map<string, postgres.Sql> }
    ).__workflowStatsPools ??= new Map());
    pools.set(key, sql);
    try {
      const stats = postgresStats({
        connectionString: key,
        config: defineConfig({ workflows: [] }),
        timeZone: 'Australia/Sydney',
      });

      // Australia/Sydney springs forward +10 -> +11 on 2025-10-05 at 02:00 local:
      // 2025-10-05 00:00 local is 2025-10-04T14:00:00.000Z (+10)
      // 2025-10-06 00:00 local is 2025-10-05T13:00:00.000Z (+11) — 23-hour day!
      await stats.messages?.('w1', { from: '2025-10-05', to: '2025-10-05' });
      // The copies per channel, and the skips per send site: both over the same range
      expect(queries).toHaveLength(2);
      for (const msgQuery of queries) {
        expect(msgQuery.text).not.toMatch(/\bbetween\b/i);
        expect(msgQuery.text).toContain('m.sent_at >=');
        expect(msgQuery.text).toContain('m.sent_at <');
        expect(msgQuery.params).toContain('2025-10-04T14:00:00.000Z');
        expect(msgQuery.params).toContain('2025-10-05T13:00:00.000Z');
      }

      // reports() and segments() bound their 14-day trend queries instead of full-table scanning
      queries.length = 0;
      await stats.reports?.();
      const seriesQuery = queries.find(
        (q) => q.text.includes('to_char(') && q.text.includes('workflow.message')
      );
      expect(seriesQuery?.text).toContain('delivered_at >=');
      expect(seriesQuery?.text).toContain('delivered_at <');

      queries.length = 0;
      await stats.segments?.();
      const snapQuery = queries.find((q) => q.text.includes('distinct on (segment, day)'));
      expect(snapQuery?.text).toContain('taken_at >=');
      expect(snapQuery?.text).toContain('taken_at <');
      const baselineQuery = queries.find((q) => q.text.includes('where taken_at <'));
      expect(baselineQuery).toBeDefined();
    } finally {
      pools.delete(key);
    }
  });
});

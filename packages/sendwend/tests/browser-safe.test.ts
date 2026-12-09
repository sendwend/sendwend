import { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { base64ToText, base64url, fromBase64, pemToDer, toBase64, toHex } from '../src/jwt';

const SRC = resolve(import.meta.dirname, '../src');

/** Every runtime (non-type) import reachable from a module, as `file -> specifier`. */
function nodeImports(entry: string): string[] {
  const seen = new Set<string>();
  const hits: string[] = [];
  const locate = (base: string) =>
    [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find(
      (candidate) => existsSync(candidate) && /\.tsx?$/.test(candidate)
    );
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(
      /^(import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?'([^']+)'/gm
    )) {
      if (match[2]) continue;
      const specifier = match[3];
      if (specifier.startsWith('node:')) hits.push(`${relative(SRC, file)} -> ${specifier}`);
      else if (specifier.startsWith('.')) {
        const target = locate(resolve(dirname(file), specifier));
        if (target) walk(target);
      }
    }
  };
  walk(resolve(SRC, entry));
  return hits;
}

describe('the package root is browser-safe', () => {
  it('reaches no node: builtin (the studio imports it in the page)', () => {
    expect(nodeImports('index.ts')).toEqual([]);
  });
});

describe('byte helpers match Buffer', () => {
  const samples = ['', 'f', 'fo', 'foo', 'héllo ✓ 🚀', '{"alg":"ES256"}'];
  it('encodes', () => {
    for (const text of samples) {
      expect(toBase64(text)).toBe(Buffer.from(text).toString('base64'));
      expect(base64url(text)).toBe(Buffer.from(text).toString('base64url'));
    }
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    expect(base64url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    expect(toHex(bytes.subarray(0, 40))).toBe(Buffer.from(bytes.subarray(0, 40)).toString('hex'));
  });
  it('decodes leniently, like Buffer', () => {
    for (const text of samples) {
      const standard = Buffer.from(text).toString('base64');
      const url = Buffer.from(text).toString('base64url');
      expect(base64ToText(standard)).toBe(text);
      expect(base64ToText(url)).toBe(text);
      expect(base64ToText(`${standard.slice(0, 2)}\n ${standard.slice(2)}`)).toBe(text);
    }
    for (const junk of ['not base64!', 'a', '@@@', '====']) {
      expect([...fromBase64(junk)]).toEqual([...Buffer.from(junk, 'base64')]);
    }
  });
  it('turns a PEM into DER', () => {
    const der = new Uint8Array([48, 130, 1, 2, 3, 250, 255]);
    const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString('base64')}\n-----END PRIVATE KEY-----\n`;
    expect([...new Uint8Array(pemToDer(pem))]).toEqual([...der]);
  });
});

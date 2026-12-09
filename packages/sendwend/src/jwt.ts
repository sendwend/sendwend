/**
 * The byte-level helpers the token signers share (`fcm.ts`, `apns.ts`, `webpush.ts`): JWT
 * base64url and PEM → DER for WebCrypto's `importKey('pkcs8', …)`.
 *
 * Written on `btoa` / `atob` / `TextEncoder` rather than `node:buffer`: these modules are reached
 * from the package root (through the env checks), and the root is also imported in the browser —
 * the studio loads the template registries, whose modules import `sendwend`. A `node:` import
 * anywhere in that graph leaves the studio's page blank.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Standard base64 of the bytes (or of the UTF-8 of a string). */
export function toBase64(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
  let binary = '';
  for (let i = 0; i < data.length; i += 0x8000) {
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export const base64url = (bytes: Uint8Array | string): string =>
  toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Decode base64 or base64url as leniently as `Buffer.from(text, 'base64')`: either alphabet,
 * whitespace and other stray characters ignored, padding optional. Never throws.
 */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  let body = text
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/[^A-Za-z0-9+/]/g, '');
  if (body.length % 4 === 1) body = body.slice(0, -1);
  body = body.padEnd(Math.ceil(body.length / 4) * 4, '=');
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** UTF-8 text of base64, as `Buffer.from(text, 'base64').toString()` gives it. */
export const base64ToText = (text: string): string => decoder.decode(fromBase64(text));

export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  return fromBase64(body).buffer;
}

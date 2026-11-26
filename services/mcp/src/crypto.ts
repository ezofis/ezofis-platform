import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacHex(secret: string, message: string): string {
  return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

function hmacB64(secret: string, message: string): string {
  return createHmac('sha256', secret).update(message, 'utf8').digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Same as the API's `PlaygroundApiKeys.Hash`: lowercase hex SHA-256 of the trimmed key. */
export function keyHash(key: string): string {
  return sha256Hex(key.trim());
}

/** Last four characters, for logs and audit ("key …a1b2"). */
export function keyHint(key: string): string {
  return key.trim().slice(-4);
}

/** JSON with object keys sorted at every level, so equal arguments always hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}

/** Client names go into a `;`-separated header, so only a safe subset is kept. */
export function cleanClientName(name: string | undefined): string {
  const cleaned = (name ?? '').replace(/[^A-Za-z0-9._ -]/g, '').trim().slice(0, 64);
  return cleaned || 'unknown';
}

/**
 * Attestation header (design section 4.2):
 * `X-Ezofis-Mcp: v1;ts=<unix>;client=<name>;sig=<hex HMAC-SHA256(secret, ts|client|METHOD|path|key-hash)>`.
 * `path` is the request path without the query string.
 */
export function attestationHeader(opts: {
  secret: string;
  key: string;
  client: string;
  method: string;
  path: string;
  now?: number;
}): string {
  const ts = Math.floor((opts.now ?? Date.now()) / 1000);
  const client = cleanClientName(opts.client);
  const sig = hmacHex(opts.secret, [ts, client, opts.method.toUpperCase(), opts.path, keyHash(opts.key)].join('|'));
  return `v1;ts=${ts};client=${client};sig=${sig}`;
}

/** Idempotency key of a write (design section 10.3). */
export function idempotencyKey(key: string, tool: string, args: unknown, confirmToken: string | undefined): string {
  return sha256Hex([keyHash(key), tool, canonicalJson(args), confirmToken ?? ''].join('|'));
}

/**
 * Confirmation token (design section 5.4): `v1.<expiry ms>.<facts-hash>.<sig>` where
 * sig = base64url HMAC(secret, key-hash|tool|sha256(canonical args)|facts-hash|expiry).
 * Stateless, so it works on any instance. The facts hash is carried so that, at confirm time, the server can
 * tell "the arguments changed" (mismatch) from "the situation changed" (facts_changed).
 */
export interface TokenInput {
  secret: string;
  key: string;
  tool: string;
  args: unknown;
  factsHash: string;
}

function tokenSig(input: TokenInput, expiry: number): string {
  const message = [keyHash(input.key), input.tool, sha256Hex(canonicalJson(input.args)), input.factsHash, expiry].join('|');
  return hmacB64(input.secret, message);
}

export function makeConfirmToken(input: TokenInput, ttlMs: number, now = Date.now()): { token: string; expiresAt: number } {
  const expiry = now + ttlMs;
  return { token: `v1.${expiry}.${input.factsHash}.${tokenSig(input, expiry)}`, expiresAt: expiry };
}

export type TokenCheck = 'ok' | 'expired' | 'mismatch' | 'facts_changed';

export function checkConfirmToken(token: string, input: TokenInput, now = Date.now()): TokenCheck {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return 'mismatch';
  const [, expiryText, tokenFacts, sig] = parts as [string, string, string, string];
  const expiry = Number(expiryText);
  if (!Number.isFinite(expiry)) return 'mismatch';
  // The signature must hold for the facts the token was made with: else it is for other arguments, tool or key.
  if (!safeEqual(sig, tokenSig({ ...input, factsHash: tokenFacts }, expiry))) return 'mismatch';
  if (expiry < now) return 'expired';
  if (!safeEqual(tokenFacts, input.factsHash)) return 'facts_changed';
  return 'ok';
}

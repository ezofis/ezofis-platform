import { afterEach, describe, expect, it } from 'vitest';
import { challenge, oauthSettings } from '../src/auth/oauth.js';
import { hmacHex, keyHash } from '../src/crypto.js';
import { connect, KEY, SECRET, sessionBody, startHarness, type Harness } from './helpers.js';

const ENV = {
  Mcp__OAuth__Enabled: 'true',
  Mcp__OAuth__Issuer: 'https://app.example.com',
  Mcp__OAuth__Resource: 'https://mcp.example.com/mcp',
};
const FIRST = 'ezo_' + 'a'.repeat(64);
const SECOND = 'ezo_' + 'b'.repeat(64);
const STRANGER = 'ezo_' + 'c'.repeat(64);

let h: Harness;
afterEach(async () => {
  await h?.stop();
});

/** The fake API answers the session by access token; unknown tokens get 401. */
function tokens(harness: Harness, live: Map<string, string>) {
  harness.api.on('GET /api/mcp/session', (r) => {
    const id = live.get(String(r.headers['x-mcp-access-token'] ?? ''));
    return id ? { body: sessionBody({ connection_id: id }) } : { status: 401, body: { error: 'expired' } };
  });
}

const headers = (token: string, sid?: string) => ({
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  Authorization: `Bearer ${token}`,
  ...(sid ? { 'mcp-session-id': sid, 'mcp-protocol-version': '2025-06-18' } : {}),
});
const list = (token: string, sid: string) =>
  fetch(`${h.url}/mcp`, { method: 'POST', headers: headers(token, sid), body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) });

describe('OAuth off (the default)', () => {
  it('has no metadata, refuses access tokens and keeps the key challenge', async () => {
    h = await startHarness();
    expect((await fetch(`${h.url}/.well-known/oauth-protected-resource`)).status).toBe(404);
    const res = await fetch(`${h.url}/mcp`, { method: 'POST', headers: headers(FIRST), body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="ezofis-mcp"');
    expect(h.api.requests).toHaveLength(0);
  });

  it('needs the switch and two safe addresses', () => {
    expect(oauthSettings({})).toBeNull();
    expect(oauthSettings({ ...ENV, Mcp__OAuth__Enabled: 'false' })).toBeNull();
    expect(oauthSettings({ ...ENV, Mcp__OAuth__Issuer: 'http://app.example.com' })).toBeNull();
    expect(oauthSettings({ ...ENV, Mcp__OAuth__Issuer: 'https://app.example.com/x' })).toBeNull();
    expect(oauthSettings({ ...ENV, Mcp__OAuth__Resource: '' })).toBeNull();
    expect(challenge(oauthSettings(ENV))).toContain('resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"');
  });
});

describe('OAuth on', () => {
  it('names the authorization server and points a 401 at the metadata', async () => {
    h = await startHarness(ENV);
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      expect(await (await fetch(h.url + p)).json()).toMatchObject({ resource: ENV.Mcp__OAuth__Resource, authorization_servers: [ENV.Mcp__OAuth__Issuer] });
    }
    const res = await fetch(`${h.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('sends the access token in its own header, attested, never as Authorization or a key', async () => {
    h = await startHarness(ENV);
    tokens(h, new Map([[FIRST, 'conn-1']]));
    const { client } = await connect(h, { key: FIRST, name: 'Claude Code' });
    const call = h.api.calls('GET /api/mcp/session')[0]!;
    expect(call.headers['x-mcp-access-token']).toBe(FIRST);
    expect(call.headers['x-api-key']).toBeUndefined();
    expect(call.headers['authorization']).toBeUndefined();
    const [, ts, sig] = /ts=(\d+);.*sig=([0-9a-f]+)$/.exec(String(call.headers['x-ezofis-mcp']))!;
    expect(sig).toBe(hmacHex(SECRET, [ts, 'Claude Code', 'GET', '/api/mcp/session', keyHash(FIRST)].join('|')));
    expect(h.logs.join('\n')).not.toContain(FIRST);
    await client.close();
  });

  it('keeps the session across a token refresh, but not for another connection or a dead token', async () => {
    h = await startHarness(ENV);
    const live = new Map([[FIRST, 'conn-1'], [SECOND, 'conn-1'], [STRANGER, 'conn-2']]);
    tokens(h, live);
    const { client, transport } = await connect(h, { key: FIRST });
    const sid = transport.sessionId!;

    expect((await list(SECOND, sid)).status).toBe(200);
    expect((await list(STRANGER, sid)).status).toBe(403);
    expect((await list(KEY, sid)).status).toBe(403);

    live.delete(SECOND);
    await new Promise((r) => setTimeout(r, 10)); // past the session cache of the harness
    const expired = await list(SECOND, sid);
    expect(expired.status).toBe(401);
    expect(expired.headers.get('www-authenticate')).toContain('error="invalid_token"');
    await client.close().catch(() => undefined);
  });

  it('leaves keys as they were', async () => {
    h = await startHarness(ENV);
    const { client } = await connect(h);
    expect(h.api.calls('GET /api/mcp/session')[0]!.headers['x-api-key']).toBe(KEY);
    await client.close();
  });
});

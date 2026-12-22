// MCP (coding assistants such as Claude Code, Codex, GitHub Copilot): the same API the web's Settings > MCP uses.
// - GET /playground/mcp: for anyone signed in. Is MCP on, may this person use it, the server address when ready.
// - GET / PUT /mcp/settings: Admins only (the server refuses everyone else). Switching MCP on needs the notice accepted.
// - My MCP keys: the /playground/keys routes with the scopes `mcp` (read and write) and `mcp-read`.
// The secret of a new key is only in the answer to createKey: the screen shows it once and drops it. Never stored or logged.
import { ApiError, authed } from './api.js';

export const MCP_SERVER_URL = 'https://mcp.ezofis.com/mcp';
export const MCP_TOOLSETS = ['account', 'agents', 'requests', 'documents', 'workflow_design', 'forms', 'portals', 'sign', 'connectors', 'reports', 'admin'];
export const MCP_KEY_ENV = 'EZOFIS_MCP_KEY';

const rec = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const list = (v) => (Array.isArray(v) ? v : []);

const KNOWN = ['mcp_disabled', 'mcp_not_allowed', 'notice_not_acknowledged', 'read_only_key'];
export function mcpErrorCode(e) {
  const b = rec(e && e.body);
  const named = [b.code, b.error].find((c) => KNOWN.includes(c));
  if (named) return named;
  const s = e instanceof ApiError ? e.status : 0;
  return s === 403 ? 'forbidden' : s === 400 || s === 422 ? 'invalid' : s === 0 ? 'offline' : 'unknown';
}

export const toStatus = (raw) => {
  const r = rec(raw);
  return {
    platformEnabled: r.platformEnabled === true,
    organizationEnabled: r.organizationEnabled === true,
    canUse: r.canUse === true,
    keysAllowed: r.keysAllowed !== false,
    readOnlyKeys: r.readOnlyKeys === true,
    ready: r.ready === true,
    serverUrl: str(r.serverUrl) || null,
    signIn: r.signIn === true,
  };
};

export const toSettings = (raw) => {
  const r = rec(raw);
  return {
    enabled: r.enabled === true,
    platformEnabled: r.platform_enabled !== false,
    acknowledgedBy: str(r.acknowledged_by) || null,
    acknowledgedAt: str(r.acknowledged_at) || null,
    readOnlyKeys: r.read_only_keys === true,
    roles: list(r.roles).map((x) => ({ id: str(rec(x).id), name: str(rec(x).name) || str(rec(x).id), allowed: rec(x).allowed === true })).filter((x) => x.id),
    // Missing means "all", as the design's default says.
    toolsets: Array.isArray(r.toolsets_allowed) ? r.toolsets_allowed.filter((x) => MCP_TOOLSETS.includes(x)) : [...MCP_TOOLSETS],
    keyMaxDays: Number(r.key_max_days) || 90,
  };
};

const toKey = (raw) => {
  const k = rec(raw);
  return { id: str(k.id), name: str(k.keyLabel), hint: str(k.keyHint), scope: k.scope === 'mcp' ? 'mcp' : 'mcp-read', expiresAt: str(k.expiresAtUtc) || null, lastUsedAt: str(k.lastUsedAtUtc) || null, expired: k.isExpired === true };
};

export const mcpApi = {
  async status() { return toStatus(await authed('/playground/mcp')); },
  /** Admins only; anyone else gets an error (403), which the screen reads as "not an admin". */
  async settings() { return toSettings(await authed('/mcp/settings')); },
  /** Saves the organization switch, keeping the roles as they are (roles are set on the web). */
  async save(saved, form) {
    const body = {
      acknowledge_notice: Boolean(form.enabled && !saved.enabled && form.acknowledged),
      enabled: form.enabled,
      read_only_keys: form.readOnlyKeys,
      roles: saved.roles.filter((r) => r.allowed).map((r) => r.id),
      toolsets_allowed: [...form.toolsets],
    };
    return toSettings(await authed('/mcp/settings', { method: 'PUT', body }));
  },
  async myKeys() {
    return list(rec(await authed('/playground/keys')).keys).filter((k) => rec(k).scope === 'mcp' || rec(k).scope === 'mcp-read').map(toKey).filter((k) => k.id);
  },
  /** Returns the secret once. */
  async createKey({ name, scope, daysValid }) {
    const d = rec(await authed('/playground/keys', { method: 'POST', body: { name, scope, daysValid } }));
    const apiKey = str(d.apiKey);
    if (!apiKey) throw new ApiError(0, 'No key in the answer');
    return apiKey;
  },
  async revokeKey(id) { await authed('/playground/keys/' + encodeURIComponent(id), { method: 'DELETE' }); },
};

/** Setup for each assistant. Every snippet reads the key from an environment variable, never the key itself. */
export function setupSnippet(client, url, signIn) {
  if (signIn && client === 'claude') return `claude mcp add --transport http ezofis ${url}`;
  if (signIn && client === 'copilot') return JSON.stringify({ servers: { ezofis: { type: 'http', url } } }, null, 2);
  if (client === 'claude') return `claude mcp add --transport http ezofis ${url} --header "Authorization: Bearer \${${MCP_KEY_ENV}}"`;
  if (client === 'codex') return ['# ~/.codex/config.toml', '[mcp_servers.ezofis]', `url = "${url}"`, `bearer_token_env_var = "${MCP_KEY_ENV}"`].join('\n');
  return JSON.stringify({ servers: { ezofis: { headers: { Authorization: `Bearer \${env:${MCP_KEY_ENV}}` }, type: 'http', url } } }, null, 2);
}

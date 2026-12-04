import type { ApiClient, Caller } from './api.js';
import type { Catalog, CatalogTool } from './catalog.js';
import { keyHash } from './crypto.js';
import { mapApiError, type ToolError } from './errors.js';

/**
 * What the server learns at connect time from `GET /api/mcp/session` (design sections 4.5 and 9.5).
 * The API may answer in snake_case or camelCase; `normalizeSession` accepts both.
 */
export interface EzofisSession {
  person: { name: string; email: string };
  organization: { name: string; environment: string };
  key: { scope: 'mcp' | 'mcp-read'; expires_at: string | null; hint: string | null };
  /** Toolsets the organization allows. `null`: all. */
  toolsets_allowed: string[] | null;
  /** The person's stored choice. `null`: never chosen, so the defaults apply. */
  toolsets_chosen: string[] | null;
  permissions: { is_admin: boolean; agent_builder_actions: string[]; categories: string[] };
  features: Record<string, boolean>;
  /** OAuth connections only: stays the same when the access token is refreshed. */
  connection_id?: string | null;
}

type Json = Record<string, unknown>;

function pick(obj: unknown, ...names: string[]): unknown {
  if (!obj || typeof obj !== 'object') return undefined;
  const o = obj as Json;
  for (const n of names) if (o[n] !== undefined) return o[n];
  return undefined;
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function strList(v: unknown): string[] | null {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
}

export function normalizeSession(body: unknown): EzofisSession {
  const person = pick(body, 'person', 'user');
  const org = pick(body, 'organization', 'organisation', 'tenant');
  const key = pick(body, 'key');
  const toolsets = pick(body, 'toolsets');
  const perms = pick(body, 'permissions');
  const features = pick(body, 'features', 'feature_flags', 'featureFlags');
  const scope = pick(key, 'read_only', 'readOnly') === true ? 'mcp-read' : str(pick(key, 'scope') ?? pick(body, 'scope'), 'mcp-read');
  return {
    connection_id: str(pick(body, 'connection_id', 'connectionId')) || null,
    person: { name: str(pick(person, 'name', 'displayName', 'display_name')), email: str(pick(person, 'email')) },
    organization: {
      name: str(pick(org, 'name')),
      environment: str(pick(org, 'environment', 'env'), 'app'),
    },
    key: {
      // Anything unknown is treated as read-only: the safe side.
      scope: scope === 'mcp' ? 'mcp' : 'mcp-read',
      expires_at: (pick(key, 'expires_at', 'expiresAt', 'expiresAtUtc') as string | undefined) ?? null,
      hint: (pick(key, 'hint', 'key_hint', 'keyHint') as string | undefined) ?? null,
    },
    toolsets_allowed: strList(pick(toolsets, 'allowed') ?? pick(body, 'toolsets_allowed', 'toolsetsAllowed')),
    toolsets_chosen: strList(pick(toolsets, 'chosen') ?? pick(body, 'toolsets_chosen', 'toolsetsChosen')),
    permissions: {
      is_admin: pick(perms, 'is_admin', 'isAdmin') === true,
      agent_builder_actions: strList(pick(perms, 'agent_builder_actions', 'agentBuilderActions')) ?? [],
      categories: strList(pick(perms, 'categories', 'permission_categories', 'permissionCategories')) ?? [],
    },
    features: (features && typeof features === 'object' ? features : {}) as Record<string, boolean>,
  };
}

/** `/api/mcp/session` answers cached 30 s per key per instance (design 4.5). */
export class SessionCache {
  private readonly entries = new Map<string, { at: number; session: EzofisSession }>();

  constructor(
    private readonly api: ApiClient,
    private readonly ttlMs: number,
  ) {}

  async get(caller: Caller, tool = 'ezofis_session'): Promise<{ session: EzofisSession } | { error: ToolError }> {
    const k = keyHash(caller.key);
    const hit = this.entries.get(k);
    if (hit && Date.now() - hit.at < this.ttlMs) return { session: hit.session };
    const res = await this.api.call(caller, { method: 'GET', path: '/api/mcp/session', tool, retryRead: true });
    if (!res.ok) return { error: mapApiError(res.status, res.body, res.headers.get('retry-after')) };
    const session = normalizeSession(res.body);
    this.entries.set(k, { at: Date.now(), session });
    return { session };
  }

  invalidate(key: string): void {
    this.entries.delete(keyHash(key));
  }
}

/**
 * Toolset of the guided tools that serve several toolsets (the file tools, design 5.5). It is never switched off for an
 * organization: the API serves those routes as built-in ones and checks the target of each call.
 */
export const SHARED_TOOLSET = 'files';

/** Toolsets the organization lets this person use. */
export function allowedToolsets(catalog: Catalog, s: EzofisSession): string[] {
  const all = catalog.toolsets.map((t) => t.name);
  return s.toolsets_allowed ? all.filter((t) => s.toolsets_allowed!.includes(t)) : all;
}

/** Toolsets whose tools are listed: the connection pin, else the stored choice, else the defaults; always within the allowed ones. */
export function activeToolsets(catalog: Catalog, s: EzofisSession, pinned: string[] | null): string[] {
  const allowed = allowedToolsets(catalog, s);
  const chosen = pinned ?? s.toolsets_chosen ?? catalog.defaultToolsets();
  return chosen.filter((t) => allowed.includes(t));
}

/**
 * Why the person could not call this tool, or null when they possibly can (design 4.5). The API still checks every call;
 * this only keeps tools out of the list that would certainly be refused.
 */
export function whyNotCallable(catalog: Catalog, s: EzofisSession, tool: CatalogTool): { error: string; message: string } | null {
  const m = catalog.meta(tool);
  if (m.toolset !== SHARED_TOOLSET && !allowedToolsets(catalog, s).includes(m.toolset)) {
    return { error: 'toolset_off_for_organization', message: `The ${m.toolset} toolset is switched off for ${s.organization.name || 'the organization'}.` };
  }
  if (s.key.scope === 'mcp-read' && m.safety !== 'read') {
    return { error: 'read_only_key', message: 'This key is read-only; this tool changes things or uses credits.' };
  }
  if (m.admin_only && !s.permissions.is_admin) {
    return { error: 'forbidden', message: 'Only administrators can use this tool.' };
  }
  if (m.required_action && !s.permissions.is_admin && !s.permissions.agent_builder_actions.includes(m.required_action)) {
    return { error: 'forbidden', message: `This needs the Agent Builder "${m.required_action}" action.` };
  }
  return null;
}

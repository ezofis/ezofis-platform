import { axiosV6 } from '../axios'

/**
 * MCP (coding assistants) settings and keys: the browser side of
 * docs/architecture/mcp-server-design.md, sections 4.1, 4.4 and 9.5.
 *
 * - `/mcp/settings`, `/mcp/keys`, `/mcp/activity`: Admin only. The
 *   server refuses them for anyone else and for every API key.
 * - "My MCP keys" use the existing `/playground/keys` routes with the new
 *   scopes `mcp` and `mcp-read` (1 to 90 days).
 *
 * The secret of a new key is only ever returned by `createMyKey`. It is never
 * cached, stored or logged here; the caller shows it once and drops it.
 */

export type McpKeyScope = 'mcp' | 'mcp-read'

/** The toolsets of design section 5.5, in the order the page lists them. */
export const MCP_TOOLSETS = [
  'account',
  'agents',
  'requests',
  'documents',
  'workflow_design',
  'forms',
  'portals',
  'sign',
  'connectors',
  'reports',
  'admin',
] as const

export interface McpActivityItem {
  at: string
  client: null | string
  /** HTTP status of the call; 0 when unknown. */
  status: number
  tool: string
  user: string
}

export type McpErrorCode =
  | 'forbidden'
  | 'invalid'
  | 'mcp_disabled'
  | 'mcp_not_allowed'
  | 'notice_not_acknowledged'
  | 'read_only_key'
  | 'unknown'

export interface McpMyKey {
  createdAt: null | string
  expiresAt: null | string
  hint: string
  id: string
  isExpired: boolean
  lastUsedAt: null | string
  name: string
  scope: McpKeyScope
}

export interface McpOrgKey {
  client: null | string
  createdAt: null | string
  expiresAt: null | string
  hint: string
  id: string
  lastUsedAt: null | string
  name: string
  ownerEmail: string
  ownerName: string
  scope: McpKeyScope
}

export interface McpRole {
  /** True when the role holds the `mcp` permission ("Use MCP"). */
  allowed: boolean
  id: string
  name: string
}

export interface McpSettings {
  acknowledgedAt: null | string
  acknowledgedBy: null | string
  enabled: boolean
  /** False when EZOFIS has MCP switched off for the whole platform. */
  platformEnabled: boolean
  readOnlyKeys: boolean
  /** Every role of the organization, with whether it may use MCP. */
  roles: McpRole[]
  /** The toolsets people in this organization may use. */
  toolsetsAllowed: McpToolset[]
}

/** PUT /mcp/settings. `acknowledge_notice` is true only when the admin ticked the notice in this save. */
export interface McpSettingsUpdate {
  acknowledge_notice: boolean
  enabled: boolean
  read_only_keys?: boolean
  /** Ids of the roles that may use MCP. */
  roles?: string[]
  toolsets_allowed?: McpToolset[]
}

/** GET /playground/mcp: whether AI tools can connect to this organization now, for any signed-in user. */
export interface McpStatus {
  /** The caller's role has "Use MCP" (and MCP is on for the organization). */
  canUse: boolean
  environment: 'live' | 'sandbox'
  /** False on a Live App whose trial ended or is locked: keys (and so MCP) need a plan there. */
  keysAllowed: boolean
  organizationEnabled: boolean
  platformEnabled: boolean
  readOnlyKeys: boolean
  /** An AI tool can connect now. */
  ready: boolean
  /** Only sent when ready. */
  serverUrl: null | string
  /** Browser sign-in (OAuth) is on, so tools can connect without a key. */
  signIn: boolean
}

export type McpToolset = (typeof MCP_TOOLSETS)[number]

export const normalizeMcpStatus = (raw: unknown): McpStatus => {
  const r = rec(raw)
  return {
    canUse: r.canUse === true,
    environment:
      str(r.environment).toLowerCase() === 'sandbox' ? 'sandbox' : 'live',
    keysAllowed: r.keysAllowed !== false,
    organizationEnabled: r.organizationEnabled === true,
    platformEnabled: r.platformEnabled === true,
    readOnlyKeys: r.readOnlyKeys === true,
    ready: r.ready === true,
    serverUrl: strOrNull(r.serverUrl),
    signIn: r.signIn === true,
  }
}

export class McpError extends Error {
  constructor(
    public code: McpErrorCode,
    public status: number,
    /** The server's own sentence, when it sent one. */
    public serverMessage = '',
  ) {
    super(code)
    this.name = 'McpError'
  }
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown) =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : ''
const strOrNull = (v: unknown) => str(v) || null
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export const isMcpScope = (v: unknown): v is McpKeyScope =>
  v === 'mcp' || v === 'mcp-read'

const scopeOf = (v: unknown): McpKeyScope => (v === 'mcp' ? 'mcp' : 'mcp-read')

const isToolset = (v: unknown): v is McpToolset =>
  (MCP_TOOLSETS as readonly unknown[]).includes(v)

export const normalizeMcpSettings = (raw: unknown): McpSettings => {
  const r = rec(raw)
  const toolsets = r.toolsets_allowed
  return {
    acknowledgedAt: strOrNull(r.acknowledged_at),
    acknowledgedBy: strOrNull(r.acknowledged_by),
    enabled: r.enabled === true,
    platformEnabled: r.platform_enabled !== false,
    readOnlyKeys: r.read_only_keys === true,
    roles: list(r.roles)
      .map((x) => {
        const role = rec(x)
        return {
          allowed: role.allowed === true,
          id: str(role.id),
          name: str(role.name) || str(role.id),
        }
      })
      .filter((role) => role.id),
    // Missing means "all", as the design's default says.
    toolsetsAllowed: Array.isArray(toolsets)
      ? toolsets.filter(isToolset)
      : [...MCP_TOOLSETS],
  }
}

export const normalizeMcpOrgKeys = (raw: unknown): McpOrgKey[] =>
  list(Array.isArray(raw) ? raw : rec(raw).keys)
    .map((x) => {
      const k = rec(x)
      // The API sends the owner's email; an object {name, email} is read too.
      const owner =
        typeof k.owner === 'string' ? { email: k.owner } : rec(k.owner)
      return {
        client: strOrNull(k.client),
        createdAt: strOrNull(k.created_at),
        expiresAt: strOrNull(k.expires_at),
        hint: str(k.hint),
        id: str(k.id),
        lastUsedAt: strOrNull(k.last_used_at),
        name: str(k.name),
        ownerEmail: str(owner.email),
        ownerName: str(owner.name) || str(owner.email),
        scope: scopeOf(k.scope),
      }
    })
    .filter((k) => k.id)

export const normalizeMcpActivity = (raw: unknown): McpActivityItem[] =>
  list(Array.isArray(raw) ? raw : (rec(raw).calls ?? rec(raw).items)).map(
    (x) => {
      const a = rec(x)
      return {
        at: str(a.at),
        client: strOrNull(a.client),
        status: typeof a.status === 'number' ? a.status : 0,
        tool: str(a.tool),
        user: str(a.person) || str(a.user),
      }
    },
  )

/** The person's own keys from `/playground/keys`, MCP scopes only. */
export const normalizeMyMcpKeys = (raw: unknown): McpMyKey[] =>
  list(rec(raw).keys)
    .map(rec)
    .filter((k) => isMcpScope(k.scope))
    .map((k) => ({
      createdAt: strOrNull(k.createdAtUtc),
      expiresAt: strOrNull(k.expiresAtUtc),
      hint: str(k.keyHint),
      id: str(k.id),
      isExpired: k.isExpired === true,
      lastUsedAt: strOrNull(k.lastUsedAtUtc),
      name: str(k.keyLabel),
      scope: scopeOf(k.scope),
    }))

const KNOWN_CODES: McpErrorCode[] = [
  'mcp_disabled',
  'mcp_not_allowed',
  'notice_not_acknowledged',
  'read_only_key',
]

export const toMcpError = (e: unknown): McpError => {
  if (e instanceof McpError) return e
  const response = rec(rec(e).response)
  const status = Number(response.status) || 0
  const data = rec(response.data)
  const named = [data.code, data.error].find(
    (c): c is McpErrorCode =>
      typeof c === 'string' && KNOWN_CODES.includes(c as McpErrorCode),
  )
  const code: McpErrorCode =
    named ??
    (status === 400 || status === 422
      ? 'invalid'
      : status === 403
        ? 'forbidden'
        : 'unknown')
  const message = str(data.message) || (named ? '' : str(data.error))
  return new McpError(code, status, message)
}

const call = async <T>(run: () => Promise<T>) => {
  try {
    return await run()
  } catch (e) {
    throw toMcpError(e)
  }
}

export const mcpApi = {
  activity: (limit = 100) =>
    call(async () => {
      const { data } = await axiosV6.get('/mcp/activity', {
        params: { limit },
      })
      return normalizeMcpActivity(data)
    }),
  /**
   * Creates one of the person's own MCP keys. The answer is the only place
   * the secret ever appears: show it once, never store or log it.
   */
  createMyKey: (body: {
    daysValid: number
    name: string
    scope: McpKeyScope
  }) =>
    call(async () => {
      const { data } = await axiosV6.post('/playground/keys', body)
      const apiKey = str(rec(data).apiKey)
      if (!apiKey) throw new McpError('unknown', 0)
      return { apiKey }
    }),
  listMyKeys: () =>
    call(async () => {
      const { data } = await axiosV6.get('/playground/keys')
      return normalizeMyMcpKeys(data)
    }),
  listOrgKeys: () =>
    call(async () => {
      const { data } = await axiosV6.get('/mcp/keys')
      return normalizeMcpOrgKeys(data)
    }),
  revokeAllOrgKeys: () =>
    call(async () => {
      await axiosV6.post('/mcp/keys/revoke-all')
    }),
  revokeMyKey: (id: string) =>
    call(async () => {
      await axiosV6.delete(`/playground/keys/${encodeURIComponent(id)}`)
    }),
  revokeOrgKey: (id: string) =>
    call(async () => {
      await axiosV6.delete(`/mcp/keys/${encodeURIComponent(id)}`)
    }),
  /** For every signed-in user: is MCP on, and may this person use it? */
  status: () =>
    call(async () => {
      const { data } = await axiosV6.get('/playground/mcp')
      return normalizeMcpStatus(data)
    }),
  updateSettings: (body: McpSettingsUpdate) =>
    call(async () => {
      const { data } = await axiosV6.put('/mcp/settings', body)
      return normalizeMcpSettings(data)
    }),
  getSettings: () =>
    call(async () => {
      const { data } = await axiosV6.get('/mcp/settings')
      return normalizeMcpSettings(data)
    }),
}

export const mcpKeys = {
  activity: ['mcp', 'activity'] as const,
  myKeys: ['mcp', 'my-keys'] as const,
  orgKeys: ['mcp', 'org-keys'] as const,
  status: ['mcp', 'status'] as const,
  settings: ['mcp', 'settings'] as const,
}

/** Longest a key may live (design 4.1, `Mcp__KeyMaxDays`). */
export const MCP_KEY_MAX_DAYS = 90

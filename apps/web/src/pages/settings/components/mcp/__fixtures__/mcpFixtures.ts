/**
 * Answers of the `/api/mcp/*` and `/api/playground/keys` routes as the design
 * (docs/architecture/mcp-server-design.md, section 9.5) describes them. Used by
 * the tests until the API slice (S1) is merged; test data only (@example.com).
 */

export const settingsOff = {
  acknowledged_at: null,
  acknowledged_by: null,
  enabled: false,
  key_max_days: 90,
  platform_enabled: true,
  read_only_keys: false,
  roles: [
    { allowed: false, id: 'r-admin', name: 'Tenant Admin' },
    { allowed: false, id: 'r-dev', name: 'Developers' },
    { allowed: false, id: 'r-ops', name: 'Operations' },
  ],
  toolsets_allowed: null,
}

export const settingsOn = {
  acknowledged_at: '2026-11-20T09:30:00Z',
  acknowledged_by: 'Jordan Lee',
  enabled: true,
  key_max_days: 90,
  platform_enabled: true,
  read_only_keys: true,
  roles: [
    { allowed: false, id: 'r-admin', name: 'Tenant Admin' },
    { allowed: true, id: 'r-dev', name: 'Developers' },
    { allowed: false, id: 'r-ops', name: 'Operations' },
  ],
  toolsets_allowed: ['account', 'agents', 'documents', 'unknown_toolset'],
}

export const orgKeys = {
  keys: [
    {
      client: 'claude-code',
      created_at: '2026-11-21T10:00:00Z',
      expires_at: '2027-02-19T10:00:00Z',
      hint: 'ezm_…a1b2',
      id: 'k1',
      last_used_at: '2026-11-25T16:00:00Z',
      name: 'Laptop',
      owner: 'jordan.lee@example.com',
      scope: 'mcp-read',
    },
    {
      client: null,
      created_at: '2026-11-22T10:00:00Z',
      expires_at: '2026-12-22T10:00:00Z',
      hint: 'ezm_…c3d4',
      id: 'k2',
      last_used_at: null,
      name: 'CI',
      owner: 'sam.kim@example.com',
      scope: 'mcp',
    },
  ],
}

export const activity = {
  calls: [
    {
      at: '2026-11-25T16:00:00Z',
      client: 'claude-code',
      person: 'jordan.lee@example.com',
      status: 200,
      tool: 'docs_query',
    },
    {
      at: '2026-11-25T15:59:00Z',
      client: 'codex',
      person: 'sam.kim@example.com',
      status: 403,
      tool: 'doc_delete_permanently',
    },
  ],
}

/** GET /api/playground/keys: one public-API key and two MCP keys. */
export const playgroundKeys = {
  keys: [
    {
      createdAtUtc: '2026-11-01T10:00:00Z',
      expiresAtUtc: null,
      id: 'p1',
      isExpired: false,
      keyHint: 'pg_…9999',
      keyLabel: 'Invoice import script',
      lastUsedAtUtc: null,
      scope: 'read',
    },
    {
      createdAtUtc: '2026-11-21T10:00:00Z',
      expiresAtUtc: '2027-02-19T10:00:00Z',
      id: 'k1',
      isExpired: false,
      keyHint: 'ezm_…a1b2',
      keyLabel: 'Laptop',
      lastUsedAtUtc: '2026-11-25T16:00:00Z',
      scope: 'mcp-read',
    },
    {
      createdAtUtc: '2026-08-01T10:00:00Z',
      expiresAtUtc: '2026-10-30T10:00:00Z',
      id: 'k3',
      isExpired: true,
      keyHint: 'ezm_…e5f6',
      keyLabel: 'Old desktop',
      lastUsedAtUtc: null,
      scope: 'mcp',
    },
  ],
}

/** A made-up secret for tests; not a real key. */
export const createdKey = {
  apiKey: 'ezm_test-only-not-a-real-key',
  key: { id: 'k9', keyHint: 'ezm_…0000', scope: 'mcp-read' },
  message: 'Copy this key now. It is not shown again.',
}

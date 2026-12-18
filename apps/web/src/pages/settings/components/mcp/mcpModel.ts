import {
  MCP_TOOLSETS,
  type McpSettings,
  type McpSettingsUpdate,
  type McpToolset,
} from '@/api/v6/mcp'

/** The hosted EZOFIS MCP server (design section 0). */
export const MCP_SERVER_URL = 'https://mcp.ezofis.com/mcp'

/** The environment variable every setup snippet reads the key from. */
export const MCP_KEY_ENV = 'EZOFIS_MCP_KEY'

export interface McpSettingsForm {
  /** The admin ticked the notice in this edit (needed to switch MCP on). */
  acknowledged: boolean
  enabled: boolean
  readOnlyKeys: boolean
  roleIds: string[]
  toolsets: McpToolset[]
}

export const fromSettings = (s: McpSettings): McpSettingsForm => ({
  acknowledged: false,
  enabled: s.enabled,
  readOnlyKeys: s.readOnlyKeys,
  roleIds: s.roles.filter((r) => r.allowed).map((r) => r.id),
  toolsets: MCP_TOOLSETS.filter((x) => s.toolsetsAllowed.includes(x)),
})

const sameSet = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x) => b.includes(x))

export const isDirty = (s: McpSettings, f: McpSettingsForm) => {
  const saved = fromSettings(s)
  return (
    saved.enabled !== f.enabled ||
    saved.readOnlyKeys !== f.readOnlyKeys ||
    !sameSet(saved.roleIds, f.roleIds) ||
    !sameSet(saved.toolsets, f.toolsets)
  )
}

/** Switching MCP on (from off) needs the notice ticked in this edit. */
export const needsNotice = (s: McpSettings, f: McpSettingsForm) =>
  f.enabled && !s.enabled

export const canSave = (s: McpSettings, f: McpSettingsForm) =>
  isDirty(s, f) && (!needsNotice(s, f) || f.acknowledged)

export const toUpdate = (
  s: McpSettings,
  f: McpSettingsForm,
): McpSettingsUpdate => ({
  acknowledge_notice: needsNotice(s, f) && f.acknowledged,
  enabled: f.enabled,
  read_only_keys: f.readOnlyKeys,
  roles: [...f.roleIds],
  toolsets_allowed: [...f.toolsets],
})

export const toggle = <T>(items: T[], item: T, on: boolean): T[] =>
  on
    ? items.includes(item)
      ? items
      : [...items, item]
    : items.filter((x) => x !== item)

export type McpClient = 'claude' | 'codex' | 'copilot'

/**
 * Setup for each coding assistant. Every snippet reads the key from
 * `EZOFIS_MCP_KEY`, so the key itself never lands in a file that might be
 * committed (design 4.1 and 11.3). The key is never put in a snippet.
 */
export const setupSnippet = (client: McpClient, url = MCP_SERVER_URL) => {
  if (client === 'claude')
    return `claude mcp add --transport http ezofis ${url} --header "Authorization: Bearer \${${MCP_KEY_ENV}}"`
  if (client === 'codex')
    return [
      '# ~/.codex/config.toml',
      '[mcp_servers.ezofis]',
      `url = "${url}"`,
      `bearer_token_env_var = "${MCP_KEY_ENV}"`,
    ].join('\n')
  return JSON.stringify(
    {
      servers: {
        ezofis: {
          headers: { Authorization: `Bearer \${env:${MCP_KEY_ENV}}` },
          type: 'http',
          url,
        },
      },
    },
    null,
    2,
  )
}

/**
 * Setup that signs in with the browser: the address alone, with no key and no header. Null for an assistant that has
 * no browser sign-in here (it keeps using a key).
 */
export const signInSnippet = (
  client: McpClient,
  url: string,
): null | string => {
  if (client === 'claude')
    return `claude mcp add --transport http ezofis ${url}`
  if (client === 'copilot')
    return JSON.stringify(
      { servers: { ezofis: { type: 'http', url } } },
      null,
      2,
    )
  return null
}

/** How to put the key in the environment variable, without the key itself. */
export const envSnippet = () => `export ${MCP_KEY_ENV}="paste-your-key-here"`

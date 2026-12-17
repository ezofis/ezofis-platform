import { MCP_KEY_ENV } from '@/pages/settings/components/mcp/mcpModel'

export interface McpTool {
  /** Iconify name of the tool's logo. */
  icon: string
  id: McpToolId
  /** Can connect with an MCP key (in an environment variable). */
  key: boolean
  /** Words that name the tool in a connected app or a key name, to mark its tile Connected. */
  match: string[]
  name: string
  /** A shorter name for the tile. */
  short: string
  /** Can connect with browser sign-in (when it is on for this site). */
  signIn: boolean
  /** One-click install from the browser, with sign-in. */
  oneClick?: 'cursor'
}

/** The six AI tools of the team's MCP prototype, in its order. */
export type McpToolId =
  'chatgpt' | 'claude' | 'claude-code' | 'codex' | 'cursor' | 'other'

export const MCP_TOOLS: McpTool[] = [
  {
    icon: 'logos:claude-icon',
    id: 'claude-code',
    key: true,
    match: ['claude code'],
    name: 'Claude Code',
    short: 'Claude Code',
    signIn: true,
  },
  {
    icon: 'logos:claude-icon',
    id: 'claude',
    key: false,
    match: ['claude'],
    name: 'Claude',
    short: 'Claude',
    signIn: true,
  },
  {
    icon: 'logos:openai-icon',
    id: 'chatgpt',
    key: false,
    match: ['chatgpt'],
    name: 'ChatGPT',
    short: 'ChatGPT',
    signIn: true,
  },
  {
    icon: 'simple-icons:openai',
    id: 'codex',
    key: true,
    match: ['codex'],
    name: 'Codex',
    short: 'Codex',
    signIn: false,
  },
  {
    icon: 'simple-icons:cursor',
    id: 'cursor',
    key: true,
    match: ['cursor'],
    name: 'Cursor',
    short: 'Cursor',
    signIn: true,
    oneClick: 'cursor',
  },
  {
    icon: 'simple-icons:modelcontextprotocol',
    id: 'other',
    key: true,
    match: [],
    name: 'Any MCP client',
    short: 'Any MCP client',
    signIn: true,
  },
]

const json = (v: unknown) => JSON.stringify(v, null, 2)

/**
 * What to paste into the tool. With a key, the snippet reads it from EZOFIS_MCP_KEY:
 * the key itself never goes into a snippet (it could end up in a committed file).
 */
export const mcpToolSnippet = (
  id: McpToolId,
  url: string,
  withKey: boolean,
) => {
  const header = withKey
    ? { headers: { Authorization: `Bearer \${env:${MCP_KEY_ENV}}` } }
    : {}
  switch (id) {
    case 'chatgpt':
    case 'claude':
      return url
    case 'claude-code':
      return `claude mcp add --transport http ezofis ${url}${
        withKey ? ` --header "Authorization: Bearer \${${MCP_KEY_ENV}}"` : ''
      }`
    case 'codex':
      return [
        '# ~/.codex/config.toml',
        '[mcp_servers.ezofis]',
        `url = "${url}"`,
        `bearer_token_env_var = "${MCP_KEY_ENV}"`,
      ].join('\n')
    case 'cursor':
    case 'other':
      return json({ mcpServers: { ezofis: { url, ...header } } })
  }
}

/** Opens the tool with EZOFIS filled in; the person then signs in once. */
export const mcpOneClickLink = (_kind: 'cursor', url: string) =>
  `cursor://anysphere.cursor-deeplink/mcp/install?name=ezofis&config=${encodeURIComponent(
    btoa(JSON.stringify({ url })),
  )}`

/** True when a connected app's or key's name points at this tool. */
export const namesTool = (tool: McpTool, name: string) => {
  const n = name.toLowerCase()
  // "Claude" alone must not also light up for "Claude Code".
  if (tool.id === 'claude' && n.includes('claude code')) return false
  return tool.match.some((m) => n.includes(m))
}

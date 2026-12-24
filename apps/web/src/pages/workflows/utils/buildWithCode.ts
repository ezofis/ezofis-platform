/**
 * "Build with code" (MCP) is UI only for now: the setup guide shows how a
 * coding agent would connect, but no key is made and nothing is called.
 * Turn this off to hide the header button and the panel.
 */
export const BUILD_WITH_CODE_ENABLED = false

/** Where the EZOFIS MCP server will live. Shown in the setup snippets only. */
export const MCP_URL = 'https://mcp.ezofis.com/workflows'

/** A sample key shape for the guide. Never a real key. */
export const SAMPLE_KEY = 'ezk_test_••••••••••••••••'

export type CodingApp = 'claude' | 'copilot' | 'cursor' | 'other' | 'windsurf'

/** `icon` is the app's own logo (Iconify name); `mono` logos take the text colour. */
export const CODING_APPS: {
  icon: string
  id: CodingApp
  mono?: boolean
  name: string
}[] = [
  { icon: 'logos:claude-icon', id: 'claude', name: 'Claude Code' },
  { icon: 'simple-icons:cursor', id: 'cursor', mono: true, name: 'Cursor' },
  { icon: 'logos:github-copilot', id: 'copilot', name: 'GitHub Copilot' },
  {
    icon: 'simple-icons:windsurf',
    id: 'windsurf',
    mono: true,
    name: 'Windsurf',
  },
  {
    icon: 'simple-icons:modelcontextprotocol',
    id: 'other',
    mono: true,
    name: 'Other MCP client',
  },
]

const auth = '"Authorization": "Bearer ${env:EZOFIS_API_KEY}"'

/** The MCP setup for each app. Code, so not translated. */
export const MCP_SNIPPETS: Record<CodingApp, string> = {
  claude: `export EZOFIS_API_KEY=ezk_test_…\nclaude mcp add --transport http ezofis ${MCP_URL} \\\n  --header "Authorization: Bearer $EZOFIS_API_KEY"`,
  copilot: `{\n  "servers": {\n    "ezofis": {\n      "type": "http",\n      "url": "${MCP_URL}",\n      "headers": { ${auth} }\n    }\n  }\n}`,
  cursor: `{\n  "mcpServers": {\n    "ezofis": {\n      "url": "${MCP_URL}",\n      "headers": { ${auth} }\n    }\n  }\n}`,
  other: `URL        ${MCP_URL}\nTransport  Streamable HTTP\nAuth       Authorization: Bearer <EZOFIS_API_KEY>`,
  windsurf: `{\n  "mcpServers": {\n    "ezofis": {\n      "serverUrl": "${MCP_URL}",\n      "headers": { ${auth} }\n    }\n  }\n}`,
}

/** Where the snippet goes, per app. File paths, so not translated. */
export const MCP_FILES: Partial<Record<CodingApp, string>> = {
  copilot: '.vscode/mcp.json',
  cursor: '.cursor/mcp.json',
  windsurf: '~/.codeium/windsurf/mcp_config.json',
}

/** How to add the EZOFIS skill file, per app. */
export const SKILL_SNIPPETS: Record<CodingApp, string> = {
  claude:
    'mkdir -p .claude/skills && unzip ezofis-workflows.zip -d .claude/skills/',
  copilot:
    'cp ezofis-workflows/SKILL.md .github/instructions/ezofis-workflows.instructions.md',
  cursor:
    'mkdir -p .cursor/rules && cp ezofis-workflows/SKILL.md .cursor/rules/ezofis-workflows.mdc',
  other: 'cp ezofis-workflows/SKILL.md <your-rules-folder>/',
  windsurf: 'cp ezofis-workflows/SKILL.md .windsurf/rules/ezofis-workflows.md',
}

export const MCP_SCOPES = [
  'workflows:read',
  'drafts:write',
  'tables:read',
  'requests:read',
] as const
export type McpScope = (typeof MCP_SCOPES)[number]

export const MCP_TOOLS = [
  'list_workflows',
  'get_workflow',
  'create_draft',
  'add_step',
  'update_step',
  'validate_draft',
  'list_tables',
  'list_agents',
] as const

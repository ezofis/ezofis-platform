import { useLingui } from '@lingui/react/macro'
import type { McpErrorCode, McpKeyScope, McpToolset } from '@/api/v6/mcp'
import { formatUtcToLocalDateTime } from '@/utils/utcDate'

/** Translated names and sentences shared by the MCP settings parts. */
export default function useMcpLabels() {
  const { t } = useLingui()

  const toolset: Record<McpToolset, string> = {
    account: t`Account`,
    admin: t`Admin`,
    agents: t`Agents`,
    connectors: t`Connectors and email intake`,
    documents: t`Documents`,
    forms: t`Forms`,
    portals: t`Portals`,
    reports: t`Reports and dashboards`,
    requests: t`Requests`,
    sign: t`Sign requests`,
    workflow_design: t`Workflow design`,
  }

  const scope = (s: McpKeyScope) =>
    s === 'mcp' ? t`Read and write` : t`Read only`

  /** The app's date and time format, e.g. 10-Dec-2026 01:06 PM, in local time. */
  const date = (value: null | string) =>
    formatUtcToLocalDateTime(value, t`Never`)

  const result = (status: number) =>
    status >= 200 && status < 300
      ? t`OK`
      : status === 401 || status === 403
        ? t`Refused`
        : status === 429
          ? t`Too many calls`
          : status
            ? t`Failed (${status})`
            : t`Unknown`

  const error = (code: McpErrorCode, fallback: string) => {
    switch (code) {
      case 'forbidden':
        return t`You are not allowed to do this.`
      case 'mcp_disabled':
        return t`MCP is switched off for your organization. Ask a Tenant Admin to switch it on.`
      case 'mcp_not_allowed':
        return t`Your role may not use MCP. Ask a Tenant Admin to add it under Settings > MCP.`
      case 'notice_not_acknowledged':
        return t`Read and accept the notice before switching MCP on.`
      case 'read_only_key':
        return t`Your organization allows only read-only MCP keys.`
      default:
        return fallback
    }
  }

  return { date, error, result, scope, toolset }
}

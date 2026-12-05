import { useLingui } from '@lingui/react/macro'
import ConnectedApps from '@/pages/oauth/ConnectedApps'
import SettingsPageHeader from '../SettingsPageHeader'
import McpActivity from './McpActivity'
import McpConnectSteps from './McpConnectSteps'
import McpMyKeys from './McpMyKeys'
import McpOrganizationSettings from './McpOrganizationSettings'
import McpOrgKeys from './McpOrgKeys'
import useMcpSignInUrl from './useMcpSignInUrl'

interface Props {
  /** Tenant Admins also see the organization settings, all keys and activity. */
  isTenantAdmin: boolean
  onBack: () => void
  onOpenAudit?: () => void
}

/**
 * Settings > MCP (coding assistants), design 4.4: the organization switch and
 * its limits (Tenant Admins only), then "My MCP keys" for everyone who opens it.
 */
export default function McpSettings({
  isTenantAdmin,
  onBack,
  onOpenAudit,
}: Props) {
  const { t } = useLingui()
  const signInUrl = useMcpSignInUrl()

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <SettingsPageHeader title={t`MCP (coding assistants)`} onBack={onBack} />
      <main
        className='ez-scrollbar min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] px-4 py-4'
        data-testid='mcp-settings'
      >
        <div className='mx-auto max-w-4xl space-y-8'>
          <div>
            <h1 className='text-16 font-semibold text-gray-12'>{t`MCP (coding assistants)`}</h1>
            <p className='text-13 text-gray-10'>
              {t`Let coding assistants such as Claude Code, Codex and GitHub Copilot use EZOFIS for you, with your permissions.`}
            </p>
          </div>
          {signInUrl ? <McpConnectSteps url={signInUrl} /> : null}
          {isTenantAdmin ? (
            <div className='space-y-8' data-testid='mcp-admin'>
              <McpOrganizationSettings />
              <McpOrgKeys />
              <McpActivity onOpenAudit={onOpenAudit} />
            </div>
          ) : null}
          <McpMyKeys />
          <ConnectedApps />
        </div>
      </main>
    </div>
  )
}

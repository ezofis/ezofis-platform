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
 * its limits (Tenant Admins only) and "My MCP keys" for everyone who opens it.
 * Where browser sign-in is on, it comes first and keys are folded away.
 */
export default function McpSettings({
  isTenantAdmin,
  onBack,
  onOpenAudit,
}: Props) {
  const { t } = useLingui()
  // undefined while loading, null when browser sign-in is off.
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
          {signInUrl ? (
            <>
              <ConnectedApps />
              <details data-testid='mcp-keys-advanced'>
                <summary className='cursor-pointer text-13 font-semibold text-gray-12'>
                  {t`Keys for other assistants, scripts and automation`}
                </summary>
                <p className='mt-1 mb-3 text-12 text-gray-10'>
                  {t`You only need a key where nobody can sign in, or your assistant cannot connect by signing in.`}
                </p>
                <McpMyKeys />
              </details>
            </>
          ) : signInUrl === null ? (
            <>
              <McpMyKeys />
              <ConnectedApps />
            </>
          ) : null}
        </div>
      </main>
    </div>
  )
}

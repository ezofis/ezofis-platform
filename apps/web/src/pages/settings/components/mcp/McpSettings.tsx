import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import Badge from '@/components/base/Badge'
import IconButton from '@/components/base/button/IconButton'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import ConnectedApps from '@/pages/oauth/ConnectedApps'
import {
  type McpSettingsTab,
  OPEN_MCP_TAB_EVENT,
  takeRequestedMcpTab,
} from '@/pages/settings/helpers/openMcpSettings'
import cn from '@/utils/cn'
import SettingsPageHeader from '../SettingsPageHeader'
import McpActivity from './McpActivity'
import McpConnectFlow from './McpConnectFlow'
import { McpGlance, McpGoodToKnow } from './McpGlance'
import McpOrganizationSettings from './McpOrganizationSettings'
import McpOrgKeys from './McpOrgKeys'
import useMcpSignInUrl from './useMcpSignInUrl'

interface Props {
  /** Admins also see the organization settings, all keys and activity. */
  isAdmin: boolean
  onBack: () => void
  onOpenAudit?: () => void
}

type TabId = 'activity' | 'apps' | 'connect' | 'setup'
type View = 'admin' | 'developer'

/**
 * Settings > MCP (coding assistants), design 4.4, in four tabs: Set up (the
 * organization switch and its limits, Admins only), Connect (browser
 * sign-in steps and "My MCP keys"), Connected apps (yours, and every key in the
 * organization for Admins) and Activity (Admins only). Where
 * browser sign-in is on, it comes first and keys are folded away.
 *
 * Every tab stays mounted and only the active one is shown, so an unsaved
 * change in Set up and a key that was just made survive a change of tab.
 */
const requestedTab = (): McpSettingsTab | null => {
  const fromPopup = takeRequestedMcpTab()
  if (fromPopup) return fromPopup
  const q = new URLSearchParams(window.location.search).get('tab')
  return q === 'apps' || q === 'connect' || q === 'setup' ? q : null
}

/** "Connect" is the developer view; only Admins have "Set up". */
const viewFor = (isAdmin: boolean, tab: McpSettingsTab | null): View =>
  isAdmin && tab !== 'connect' ? 'admin' : 'developer'

const tabFor = (isAdmin: boolean, tab: McpSettingsTab | null): TabId =>
  tab === 'apps' ? 'apps' : isAdmin && tab !== 'connect' ? 'setup' : 'connect'

export default function McpSettings({ isAdmin, onBack, onOpenAudit }: Props) {
  const { t } = useLingui()
  // undefined while loading, null when browser sign-in is off.
  const signInUrl = useMcpSignInUrl()
  // Admins can switch between setting MCP up and connecting their own
  // assistant; everyone else only sees the second.
  // A tab asked for by the top-bar pop-up, or by ?tab= in the address.
  const [requested] = useState(() => requestedTab())
  const [view, setView] = useState<View>(() => viewFor(isAdmin, requested))
  const [tab, setTab] = useState<TabId>(() => tabFor(isAdmin, requested))
  // Settings already open: the pop-up announces the tab instead.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const next = (e as CustomEvent<McpSettingsTab>).detail
      takeRequestedMcpTab()
      setView(viewFor(isAdmin, next))
      setTab(tabFor(isAdmin, next))
    }
    window.addEventListener(OPEN_MCP_TAB_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_MCP_TAB_EVENT, onOpen)
  }, [isAdmin])
  const views: { id: View; name: string }[] = [
    { id: 'admin', name: t`I'm an admin` },
    { id: 'developer', name: t`I'm a developer` },
  ]
  // The same query as the set-up step, so it costs no extra call.
  const settings = useQuery({
    enabled: isAdmin,
    queryFn: mcpApi.getSettings,
    queryKey: mcpKeys.settings,
    retry: false,
  })

  const showApps = isAdmin || Boolean(signInUrl)
  const switchView = (next: View) => {
    setView(next)
    setTab(next === 'admin' ? 'setup' : 'connect')
  }
  const withAside = tab === 'setup' || tab === 'connect'
  const panel = (id: TabId) => ({
    hidden: tab !== id,
    id: `mcp-panel-${id}`,
    role: 'tabpanel' as const,
  })

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden [&_label]:leading-normal [&_li]:leading-normal [&_p]:leading-normal [&_td]:leading-normal'>
      <SettingsPageHeader
        title={t`MCP (coding assistants)`}
        actions={
          settings.data ? (
            <Badge
              color={settings.data.enabled ? 'green' : 'gray'}
              label={
                settings.data.enabled
                  ? t`On for your organization`
                  : t`Off for your organization`
              }
            />
          ) : undefined
        }
        leading={
          <>
            <IconButton
              ariaLabel={t`Back`}
              color='gray'
              icon='lucide:arrow-left'
              size='sm'
              variant='ghost'
              onClick={onBack}
            />
            <div className='min-w-0'>
              <h1 className='text-sm font-semibold text-gray-12'>{t`MCP connections`}</h1>
              <p className='text-12 text-gray-10'>
                {t`Let coding assistants such as Claude Code, Codex and GitHub Copilot use EZOFIS for you, with your permissions.`}
              </p>
            </div>
          </>
        }
        onBack={onBack}
      />
      <div className='flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-b border-gray-3 bg-surface px-4'>
        <Tabs value={tab} onChange={(v) => v && setTab(v as TabId)}>
          {view === 'admin' ? (
            <Tab label={t`Set up`} value='setup' />
          ) : (
            <Tab label={t`Connect`} value='connect' />
          )}
          {showApps ? <Tab label={t`Connected apps`} value='apps' /> : null}
          {isAdmin ? <Tab label={t`Activity`} value='activity' /> : null}
        </Tabs>
        {isAdmin ? (
          <InputSegmentedControl
            className='my-2 w-72 max-w-full'
            options={views}
            value={views.find((v) => v.id === view) ?? views[0]}
            onChange={(o) => switchView(o.id as View)}
          />
        ) : null}
      </div>
      <main
        className='ez-scrollbar min-h-0 flex-1 overflow-y-auto bg-[var(--surface)] px-4 py-4'
        data-testid='mcp-settings'
      >
        <div>
          <div
            className={cn(
              'grid items-start gap-3',
              withAside && 'lg:grid-cols-[minmax(0,1fr)_20rem]',
            )}
          >
            <div className='min-w-0'>
              {isAdmin ? (
                <div {...panel('setup')} data-testid='mcp-admin'>
                  <McpOrganizationSettings />
                </div>
              ) : null}

              <div {...panel('connect')} className='space-y-4'>
                <McpConnectFlow />
              </div>

              <div {...panel('apps')} className='space-y-3'>
                {signInUrl !== undefined ? <ConnectedApps /> : null}
                {isAdmin ? <McpOrgKeys /> : null}
              </div>

              {isAdmin ? (
                <div {...panel('activity')}>
                  <McpActivity onOpenAudit={onOpenAudit} />
                </div>
              ) : null}
            </div>

            {withAside ? (
              // lg:pt-8 = the left column's title row (20px) + its 12px gap, so the
              // first side card starts level with the first step card.
              <aside className='space-y-3 lg:pt-8'>
                {isAdmin ? <McpGlance /> : null}
                <McpGoodToKnow
                  kind={tab === 'setup' ? 'admin' : 'connect'}
                  signIn={Boolean(signInUrl)}
                />
              </aside>
            ) : null}
          </div>
        </div>
      </main>
    </div>
  )
}

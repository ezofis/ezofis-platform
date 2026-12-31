import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Activity,
  BadgeDollarSign,
  Bot,
  ChevronRight,
  ClipboardList,
  Code2,
  FileBarChart2,
  FileStack,
  FileText,
  FlaskConical,
  FolderOpen,
  GitFork,
  Globe,
  KeyRound,
  Lock,
  Palette,
  PlugZap,
  Shield,
  Table2,
  UserRoundCheck,
  UserRoundCog,
  Users,
} from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import { getAuditStatus } from '@/api/v6/auditLogs'
import { refreshUserSession } from '@/api/v6/auth'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import { PLAYGROUND_URL } from '@/components/playground/ApiPlayground'
import { useCurrentLicense } from '@/features/license/api'
import SandboxSettings from '@/features/sandbox/SandboxSettings'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useAgentsModule from '@/pages/agents/useAgentsModule'
import ColorPreference from '@/pages/my-account/components/color-preference/ColorPreference'
import ReportBuilderSettingsPage from '@/pages/report-builder/components/ReportBuilderSettingsPage'
import authUserStore from '@/stores/authUserStore'
import { isAdminRole, isAnyPermissionVisible } from '@/utils/sessionPermissions'
import AgentBuilderSettings from './components/AgentBuilderSettings'
import AgentOwnModels from './components/AgentOwnModels'
import AuditLogsEntry from './components/audit-logs/AuditLogsEntry'
import Credits from './components/credits/Credits'
import DelegationSettings from './components/delegation/DelegationSettings'
import DmsSettings from './components/Folders/DmsSettings'
import FormConfiguration from './components/FormConfiguration'
import GroupManagement from './components/GroupManagement'
import LicenseSubscription from './components/license/LicenseSubscription'
import ManageUser from './components/ManageUser'
import McpSettings from './components/mcp/McpSettings'
import PdfTemplatesSettings from './components/pdf-templates/PdfTemplatesSettings'
import PortalConfiguration from './components/PortalConfiguration'
import RolesPermissions from './components/RolesPermissions'
import TablesSettings from './components/tables/TablesSettings'
import WorkflowConfiguration from './components/WorkflowConfiguration'
import {
  createSettingsRootBreadcrumbs,
  markOpenedFromSettings,
} from './helpers/settingsBreadcrumbs'
import {
  OPEN_SETTINGS_PAGE_EVENT,
  RESET_SETTINGS_VIEW_EVENT,
} from './helpers/settingsNavigation'
import useSettingsTopbar from './hooks/useSettingsTopbar'

type SettingsItem = {
  description: string
  href?: string
  icon: React.ElementType
  key: string
  /** Why the card cannot be opened; it is still shown. */
  lockedNote?: string
  /** One or more permission keys; visible if any match. */
  permissionKeys?: string[]
  title: string
}

const SETTINGS_PAGES = new Set([
  'agent-builder',
  'ai-models',
  'audit-monitoring',
  'branding',
  'credit',
  'delegation',
  'folder-configuration',
  'form-configuration',
  'group-management',
  'license',
  'mcp',
  'pdf-templates',
  'playground',
  'portal-configuration',
  'report-builder',
  'roles-permissions',
  'sandbox',
  'settings',
  'tables',
  'user-management',
  'workflow-configuration',
])

const CONFIGURATION_SETTINGS_KEYS = [
  'folder-configuration',
  'form-configuration',
  'workflow-configuration',
  'portal-configuration',
  'report-builder',
  'ai-models',
  'tables',
  'pdf-templates',
  'delegation',
]

const ACCESS_SETTINGS_KEYS = [
  'user-management',
  'group-management',
  'roles-permissions',
]

const PLATFORM_SETTINGS_KEYS = [
  'branding',
  'credit',
  'playground',
  'mcp',
  'audit-monitoring',
  'monitoring',
]

/** Cards kept in the code but not shown: these pages are reached from the sidebar (Agents, Tables). */
const HIDDEN_SETTINGS_CARDS = ['agent-builder', 'tables']

/** Its own section: where you test (Sandbox) and what you pay for (License & Subscription). */
const SUBSCRIPTION_SETTINGS_KEYS = ['license', 'sandbox']

const SETTINGS_PAGE_PERMISSIONS: Record<string, string[]> = {
  'delegation': ['delegation'],
  'folder-configuration': ['folder-create'],
  'form-configuration': ['form'],
  'pdf-templates': ['workflow'],
  'portal-configuration': ['portal'],
  'report-builder': ['report-builder'],
  'tables': ['table-configuration'],
  'workflow-configuration': ['workflow'],
}

const pickSettingsItems = (items: SettingsItem[], keys: string[]) =>
  keys
    .map((key) => items.find((item) => item.key === key))
    .filter((item): item is SettingsItem => Boolean(item))

let isFirstSettingsOpen = true

/** True once, when this browser tab was loaded straight onto /settings (not a reload). */
const takeTypedSettingsAddress = () => {
  if (!isFirstSettingsOpen) return false
  isFirstSettingsOpen = false
  const entry = globalThis.performance?.getEntriesByType?.('navigation')[0] as
    PerformanceNavigationTiming | undefined
  return (
    entry?.type === 'navigate' && new URL(entry.name).pathname === '/settings'
  )
}

export default function SettingsMain() {
  const session = authUserStore((state) => state.session)
  const isAdmin = isAdminRole(session?.role)
  const sessionPermissions = session?.permissionKeys
  // The live answer from the API, so a role changed after sign-in shows up without signing in again.
  const mcpStatus = useQuery({
    queryFn: mcpApi.status,
    queryKey: mcpKeys.status,
    retry: false,
    staleTime: 5 * 60_000,
  })
  // AI Models is not part of the Starter plan.
  const license = useCurrentLicense(isAdmin)
  const canOpenSettingsPage = (page: string) =>
    isAdmin ||
    isAnyPermissionVisible(
      SETTINGS_PAGE_PERMISSIONS[page] || [],
      sessionPermissions,
    )
  const [activePage, setActivePage] = useState<string>(() => {
    // A link straight to a page (e.g. ?page=license&apply=1 from the license email) wins over the last page used.
    const linked = new URLSearchParams(globalThis.location?.search ?? '').get(
      'page',
    )
    // Short names people type for the configuration pages.
    if (linked === 'forms') return 'form-configuration'
    if (linked === 'roles') return 'roles-permissions'
    if (linked === 'users') return 'user-management'
    if (linked === 'groups') return 'group-management'
    if (linked && SETTINGS_PAGES.has(linked)) return linked
    // A link that names a page we don't know shows the main menu, not the last one.
    if (linked) return 'settings'
    // The plain Settings address, typed or bookmarked, opens the main menu. A reload, or coming back
    // from a builder inside the app, still returns to the last page.
    if (takeTypedSettingsAddress()) return 'settings'
    try {
      const stored = sessionStorage.getItem('ezofis_settings_state')
      if (stored) {
        const parsed = JSON.parse(stored)
        if (
          typeof parsed.activePage === 'string' &&
          SETTINGS_PAGES.has(parsed.activePage)
        ) {
          return parsed.activePage
        }
      }
    } catch {
      // ignore
    }
    return 'settings'
  })

  useEffect(() => {
    try {
      sessionStorage.setItem(
        'ezofis_settings_state',
        JSON.stringify({ activePage }),
      )
    } catch {
      // ignore
    }
  }, [activePage])

  // Sidebar re-click on Settings: show the main settings menu.
  useEffect(() => {
    const reset = () => setActivePage('settings')
    window.addEventListener(RESET_SETTINGS_VIEW_EVENT, reset)
    return () => window.removeEventListener(RESET_SETTINGS_VIEW_EVENT, reset)
  }, [])

  // A link from elsewhere (Setup guide, Upgrade buttons) while Settings is already open: jump to that page.
  useEffect(() => {
    const open = (e: Event) => {
      const page = (e as CustomEvent<string>).detail
      if (SETTINGS_PAGES.has(page)) setActivePage(page)
    }
    window.addEventListener(OPEN_SETTINGS_PAGE_EVENT, open)
    return () => window.removeEventListener(OPEN_SETTINGS_PAGE_EVENT, open)
  }, [])

  useEffect(() => {
    if (activePage !== 'playground') return
    // Admins, and roles with "API Playground" on Settings > Roles & Permissions.
    if (
      isAdmin ||
      isAnyPermissionVisible(['api-playground'], sessionPermissions)
    )
      window.open(PLAYGROUND_URL, '_blank')
    setActivePage('settings')
  }, [activePage, isAdmin, sessionPermissions])

  if (activePage === 'user-management') {
    return (
      <SettingsDetailShell>
        <ManageUser onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'roles-permissions') {
    return (
      <SettingsDetailShell>
        <RolesPermissions onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'group-management') {
    return (
      <SettingsDetailShell>
        <GroupManagement onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'folder-configuration') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <DmsSettings onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'form-configuration') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <FormConfiguration onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'workflow-configuration') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <WorkflowConfiguration onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'portal-configuration') {
    return (
      <SettingsDetailShell>
        <PortalConfiguration onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'report-builder') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <ReportBuilderSettingsPage onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'agent-builder') {
    return (
      <SettingsDetailShell>
        <AgentBuilderSettings
          onBack={() => setActivePage('settings')}
          onOpenRoles={
            isAdmin ? () => setActivePage('roles-permissions') : undefined
          }
        />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'ai-models') {
    // A saved link or the last page used must not get past the locked card. Wait for the plan first.
    if (isAdmin && license.isLoading) return null
    if (!isAdmin || license.data?.plan === 'STARTER') {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <AgentOwnModels onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'pdf-templates') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <PdfTemplatesSettings onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'delegation') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <DelegationSettings onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'tables') {
    if (!canOpenSettingsPage(activePage)) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <TablesSettings onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'branding') {
    if (!isAdmin) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <ColorPreference onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  if (activePage === 'audit-monitoring') {
    return (
      <SettingsDetailShell>
        <AuditLogsEntry onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'credit') {
    return (
      <SettingsDetailShell>
        <Credits onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'sandbox') {
    return (
      <SettingsDetailShell>
        <SandboxSettings onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'mcp') {
    if (
      !isAdmin &&
      !isAnyPermissionVisible(['mcp'], sessionPermissions) &&
      !mcpStatus.data?.canUse
    ) {
      return <SettingsLanding onOpenPage={setActivePage} />
    }
    return (
      <SettingsDetailShell>
        <McpSettings
          isAdmin={isAdmin}
          onBack={() => setActivePage('settings')}
          onOpenAudit={() => setActivePage('audit-monitoring')}
        />
      </SettingsDetailShell>
    )
  }
  if (activePage === 'license') {
    return (
      <SettingsDetailShell>
        <LicenseSubscription onBack={() => setActivePage('settings')} />
      </SettingsDetailShell>
    )
  }

  return <SettingsLanding onOpenPage={setActivePage} />
}

function SettingsDetailShell({ children }: { children: React.ReactNode }) {
  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      {children}
    </div>
  )
}

function SettingsLanding({
  onOpenPage,
}: {
  onOpenPage: (page: string) => void
}) {
  const { i18n, t } = useLingui()
  const navigate = useNavigate()
  const role = authUserStore((state) => state.session?.role)
  const isAdmin = isAdminRole(role)
  const sessionPermissions = authUserStore(
    (state) => state.session?.permissionKeys,
  )
  const mcpStatus = useQuery({
    queryFn: mcpApi.status,
    queryKey: mcpKeys.status,
    retry: false,
    staleTime: 5 * 60_000,
  })
  const sandboxStatus = useSandboxStore((state) => state.status)
  const openUpgrade = useSandboxStore((state) => state.openUpgrade)
  // The account's own AI models: every administrator.
  const showAiModels = isAdmin
  const onStarter = useCurrentLicense(isAdmin).data?.plan === 'STARTER'
  const agentsModule = useAgentsModule()
  const showAgentBuilder = agentsModule.visible && agentsModule.can('view')
  // Monitoring has its own card once Audit & Logs (the customer's log database) is on, as on the Dashboard.
  const auditStatus = useQuery({
    enabled: isAdmin,
    queryFn: getAuditStatus,
    queryKey: ['audit-logs', 'status'],
    staleTime: 5 * 60 * 1000,
  })
  const showMonitoring = isAdmin && Boolean(auditStatus.data?.enabled)

  useEffect(() => {
    void refreshUserSession()
  }, [])

  const settingsItems: SettingsItem[] = useMemo(() => {
    const items: SettingsItem[] = [
      {
        description: t`Set up folders with custom fields, storage, security, and versioning.`,
        icon: FolderOpen,
        key: 'folder-configuration',
        permissionKeys: ['folder-create'],
        title: t`Folder Configuration`,
      },
      {
        description: t`Create and manage forms with fields, validation, and data collection.`,
        href: '/forms',
        icon: FileText,
        key: 'form-configuration',
        permissionKeys: ['form'],
        title: t`Forms`,
      },
      {
        description: t`Design and configure automated workflows and process routing.`,
        href: '/workflows',
        icon: GitFork,
        key: 'workflow-configuration',
        permissionKeys: ['workflow'],
        title: t`Workflows`,
      },
      {
        description: t`Create branded portals, configure login methods, and connect workflows.`,
        icon: Globe,
        key: 'portal-configuration',
        permissionKeys: ['portal'],
        title: t`Portal Configuration`,
      },
      {
        description: t`Build and configure custom reports`,
        icon: FileBarChart2,
        key: 'report-builder',
        permissionKeys: ['report-builder'],
        title: t`Report Builder`,
      },
      {
        description: t`Connect your own AI service and choose the model your agents run on.`,
        icon: Bot,
        key: 'ai-models',
        lockedNote: onStarter
          ? t`Not available on the Starter plan`
          : undefined,
        title: t`AI Models`,
      },
      {
        description: t`Create data tables and SLA rules, or sync them from Excel, Google Sheets and connected apps.`,
        icon: Table2,
        key: 'tables',
        permissionKeys: ['table-configuration'],
        title: t`Table Configuration`,
      },
      {
        description: t`Design quote, invoice and letter templates for workflow documents.`,
        icon: FileStack,
        key: 'pdf-templates',
        permissionKeys: ['workflow'],
        title: t`Document Designer`,
      },
      {
        description: t`Choose backup users so workflow requests keep moving while someone is on leave.`,
        icon: UserRoundCog,
        key: 'delegation',
        permissionKeys: ['delegation'],
        title: t`Delegation`,
      },
      {
        description: t`Add, edit, and manage platform users. Configure authentication and assign roles.`,
        icon: Users,
        key: 'user-management',
        title: t`User Management`,
      },
      {
        description: t`Create logical groups to organize users by team, department, or function.`,
        icon: UserRoundCheck,
        key: 'group-management',
        title: t`Group Management`,
      },
      {
        description: t`Define roles and configure granular permissions across all modules.`,
        icon: Shield,
        key: 'roles-permissions',
        title: t`Roles & Permissions`,
      },
      {
        description: t`Customize logos, brand colors, and visual identity across the platform.`,
        icon: Palette,
        key: 'branding',
        title: t`Branding`,
      },
      {
        description: t`Monitor credit consumption, usage trends, and module-wise activity across the platform.`,
        icon: BadgeDollarSign,
        key: 'credit',
        title: t`Credit Usage`,
      },
      {
        description: sandboxStatus?.canCreateSandbox
          ? t`Create a sandbox from your App's setup to test changes safely.`
          : t`Test new folders, forms and workflows in the sandbox before they reach App.`,
        icon: FlaskConical,
        key: 'sandbox',
        title: t`Sandbox`,
      },
      {
        description:
          sandboxStatus?.environment === 'sandbox' &&
          sandboxStatus.canSwitch &&
          sandboxStatus.appSetUp !== false
            ? t`Opens in your live App: choose a plan, add billing details, review and activate.`
            : t`Choose a plan, add billing details, review and activate. Apply an activation code or manage billing.`,
        icon: KeyRound,
        key: 'license',
        title: t`License & Subscription`,
      },
      {
        description: t`Explore, test, and debug API endpoints with live requests and sample responses.`,
        icon: Code2,
        key: 'playground',
        title: t`Playground API`,
      },
      {
        description: t`Let coding assistants such as Claude Code, Codex and Copilot use EZOFIS, and manage MCP keys.`,
        icon: PlugZap,
        key: 'mcp',
        permissionKeys: ['mcp'],
        title: t`MCP (coding assistants)`,
      },
      {
        description: t`Every action by people, AI agents and the system: who did what, when, and what changed.`,
        icon: ClipboardList,
        key: 'audit-monitoring',
        title: t`Audit & Logs`,
      },
      {
        description: t`How the platform and AI agents are running: failures, speed, connected systems, sign-ins and alerts.`,
        href: '/monitoring',
        icon: Activity,
        key: 'monitoring',
        title: t`Live Monitoring`,
      },
    ]
    return items.filter((item) => {
      if (!isAdmin && item.key === 'branding') return false
      // MCP: Admins, and people whose role has "Use MCP" (their own keys).
      if (item.key === 'mcp')
        return (
          isAdmin ||
          isAnyPermissionVisible(['mcp'], sessionPermissions) ||
          mcpStatus.data?.canUse === true
        )
      // API Playground: Admins always, other roles only when it is on for them.
      if (item.key === 'playground')
        return (
          isAdmin ||
          isAnyPermissionVisible(['api-playground'], sessionPermissions)
        )
      // Hidden, not removed: Agents and Tables have their own sidebar entries now. The pages still open from their
      // addresses (/agents/settings, /settings?page=tables); to show the cards again, drop this line.
      if (HIDDEN_SETTINGS_CARDS.includes(item.key)) return false
      // Only where the Agents module is on and the person can see agents.
      if (item.key === 'agent-builder' && !showAgentBuilder) return false
      if (item.key === 'ai-models' && !showAiModels) return false
      if (item.key === 'monitoring' && !showMonitoring) return false
      // The Sandbox card is not shown in Plan & Billing (the sandbox is reached from the top bar).
      if (item.key === 'sandbox') return false
      // License & Subscription belongs to the App: hidden inside a sandbox.
      if (sandboxStatus?.environment === 'sandbox' && item.key === 'license')
        return false
      // Credits are managed in Live once paired.
      if (
        sandboxStatus?.environment === 'sandbox' &&
        sandboxStatus.pairedTenantId &&
        item.key === 'credit'
      )
        return false
      // Access Control + Platform Management stay admin-only so
      // Settings configuration access only surfaces Configuration cards.
      if (
        !isAdmin &&
        (ACCESS_SETTINGS_KEYS.includes(item.key) ||
          PLATFORM_SETTINGS_KEYS.includes(item.key) ||
          SUBSCRIPTION_SETTINGS_KEYS.includes(item.key))
      ) {
        return false
      }
      // Tenant admins see every option, whatever their permission keys.
      if (isAdmin || !item.permissionKeys?.length) return true
      return isAnyPermissionVisible(item.permissionKeys, sessionPermissions)
    })
  }, [
    i18n.locale,
    isAdmin,
    mcpStatus.data?.canUse,
    onStarter,
    sandboxStatus,
    sessionPermissions,
    showAiModels,
    showAgentBuilder,
    showMonitoring,
    t,
  ])

  const configurationItems = useMemo(
    () => pickSettingsItems(settingsItems, CONFIGURATION_SETTINGS_KEYS),
    [settingsItems],
  )
  const accessItems = useMemo(
    () => pickSettingsItems(settingsItems, ACCESS_SETTINGS_KEYS),
    [settingsItems],
  )
  const platformItems = useMemo(
    () => pickSettingsItems(settingsItems, PLATFORM_SETTINGS_KEYS),
    [settingsItems],
  )
  const subscriptionItems = useMemo(
    () => pickSettingsItems(settingsItems, SUBSCRIPTION_SETTINGS_KEYS),
    [settingsItems],
  )

  const rootBreadcrumbs = useMemo(
    () => createSettingsRootBreadcrumbs(t`Settings`),
    [i18n.locale, t],
  )
  useSettingsTopbar(rootBreadcrumbs)

  const openItem = (item: SettingsItem) => {
    // The license belongs to the App: from a sandbox with an App, switch to the App and open License & Subscription
    // there. A sign-up sandbox (no App yet) opens it here.
    if (
      item.key === 'license' &&
      sandboxStatus?.environment === 'sandbox' &&
      sandboxStatus.canSwitch &&
      sandboxStatus.appSetUp !== false
    ) {
      openUpgrade()
      return
    }
    if (item.href) {
      markOpenedFromSettings()
      void navigate({ to: item.href })
      return
    }
    onOpenPage(item.key)
  }

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden'>
      <main className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[var(--surface)]'>
        <div className='flex flex-col gap-8 px-4 py-4'>
          <SettingsModuleGroup
            items={configurationItems}
            title={t`Configuration`}
            onOpen={openItem}
          />
          <SettingsModuleGroup
            items={accessItems}
            title={t`Access Control`}
            onOpen={openItem}
          />
          <SettingsModuleGroup
            items={subscriptionItems}
            title={t`Plan & Billing`}
            onOpen={openItem}
          />
          <SettingsModuleGroup
            items={platformItems}
            title={t`Platform Management`}
            onOpen={openItem}
          />
        </div>
      </main>
    </div>
  )
}

function SettingsModuleCard({
  item,
  onOpen,
}: {
  item: SettingsItem
  onOpen: (item: SettingsItem) => void
}) {
  const Icon = item.icon
  const locked = Boolean(item.lockedNote)

  return (
    <button
      className='group flex min-h-[88px] w-full items-start gap-4 rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-primary)] px-6 py-5 text-left shadow-[var(--shadow-sm)] transition enabled:hover:border-[var(--primary-7)] enabled:hover:shadow-[var(--shadow-md)] enabled:active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60'
      disabled={locked}
      type='button'
      onClick={() => onOpen(item)}
    >
      <span className='flex h-5 w-5 shrink-0 items-center justify-center text-[var(--primary-10)]'>
        <Icon size={20} strokeWidth={1.9} />
      </span>

      <span className='min-w-0 flex-1'>
        <span className='flex flex-wrap items-center gap-2'>
          <span className='text-sm leading-5 font-semibold text-[var(--text-primary)]'>
            {item.title}
          </span>
          {locked && (
            <span className='rounded-full border border-[var(--border-default)] bg-[var(--gray-2)] px-2 text-11 leading-[18px] font-medium text-[var(--text-secondary)]'>
              {item.lockedNote}
            </span>
          )}
        </span>

        <span className='mt-1 block text-xs leading-5 text-[var(--text-secondary)]'>
          {item.description}
        </span>
      </span>

      {locked ? (
        <Lock
          className='mt-0.5 shrink-0 text-[var(--gray-8)]'
          size={18}
          strokeWidth={1.8}
        />
      ) : (
        <ChevronRight
          className='mt-0.5 shrink-0 text-[var(--gray-8)] transition group-hover:translate-x-1 group-hover:text-[var(--primary-10)]'
          size={20}
          strokeWidth={1.8}
        />
      )}
    </button>
  )
}

function SettingsModuleGroup({
  items,
  title,
  onOpen,
}: {
  items: SettingsItem[]
  title: string
  onOpen: (item: SettingsItem) => void
}) {
  if (!items.length) return null

  return (
    <section className='flex flex-col gap-3'>
      <h2 className='text-[11px] font-semibold tracking-[0.12em] text-primary-9 uppercase'>
        {title}
      </h2>
      <div className='grid grid-cols-1 gap-4 lg:grid-cols-2'>
        {items.map((item) => (
          <SettingsModuleCard item={item} key={item.key} onOpen={onOpen} />
        ))}
      </div>
    </section>
  )
}

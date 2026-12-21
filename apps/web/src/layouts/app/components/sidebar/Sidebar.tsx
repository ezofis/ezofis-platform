import { useLingui } from '@lingui/react/macro'
import LeaveGuardDialog from '@/components/common/LeaveGuardDialog'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useLicensePending from '@/hooks/useLicensePending'
import useStaffAccess from '@/hooks/useStaffAccess'
import useAgentsModule from '@/pages/agents/useAgentsModule'
import authUserStore from '@/stores/authUserStore'
import { isPermissionVisible } from '@/utils/sessionPermissions'
import type { Menus } from '../../types'
import SidebarLarge from './sidebar-large/SidebarLarge'
import SidebarSmall from './sidebar-small/SidebarSmall'

const Sidebar = () => {
  const { t } = useLingui()
  const session = authUserStore((state) => state.session)
  const sessionPermissions = session?.permissionKeys
  // Shared-link sessions: the logo rail only, no navigation.
  const isGuestShare = useIsGuestShare()
  // EZOFIS platform staff only: the API decides, so a customer's admin never sees this entry.
  const { isStaff } = useStaffAccess()
  const licensePending = useLicensePending()
  // Hidden until the server reports features.agents_module for this account, and the person may see agents
  // (the same rule the Settings › Agent Builder card used); the role permission is checked below.
  const agentsModule = useAgentsModule()
  const showAgents = agentsModule.visible && agentsModule.can('view')

  const menus: Menus = [
    {
      items: [
        {
          icon: 'lucide:layout-dashboard',
          label: t`Dashboard`,
          permissionKey: 'dashboard',
          route: '/',
        },
        {
          icon: 'lucide:workflow',
          label: t`Workflows`,
          permissionKey: 'workflow-inbox',
          route: '/requests',
        },
        ...(showAgents
          ? [
              {
                icon: 'lucide:bot',
                label: t`Agents`,
                permissionKey: 'agent-builder',
                route: '/agents',
              },
            ]
          : []),
        {
          icon: 'lucide:table-2',
          label: t`Tables`,
          permissionKey: 'table-configuration',
          route: '/tables',
        },
        {
          icon: 'lucide:folder',
          label: t`Folders`,
          permissionKey: 'folder',
          route: '/folders',
        },
        {
          icon: 'lucide:file-bar-chart-2',
          label: t`Reports`,
          permissionKey: 'report',
          route: '/reports',
        },
      ],
      label: t`Insights`,
    },
    {
      items: [
        {
          icon: 'lucide:settings',
          label: t`Settings`,
          permissionKey: 'settings',
          route: '/settings',
        },
      ],
      label: t`Modules`,
    },
    ...(isStaff
      ? [
          {
            items: [
              {
                badge: licensePending,
                icon: 'lucide:shield-check',
                label: t`Staff console`,
                route: '/staff',
              },
            ],
            label: t`Platform`,
          },
        ]
      : []),
  ]

  const filteredMenu = menus
    .map((section) => ({
      ...section,
      items: section.items.filter((item) =>
        isPermissionVisible(
          item.permissionKey,
          sessionPermissions,
          session?.role,
        ),
      ),
    }))
    .filter((section) => section.items.length > 0)

  console.log('[Sidebar Menu Access Data]', {
    filteredMenu,
    role: session?.role,
    sessionPermissions,
  })

  if (isGuestShare) return <SidebarSmall menus={[]} logoOnly />

  return (
    <>
      <SidebarSmall menus={filteredMenu} />
      <SidebarLarge menus={filteredMenu} />
      <LeaveGuardDialog />
    </>
  )
}

Sidebar.displayName = 'Sidebar'
export default Sidebar

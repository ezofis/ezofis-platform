// routes/_app/route.ts
import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import AppShellSkeleton from '@/components/common/AppShellSkeleton'
import AppLayout from '@/layouts/app/AppLayout'
import { resolveSignInPath } from '@/lib/branding/session'
import { shouldLockAppNavigation } from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { shouldLockToShareResource } from '@/pages/sign-in/utils/shareGuestLock'
import authUserStore from '@/stores/authUserStore'
import {
  getDefaultLandingPath,
  hasAppliedLanding,
  markLandingApplied,
  resetLandingApplied,
} from '@/utils/landingPage'
import { rememberReturnTo } from '@/utils/returnTo'
import { isPermissionVisible } from '@/utils/sessionPermissions'
import { isStaffPath } from '@/utils/staffRoutes'

export const Route = createFileRoute('/_app')({
  component: RouteComponent,
  // While the app shell's code loads: the app's outline, not a blank page (pages inside it keep the small loader).
  pendingComponent: AppShellSkeleton,
  staticData: {
    pageTitle: 'App Layout',
  },
  beforeLoad: ({ location }) => {
    if (globalThis.window !== undefined) {
      const storedIdentity = localStorage.getItem('identity')
      if (!storedIdentity && authUserStore.getState().isAuthenticated) {
        authUserStore.getState().resetAuthState()
      }
    }

    const { isAuthenticated, session } = authUserStore.getState()

    if (!isAuthenticated) {
      resetLandingApplied()
      // Keep the page they opened (e.g. a request link from an SLA email) so
      // sign-in can bring them back to it.
      const returnTo = `${location.pathname}${location.searchStr ?? ''}`
      rememberReturnTo(returnTo)
      const search =
        returnTo !== '/' ? ({ redirect: returnTo } as never) : undefined
      const signInPath = resolveSignInPath()
      if (signInPath !== '/sign-in' && signInPath.startsWith('/')) {
        throw redirect({
          params: { encryptedName: signInPath.replace(/^\//, '') },
          replace: true,
          search,
          to: '/$encryptedName',
        })
      }
      throw redirect({
        replace: true,
        search,
        to: '/sign-in',
      })
    }

    if (
      shouldLockAppNavigation() &&
      location.pathname !== '/' &&
      location.pathname !== '/upgrade' &&
      location.pathname !== '/upgrade/success' &&
      !isStaffPath(location.pathname)
    ) {
      throw redirect({
        replace: true,
        to: '/',
      })
    }

    const shareLock = shouldLockToShareResource()
    if (
      shareLock.locked &&
      shareLock.allowedPath &&
      location.pathname !== shareLock.allowedPath
    ) {
      throw redirect({
        replace: true,
        to: shareLock.allowedPath,
      })
    }

    const sessionPermissions = session?.permissionKeys

    // First visit to "/" after signing in: open Workflows if the user can see
    // it, otherwise Folders. Later visits to "/" (the Dashboard menu) are left
    // alone, and the AP setup lock keeps its own "/" behaviour.
    if (location.pathname === '/' && !hasAppliedLanding()) {
      markLandingApplied()
      const landingPath = shouldLockAppNavigation()
        ? null
        : getDefaultLandingPath(sessionPermissions, session?.role)
      if (landingPath) {
        throw redirect({
          replace: true,
          to: landingPath,
        })
      }
    }

    if (sessionPermissions && sessionPermissions.length > 0) {
      const routeToPermissionKey: Record<string, string> = {
        '/': 'dashboard',
        '/agents': 'agent-builder',
        '/folders': 'folder',
        '/forms': 'form',
        '/reports': 'report',
        '/requests': 'workflow-inbox',
        '/settings': 'settings',
        '/tables': 'table-configuration',
        '/workflow-chat': 'workflow',
        '/workflows': 'workflow',
      }

      const baseRoute = Object.keys(routeToPermissionKey).find((route) =>
        route === '/'
          ? location.pathname === '/'
          : location.pathname.startsWith(route),
      )

      if (baseRoute) {
        const requiredPermissionKey = routeToPermissionKey[baseRoute]
        // A guest who signed in from a workflow request share may open the
        // request inbox even without the workflow-inbox permission.
        const isWorkflowShareGuest =
          baseRoute === '/requests' &&
          Boolean(authUserStore.getState().shareContext?.workflowInstanceId)

        if (
          !isWorkflowShareGuest &&
          !isPermissionVisible(
            requiredPermissionKey,
            sessionPermissions,
            session?.role,
          )
        ) {
          const firstAllowedRoute =
            getDefaultLandingPath(sessionPermissions, session?.role) ||
            Object.keys(routeToPermissionKey).find((r) =>
              isPermissionVisible(
                routeToPermissionKey[r],
                sessionPermissions,
                session?.role,
              ),
            ) ||
            '/'

          if (location.pathname !== firstAllowedRoute) {
            throw redirect({
              replace: true,
              to: firstAllowedRoute,
            })
          }
        }
      }
    }
  },
})

function RouteComponent() {
  return (
    <AppLayout>
      <Outlet />
    </AppLayout>
  )
}

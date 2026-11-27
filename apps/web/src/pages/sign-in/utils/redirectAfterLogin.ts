import type { NavigateOptions } from '@tanstack/react-router'
import apiRouter from '@/api/apiRouter'
import { markUserSessionFetchedForRedirect } from '@/api/v6/auth'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import requestStore from '@/pages/requests/stores/useRequestStore'
import authUserStore from '@/stores/authUserStore'
import { isStaticPagePath, takeReturnTo } from '@/utils/returnTo'
import { isPermissionVisible } from '@/utils/sessionPermissions'
import { resolveSharedRequestDeepLink } from './sharedRequestDeepLink'

type RedirectAfterLoginOptions = {
  /** Optional return path (e.g. sign-request invite URL) */
  redirectTo?: string | null
  shareTenantId?: string | null
  /** SPA navigate — avoids full reload blank screen after sign-in */
  navigate: (opts: NavigateOptions) => Promise<void> | void
}

const safeInternalRedirect = (value?: string | null): string | null => {
  const raw = String(value || '').trim()
  if (!raw) return null
  // Only allow same-app relative paths (block open redirects)
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  return raw
}

/**
 * Load session once, then SPA-navigate to the destination.
 * Keeps the app mounted (no white flash from location.replace).
 */
export const redirectAfterLogin = async ({
  navigate,
  redirectTo,
  shareTenantId,
}: RedirectAfterLoginOptions) => {
  // The page a signed-out user tried to open is kept in sessionStorage too, for
  // sign-ins that leave the page (Google / Microsoft). Always cleared here, and
  // never used for share-link sign-ins, which have their own destination.
  const rememberedRedirect = takeReturnTo()
  const explicitRedirect =
    safeInternalRedirect(redirectTo) ||
    (shareTenantId || authUserStore.getState().shareContext
      ? null
      : safeInternalRedirect(rememberedRedirect))
  let destination: NavigateOptions['to'] = (explicitRedirect ||
    '/') as NavigateOptions['to']

  try {
    const res = await apiRouter.userSession()
    const sessionData = res?.data
    const configuration =
      sessionData?.configuration ??
      authUserStore.getState().session?.configuration

    const shareCtx = authUserStore.getState().shareContext
    if (explicitRedirect) {
      destination = explicitRedirect as NavigateOptions['to']
    } else if (shareTenantId || shareCtx) {
      if (shareCtx) {
        const currentSession = authUserStore.getState().session
        if (currentSession) {
          authUserStore.getState().setSession({
            ...currentSession,
            tenantId: shareCtx.sourceTenantId,
          })
        }
      }
      if (shareCtx?.resourceType === 'dashboard') {
        destination = '/'
      } else if (shareCtx?.resourceType === 'report') {
        destination = shareCtx.sourceReportId
          ? (`/reports/${shareCtx.sourceReportId}` as NavigateOptions['to'])
          : '/reports'
      } else if (shareCtx?.workflowInstanceId) {
        // A shared request opens that request's overview, not the inbox list.
        destination = '/requests'
        const target = await resolveSharedRequestDeepLink(shareCtx)
        if (target) {
          requestStore.getState().setPendingDeepLink({
            ...target,
            tab: 'Details',
          })
        }
      } else {
        destination = '/folders'
      }
    } else if (
      String(configuration) === '0' ||
      !useSetupStore.getState().isApSetUpCompleted
    ) {
      destination = '/'
    } else {
      const permissions =
        sessionData?.permissionKeys ||
        authUserStore.getState().session?.permissionKeys
      if (permissions && Array.isArray(permissions) && permissions.length > 0) {
        const hasDashboard = isPermissionVisible(
          'dashboard',
          permissions,
          sessionData?.role,
        )
        const hasInbox = isPermissionVisible(
          'workflow-inbox',
          permissions,
          sessionData?.role,
        )
        const hasFolders = isPermissionVisible(
          'folder',
          permissions,
          sessionData?.role,
        )
        destination = hasDashboard
          ? '/'
          : hasInbox
            ? '/requests'
            : hasFolders
              ? '/folders'
              : '/'
      } else {
        destination = '/'
      }
    }
  } catch (err) {
    console.error('Failed to load session details:', err)
    if (explicitRedirect) {
      destination = explicitRedirect as NavigateOptions['to']
    } else {
      const shareCtx = authUserStore.getState().shareContext
      destination = shareTenantId || shareCtx ? '/folders' : '/'
    }
  }

  // Session already loaded — skip duplicate /userSession in AppLayout
  markUserSessionFetchedForRedirect()

  // Static pages outside the app (API Playground) need a full page load.
  if (isStaticPagePath(String(destination))) {
    window.location.replace(String(destination))
    return
  }

  if (typeof destination === 'string' && destination.includes('?')) {
    const [pathname, query = ''] = destination.split('?')
    const search = Object.fromEntries(new URLSearchParams(query).entries())
    await navigate({
      replace: true,
      search,
      to: pathname as NavigateOptions['to'],
    })
    return
  }

  await navigate({ replace: true, to: destination })
}

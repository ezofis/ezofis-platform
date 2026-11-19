// routes/_auth/route.ts
import { createFileRoute, Outlet, redirect } from '@tanstack/react-router'
import AuthLayout from '@/layouts/auth/AuthLayout'
import authUserStore from '@/stores/authUserStore'
import { resetLandingApplied } from '@/utils/landingPage'
import { isStaticPagePath } from '@/utils/returnTo'

export const Route = createFileRoute('/_auth')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Auth Layout',
  },
  beforeLoad: ({ search }) => {
    const searchObj = (search || {}) as Record<string, unknown>
    const urlParams =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search)
        : null

    const shareToken =
      searchObj?.shareToken ||
      searchObj?.sharetoken ||
      urlParams?.get('shareToken') ||
      urlParams?.get('sharetoken')

    const inviteToken =
      searchObj?.inviteToken ||
      searchObj?.invitetoken ||
      urlParams?.get('inviteToken') ||
      urlParams?.get('invitetoken')

    const hasShareOrInviteToken = Boolean(shareToken || inviteToken)

    if (hasShareOrInviteToken) {
      authUserStore.getState().resetAuthState()
    } else {
      const { isAuthenticated } = authUserStore.getState()

      if (isAuthenticated) {
        // Already signed in and sent here from a static page (API Playground): go straight back to it.
        const back = searchObj?.redirect ?? urlParams?.get('redirect')
        if (typeof back === 'string' && isStaticPagePath(back)) {
          throw redirect({ href: back, reloadDocument: true, replace: true })
        }
        // user is already logged in -> don’t let them see sign-in
        throw redirect({
          replace: true,
          to: '/', // or '/_app' or '/_app/dashboard' depending on your home route
        })
      }
      // Signed out: the next sign-in gets the landing redirect again.
      resetLandingApplied()
    }
  },
})

function RouteComponent() {
  return (
    <AuthLayout>
      <Outlet />
    </AuthLayout>
  )
}

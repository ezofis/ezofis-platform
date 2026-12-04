import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import ConsentPage from '@/pages/oauth/ConsentPage'
import authUserStore from '@/stores/authUserStore'
import { rememberReturnTo } from '@/utils/returnTo'

export const Route = createFileRoute('/oauth/authorize')({
  component: RouteComponent,
  staticData: {
    pageTitle: 'Connect an app',
  },
  beforeLoad: ({ location }) => {
    if (authUserStore.getState().isAuthenticated) return
    const returnTo = `${location.pathname}${location.searchStr ?? ''}`
    rememberReturnTo(returnTo)
    throw redirect({
      replace: true,
      search: { redirect: returnTo } as never,
      to: '/sign-in',
    })
  },
})

function RouteComponent() {
  const [query] = useState(() => window.location.search)
  return <ConsentPage query={query} />
}

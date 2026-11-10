import { createRouter } from '@tanstack/react-router'
import SomethingWentWrong from '@/components/common/SomethingWentWrong'
import { captureException } from '@/lib/posthog'
import { routeTree } from '../../routeTree.gen'
import { queryClient } from '../tanstack-query/queryClient'

export const router = createRouter({
  context: {
    queryClient,
  },
  // A page that crashes shows the friendly screen (never the error text) and is reported to PostHog.
  defaultErrorComponent: SomethingWentWrong,
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  defaultStructuralSharing: true,
  routeTree,
  scrollRestoration: true,
  defaultOnCatch: (error) => captureException(error),
})

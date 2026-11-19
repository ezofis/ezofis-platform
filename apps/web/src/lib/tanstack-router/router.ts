import { createRouter } from '@tanstack/react-router'
import SomethingWentWrong from '@/components/common/SomethingWentWrong'
import { isChunkLoadError, reloadOnceForChunkError } from '@/lib/chunk-reload'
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
  defaultOnCatch: (error) => {
    // A page file that no longer exists after a deploy: reload once (nothing to report). If the reload is skipped
    // because one just happened, it is a real problem and goes to PostHog like any other crash.
    if (isChunkLoadError(error) && reloadOnceForChunkError()) return
    captureException(error)
  },
})

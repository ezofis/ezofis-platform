import { createRouter } from '@tanstack/react-router'
import PageLoader from '@/components/common/PageLoader'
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
  // A page whose files or data are still loading shows a spinner instead of a blank screen (only after a short wait,
  // so quick page changes do not flash it).
  defaultPendingComponent: PageLoader,
  defaultPendingMinMs: 250,
  defaultPendingMs: 80,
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

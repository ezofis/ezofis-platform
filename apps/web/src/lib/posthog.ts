import posthog from 'posthog-js'
import { env } from '../env'

/**
 * PostHog is used for platform errors and user actions, never for client data.
 *  - The project key comes only from the build (VITE_POSTHOG_KEY). There is no fallback key: a missing or placeholder key
 *    means PostHog stays switched off (nothing is sent, and every call below is a safe no-op).
 *  - Every event carries `env` (nonprod or prod) so one PostHog project can serve both environments.
 *  - Session replay masks all text and all inputs and records no network bodies or headers.
 *  - People are identified by opaque ids only (see identifyUser). Never pass an email, name, document or field value.
 */
function getValidPostHogKey(): string | null {
  const candidates = [env.VITE_POSTHOG_KEY, env.VITE_POSTHOG_PROJECT_TOKEN]
  for (const candidate of candidates) {
    const key = typeof candidate === 'string' ? candidate.trim() : ''
    if (key && !key.includes('disabled_placeholder')) return key
  }
  return null
}

const key = getValidPostHogKey()

const host = env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com'

export const posthogEnabled = key !== null

if (typeof window !== 'undefined' && !posthog.__loaded) {
  posthog.init(key ?? 'phc_disabled_placeholder', {
    api_host: host,
    autocapture: posthogEnabled ? { capture_copied_text: false } : false,
    capture_exceptions: posthogEnabled,
    capture_pageview: false, // PostHogPageView sends pageviews without query strings
    debug: false,
    defaults: '2026-05-30',
    disable_session_recording: !posthogEnabled,
    enable_heatmaps: true, // click positions only: element text and attributes are masked below
    mask_all_element_attributes: true,
    mask_all_text: true,
    // Switched off completely without a key: no requests, no recording.
    opt_out_capturing_by_default: !posthogEnabled,
    person_profiles: 'identified_only',
    session_recording: {
      blockSelector: '[data-ph-block]',
      maskAllInputs: true,
      maskTextSelector: '*',
      recordBody: false,
      recordHeaders: false,
    },
    loaded: (ph) => {
      ph.register({ env: env.VITE_POSTHOG_ENV || 'unknown' })
    },
  })
}

/**
 * Capture manual exceptions in try/catch blocks
 */
export function captureException(
  error: unknown,
  additionalProperties?: Record<string, any>,
) {
  if (typeof window !== 'undefined' && posthog) {
    posthog.captureException(error, additionalProperties)
  }
}

/** Identify the signed-in person by opaque ids only. */
export function identifyUser(userId: string, tenantId?: string | number) {
  if (!posthogEnabled || !userId) return
  posthog.identify(
    String(userId),
    tenantId === undefined ? undefined : { tenantId: String(tenantId) },
  )
}

export { posthog }

import posthog from 'posthog-js'
import { env } from '../env'
import { sanitizeEvent } from './error-sanitizer'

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
    // Without a key there is no project to ask: skip the feature-flags call (it answers 401 for the placeholder key).
    advanced_disable_flags: !posthogEnabled,
    api_host: host,
    autocapture: posthogEnabled ? { capture_copied_text: false } : false,
    before_send: sanitizeEvent, // drops error messages and query strings before anything leaves the browser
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
      ph.register({ env: env.VITE_POSTHOG_ENV || 'unknown', source: 'web' })
      registerRelease(ph)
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

/** Tag events with the commit this build came from (the same value the deploy check reads at /version.txt). */
function registerRelease(ph: {
  register: (props: Record<string, unknown>) => void
}) {
  if (!posthogEnabled) return
  fetch('/version.txt', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((t) => {
      const sha = t.trim()
      if (/^[0-9a-f]{7,40}$/.test(sha))
        ph.register({ release: sha.slice(0, 7) })
    })
    .catch(() => {})
}

export { posthog }

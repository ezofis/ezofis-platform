/**
 * Guided first agent (design section 3.6): five steps that open the real
 * pages of the Agents module and come back. Content only: the guide calls no
 * API of its own, it only moves between the existing pages.
 */

export interface GuideStep {
  id: GuideStepId
  /** Tabs of the agent this step is about, first one opened by "Show me". */
  tabs: string[]
  target: GuideTarget
}

export type GuideStepId = 'check' | 'instruct' | 'rules' | 'start' | 'try'

/** Where a step sends the person: the template gallery, or a tab of the agent. */
export type GuideTarget = { kind: 'tab'; tab: string } | { kind: 'templates' }

export const GUIDE_STEPS: GuideStep[] = [
  { id: 'start', tabs: ['overview'], target: { kind: 'templates' } },
  {
    id: 'instruct',
    tabs: ['instructions'],
    target: { kind: 'tab', tab: 'instructions' },
  },
  {
    id: 'rules',
    tabs: ['skills', 'tables', 'checks'],
    target: { kind: 'tab', tab: 'skills' },
  },
  { id: 'try', tabs: ['try'], target: { kind: 'tab', tab: 'try' } },
  {
    id: 'check',
    tabs: ['evaluation', 'use'],
    target: { kind: 'tab', tab: 'evaluation' },
  },
]

export const LAST_STEP = GUIDE_STEPS.length - 1

export const clampStep = (i: number) =>
  Math.min(Math.max(Math.trunc(Number.isFinite(i) ? i : 0), 0), LAST_STEP)

/** The agent and tab of a detail page path (`/agents/{slug}/{tab}`), else null. */
export const agentFromPath = (
  pathname: string,
): null | { slug: string; tab: string } => {
  const m = /^\/agents\/([^/]+)\/([^/]+)\/?$/.exec(pathname)
  if (!m || m[1] === 'new') return null
  return { slug: decodeURIComponent(m[1]), tab: decodeURIComponent(m[2]) }
}

/**
 * Steps after the first need an agent. Without one, "Show me" goes back to the
 * template gallery, so the person is never sent to a page that cannot open.
 */
export const needsAgent = (step: number) => clampStep(step) > 0

export type GuideNavigation =
  | { params: { mode: 'template' }; to: '/agents/new/$mode' }
  | { params: { slug: string; tab: string }; to: '/agents/$slug/$tab' }

export const navigationFor = (
  step: number,
  slug: null | string,
): GuideNavigation => {
  const s = GUIDE_STEPS[clampStep(step)]
  if (s.target.kind === 'templates' || !slug)
    return { params: { mode: 'template' }, to: '/agents/new/$mode' }
  return { params: { slug, tab: s.target.tab }, to: '/agents/$slug/$tab' }
}

/** Whether the page the person is on is the one the step is about. */
export const isOnStepPage = (step: number, pathname: string) => {
  const s = GUIDE_STEPS[clampStep(step)]
  const at = agentFromPath(pathname)
  if (s.target.kind === 'templates')
    return pathname.startsWith('/agents/new') || Boolean(at)
  return Boolean(at && s.tabs.includes(at.tab))
}

/*
 * "Don't show again". TODO(agents-module): keep this on the server once there
 * is a per-user preference API (today the user record has only one
 * `uiPreference` string). Until then it is remembered in this browser, per
 * account and user, and a storage failure (private mode, quota) never breaks
 * the page: the guide is then simply offered again.
 */
const STORAGE_PREFIX = 'ezofis.agents.guide.dismissed'

export const dismissKey = (tenantId?: null | string, userId?: null | string) =>
  `${STORAGE_PREFIX}:${tenantId || '-'}:${userId || '-'}`

export const isGuideDismissed = (
  key: string,
  storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage,
) => {
  try {
    return storage?.getItem(key) === '1'
  } catch {
    return false
  }
}

export const rememberGuideDismissed = (
  key: string,
  dismissed: boolean,
  storage:
    | Pick<Storage, 'removeItem' | 'setItem'>
    | undefined = globalThis.localStorage,
) => {
  try {
    if (dismissed) storage?.setItem(key, '1')
    else storage?.removeItem(key)
    return true
  } catch {
    return false
  }
}

import { afterEach, describe, expect, it } from 'vitest'
import {
  agentFromPath,
  clampStep,
  dismissKey,
  GUIDE_STEPS,
  isGuideDismissed,
  isOnStepPage,
  LAST_STEP,
  navigationFor,
  rememberGuideDismissed,
} from './guideModel'
import useAgentGuide from './useAgentGuide'

describe('guide steps', () => {
  it('has the five steps of the design, ending in evaluation and publish', () => {
    expect(GUIDE_STEPS.map((s) => s.id)).toEqual([
      'start',
      'instruct',
      'rules',
      'try',
      'check',
    ])
    expect(LAST_STEP).toBe(4)
    expect(clampStep(-3)).toBe(0)
    expect(clampStep(99)).toBe(4)
    expect(clampStep(Number.NaN)).toBe(0)
  })

  it('reads the agent and tab of a detail page only', () => {
    expect(agentFromPath('/agents/purchase-triage/try')).toEqual({
      slug: 'purchase-triage',
      tab: 'try',
    })
    expect(agentFromPath('/agents/new/template')).toBeNull()
    expect(agentFromPath('/agents')).toBeNull()
    expect(agentFromPath('/agents/a%20b/overview')?.slug).toBe('a b')
  })

  it('opens the real pages, and the templates while there is no agent yet', () => {
    expect(navigationFor(0, 'x')).toEqual({
      params: { mode: 'template' },
      to: '/agents/new/$mode',
    })
    expect(navigationFor(3, null).to).toBe('/agents/new/$mode')
    expect(navigationFor(3, 'purchase-triage')).toEqual({
      params: { slug: 'purchase-triage', tab: 'try' },
      to: '/agents/$slug/$tab',
    })
    expect(navigationFor(4, 'p').params).toEqual({
      slug: 'p',
      tab: 'evaluation',
    })
  })

  it('knows when the person is already on the step page', () => {
    expect(isOnStepPage(2, '/agents/p/tables')).toBe(true)
    expect(isOnStepPage(2, '/agents/p/try')).toBe(false)
    expect(isOnStepPage(0, '/agents/new/template')).toBe(true)
    expect(isOnStepPage(4, '/agents/p/use')).toBe(true)
  })
})

describe('"Don\'t show again"', () => {
  const memory = () => {
    const m = new Map<string, string>()
    return {
      removeItem: (k: string) => void m.delete(k),
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    }
  }

  it('is remembered per account and user', () => {
    const store = memory()
    const a = dismissKey('t1', 'u1')
    expect(a).not.toBe(dismissKey('t1', 'u2'))
    expect(isGuideDismissed(a, store)).toBe(false)
    rememberGuideDismissed(a, true, store)
    expect(isGuideDismissed(a, store)).toBe(true)
    expect(isGuideDismissed(dismissKey('t2', 'u1'), store)).toBe(false)
    rememberGuideDismissed(a, false, store)
    expect(isGuideDismissed(a, store)).toBe(false)
  })

  it('never breaks the page when storage refuses', () => {
    const broken = {
      removeItem: () => {
        throw new Error('denied')
      },
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(isGuideDismissed('k', broken)).toBe(false)
    expect(rememberGuideDismissed('k', true, broken)).toBe(false)
  })
})

describe('useAgentGuide', () => {
  afterEach(() => useAgentGuide.setState({ open: false, slug: null, step: 0 }))

  it('starts at the template step, follows the new agent, and ends after the last step', () => {
    const g = useAgentGuide.getState
    g().start()
    expect(g()).toMatchObject({ open: true, slug: null, step: 0 })
    g().adopt('purchase-triage')
    expect(g()).toMatchObject({ slug: 'purchase-triage', step: 1 })
    g().adopt('other') // the guide keeps its agent
    expect(g().slug).toBe('purchase-triage')
    g().next()
    g().next()
    g().next()
    expect(g().step).toBe(4)
    g().back()
    expect(g().step).toBe(3)
    g().goTo(4)
    g().next()
    expect(g().open).toBe(false)
  })

  it('does not adopt an agent while closed, and starts on an agent at step 2', () => {
    const g = useAgentGuide.getState
    g().adopt('x')
    expect(g().slug).toBeNull()
    g().start('mine')
    expect(g()).toMatchObject({ open: true, slug: 'mine', step: 1 })
  })
})

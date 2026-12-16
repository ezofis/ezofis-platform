import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

// public/playground/js/playground-base.js is a plain script (no module); run it with a stub window and use the
// PlaygroundBase.liveKeys rule it sets. Same rule as the API's PlaygroundPlanGate: Live keys work when paid or while
// the 7-day trial is open, and need a plan once it is over.
type Status = {
  isTrial?: boolean
  locked?: boolean
  preLive?: boolean
  subscriptionStatus?: string
  trialEndsAtUtc?: string | null
}
const source = readFileSync(
  resolve(process.cwd(), 'public/playground/js/playground-base.js'),
  'utf8',
)
const window = {
  location: {
    origin: 'https://dev.example',
    pathname: '/playground/connect.html',
  },
} as {
  location: { origin: string; pathname: string }
  PlaygroundBase?: {
    liveKeys: (status: Status | null, nowMs?: number) => string
  }
}
runInNewContext(source, { window })
const liveKeys = window.PlaygroundBase!.liveKeys

const now = Date.parse('2026-12-15T12:00:00Z')
const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString()

describe('Playground Live keys rule', () => {
  it('opens Live while the 7-day trial is open', () => {
    expect(
      liveKeys(
        {
          locked: false,
          subscriptionStatus: 'trial',
          trialEndsAtUtc: inDays(3),
        },
        now,
      ),
    ).toBe('trial')
  })

  it('needs a plan once the trial is over', () => {
    expect(
      liveKeys(
        {
          locked: true,
          subscriptionStatus: 'trial',
          trialEndsAtUtc: inDays(-1),
        },
        now,
      ),
    ).toBe('needs-plan')
    expect(
      liveKeys(
        {
          locked: false,
          subscriptionStatus: 'trial',
          trialEndsAtUtc: inDays(-1),
        },
        now,
      ),
    ).toBe('needs-plan')
    expect(
      liveKeys(
        { subscriptionStatus: 'expired', trialEndsAtUtc: inDays(2) },
        now,
      ),
    ).toBe('needs-plan')
  })

  it('needs a plan when the trial is locked early or has no end date', () => {
    expect(
      liveKeys(
        {
          locked: true,
          subscriptionStatus: 'trial',
          trialEndsAtUtc: inDays(3),
        },
        now,
      ),
    ).toBe('needs-plan')
    expect(
      liveKeys({ subscriptionStatus: 'trial', trialEndsAtUtc: null }, now),
    ).toBe('needs-plan')
    expect(liveKeys(null, now)).toBe('needs-plan')
  })

  it('always opens Live on a paid plan', () => {
    expect(
      liveKeys(
        {
          locked: false,
          subscriptionStatus: 'paid',
          trialEndsAtUtc: inDays(-30),
        },
        now,
      ),
    ).toBe('paid')
  })

  it('counts an older App, made before the trial began, as paid', () => {
    expect(
      liveKeys(
        { isTrial: false, subscriptionStatus: 'trial', trialEndsAtUtc: null },
        now,
      ),
    ).toBe('paid')
    expect(
      liveKeys({ isTrial: false, subscriptionStatus: 'expired' }, now),
    ).toBe('paid')
  })

  it('does not open Live for a sign-up sandbox without an App', () => {
    expect(
      liveKeys(
        { isTrial: false, preLive: true, subscriptionStatus: 'trial' },
        now,
      ),
    ).toBe('needs-plan')
  })
})

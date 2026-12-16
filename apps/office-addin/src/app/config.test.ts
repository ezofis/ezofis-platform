import { afterEach, describe, expect, it, vi } from 'vitest'

import { MSAL_CLIENT_ID_SETTING, missingClientIdAdvice } from './config'

describe('missing client id advice', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('uses one setting name everywhere', () => {
    expect(MSAL_CLIENT_ID_SETTING).toBe('VITE_MSAL_CLIENT_ID_PLUGIN')
  })

  it('on a developer PC points at .env.local and npm run dev', () => {
    vi.stubEnv('DEV', true)
    const text = missingClientIdAdvice()
    expect(text).toContain('.env.local')
    expect(text).toContain('npm run dev')
    expect(text).toContain('VITE_MSAL_CLIENT_ID_PLUGIN')
  })

  it('in a hosted build never mentions the local setup, and names the repository variable and the rebuild', () => {
    vi.stubEnv('DEV', false)
    const text = missingClientIdAdvice()
    expect(text).not.toContain('.env.local')
    expect(text).not.toContain('npm run dev')
    expect(text).toContain('repository variable VITE_MSAL_CLIENT_ID_PLUGIN')
    expect(text).toContain('rebuild')
  })
})

import { describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'

vi.mock('../axios', () => ({ axiosV6: {} }))

import { normalizeSettings, toSettingsError } from './agentSettings'

const fx = (name: string) => loadContractFixture(`settings/${name}`)

describe('agentSettings normalizer (contract fixtures)', () => {
  it('reads the defaults an admin sees', () => {
    const s = normalizeSettings(fx('settings.get.json'))
    expect(s.canChange).toBe(true)
    expect(s.gate).toEqual({
      agentsWithoutGate: 2,
      enabled: false,
      newAgents: true,
      source: 'default',
    })
    expect(s.thresholds.correctDecisions).toEqual({
      source: 'default',
      value: 0.9,
    })
    expect(s.thresholds.importantCases.value).toBe(1)
    expect(s.thresholds.minCases.value).toBe(5)
    expect(s.recentChanges).toEqual([])
  })

  it('reads a viewer answer without recent changes', () => {
    const s = normalizeSettings(fx('settings.get.viewer.json'))
    expect(s.canChange).toBe(false)
    expect(s.thresholds.minCases).toEqual({ source: 'tenant', value: 8 })
    expect(s.recentChanges).toEqual([])
    expect(s.updatedAt).toBe('2026-11-24T09:30:00+00:00')
  })

  it('reads the recent changes after a save', () => {
    const s = normalizeSettings(fx('settings.put.response.json'))
    expect(s.updatedBy).toBe('admin@example.com')
    expect(s.recentChanges[0].changes).toContainEqual({
      field: 'min_cases',
      from: null,
      to: 8,
    })
  })

  it('maps errors to forbidden, invalid (with issues) and unknown', () => {
    const invalid = toSettingsError({
      response: { data: fx('error.invalid.json'), status: 422 },
    })
    expect(invalid.code).toBe('invalid')
    expect(invalid.issues[0].path).toBe('correct_decisions')
    expect(toSettingsError({ response: { data: {}, status: 403 } }).code).toBe(
      'forbidden',
    )
    expect(toSettingsError(new Error('x')).code).toBe('unknown')
  })
})

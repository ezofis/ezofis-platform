import { describe, expect, it } from 'vitest'
import type { GatewayDecision, GatewayField } from '@/api/v6/staff'
import {
  buildSettingsPatch,
  decisionResult,
  formatMs,
  groupFields,
  hasChanges,
  percent,
} from './helpers'

const field = (
  name: string,
  value: boolean | number | string,
  group = 'A',
): GatewayField => ({
  group,
  label: name,
  name,
  overridden: false,
  type:
    typeof value === 'boolean'
      ? 'bool'
      : typeof value === 'number'
        ? 'int'
        : 'text',
  value,
})

const routing = { goal: 'balanced', prompt_check: true }

describe('buildSettingsPatch', () => {
  const fields = [field('tries', 3), field('mode', 'off'), field('pin', true)]

  it('sends only what changed', () => {
    const patch = buildSettingsPatch(
      fields,
      { mode: 'allow', pin: true, tries: 3 },
      routing,
      {},
    )
    expect(patch).toEqual({ settings: { mode: 'allow' } })
  })

  it('sends nothing when nothing changed', () => {
    const patch = buildSettingsPatch(fields, { tries: 3 }, routing, {
      goal: 'balanced',
      prompt_check: true,
    })
    expect(patch).toEqual({})
    expect(hasChanges(patch)).toBe(false)
  })

  it('sends the goal and the prompt screen only when they changed', () => {
    expect(
      buildSettingsPatch(fields, {}, routing, {
        goal: 'quality',
        prompt_check: true,
      }),
    ).toEqual({
      routing: { goal: 'quality' },
    })
    expect(
      buildSettingsPatch(fields, {}, routing, { prompt_check: false }),
    ).toEqual({
      routing: { prompt_check: false },
    })
  })

  it('ignores an edit for a field that does not exist', () => {
    expect(buildSettingsPatch(fields, { nothing: 1 }, routing, {})).toEqual({})
  })

  it('keeps false and 0 as real values', () => {
    const patch = buildSettingsPatch(
      [field('flag', true), field('n', 5)],
      { flag: false, n: 0 },
      routing,
      {},
    )
    expect(patch.settings).toEqual({ flag: false, n: 0 })
    expect(hasChanges(patch)).toBe(true)
  })
})

describe('groupFields', () => {
  it('keeps the order of the first appearance of each group', () => {
    const groups = groupFields([
      field('a', 1, 'X'),
      field('b', 1, 'Y'),
      field('c', 1, 'X'),
    ])
    expect(groups.map((g) => g.name)).toEqual(['X', 'Y'])
    expect(groups[0].fields.map((f) => f.name)).toEqual(['a', 'c'])
  })
})

describe('decisionResult', () => {
  const base: GatewayDecision = {
    attempts: 1,
    fell_back: false,
    intent: null,
    models_tried: ['m'],
    ok: true,
    retries: 0,
    total_ms: 10,
    ts: 1,
  }
  it('names what happened', () => {
    expect(decisionResult(base)).toBe('ok')
    expect(decisionResult({ ...base, retries: 2 })).toBe('retried')
    expect(decisionResult({ ...base, fell_back: true })).toBe('fell back')
    expect(decisionResult({ ...base, ok: false })).toBe('failed')
  })
})

describe('formatting', () => {
  it('formats times', () => {
    expect(formatMs(undefined)).toBe('-')
    expect(formatMs(850.4)).toBe('850 ms')
    expect(formatMs(1500)).toBe('1.5 s')
  })
  it('formats shares and never divides by zero', () => {
    expect(percent(1, 4)).toBe('25%')
    expect(percent(1, 0)).toBe('0%')
    expect(percent(undefined, 5)).toBe('0%')
  })
})

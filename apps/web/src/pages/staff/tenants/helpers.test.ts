import { describe, expect, it } from 'vitest'
import type { CatalogModelOption, PolicyField, SampleRow } from '@/api/v6/staff'
import {
  buildPolicyPatch,
  costLabel,
  defaultsFromRanking,
  describeGlobal,
  GLOBAL,
  modelIdBySlug,
  NONE,
  policyEditValue,
  routeLabels,
  sourceLabel,
} from './helpers'

const models: CatalogModelOption[] = [
  {
    id: 'id-mini',
    label: 'GPT-4.1 mini',
    model: 'gpt-4.1-mini',
    slug: 'gpt-4.1-mini',
  },
  {
    id: 'id-nano',
    label: 'GPT-5 nano',
    model: 'gpt-5-nano',
    slug: 'gpt-5-nano',
  },
  { id: 'id-41', label: 'GPT-4.1', model: 'gpt-4.1', slug: 'gpt-4.1' },
]

const row = (over: Partial<SampleRow>): SampleRow => ({
  model: 'x',
  name: 'X',
  own_model: false,
  role: 'fallback',
  warnings: [],
  ...over,
})

describe('defaultsFromRanking', () => {
  it('uses the first callable model and the next two as fallbacks', () => {
    const out = defaultsFromRanking(
      [
        row({ model: 'gpt-5-nano', role: 'chosen', slug: 'gpt-5-nano' }),
        row({ model: 'gpt-4.1-mini', slug: 'gpt-4.1-mini' }),
        row({ model: 'gpt-4.1' }),
      ],
      models,
    )
    expect(out?.body).toEqual({
      fallback2_model_id: 'id-41',
      fallback_model_id: 'id-mini',
      model_id: 'id-nano',
    })
    expect(out?.skippedOwn).toBe(0)
  })

  it('never saves our own boxes: they are skipped and counted', () => {
    const out = defaultsFromRanking(
      [
        row({ model: 'qwen3.5-4b', own_model: true, role: 'chosen' }),
        row({ model: 'gpt-4.1-mini' }),
      ],
      models,
    )
    expect(out?.body.model_id).toBe('id-mini')
    expect(out?.body.fallback_model_id).toBeNull()
    expect(out?.skippedOwn).toBe(1)
  })

  it('matches by model name when the slug differs and ignores duplicates', () => {
    const out = defaultsFromRanking(
      [
        row({ model: 'GPT-5-NANO', slug: 'other' }),
        row({ model: 'gpt-5-nano' }),
      ],
      models,
    )
    expect(out?.body.model_id).toBe('id-nano')
    expect(out?.body.fallback_model_id).toBeNull()
  })

  it('gives nothing when no ranked model can be saved', () => {
    expect(defaultsFromRanking([row({ model: 'unknown' })], models)).toBeNull()
    expect(defaultsFromRanking([], models)).toBeNull()
    expect(defaultsFromRanking([row({ own_model: true })], models)).toBeNull()
  })
})

const field = (over: Partial<PolicyField>): PolicyField => ({
  global_value: 'shadow',
  help: '',
  label: 'L',
  name: 'mode',
  tenant_value: null,
  type: 'enum',
  ...over,
})

describe('policy edits', () => {
  it('shows "use the global setting" when the customer has none', () => {
    expect(policyEditValue(field({}))).toBe(GLOBAL)
    expect(policyEditValue(field({ tenant_value: 'enforce' }))).toBe('enforce')
    expect(policyEditValue(field({ tenant_value: false, type: 'bool' }))).toBe(
      'off',
    )
    expect(policyEditValue(field({ tenant_value: true, type: 'bool' }))).toBe(
      'on',
    )
  })

  it('sends only what changed, null to remove a setting and real booleans for switches', () => {
    const fields = [
      field({ name: 'a', tenant_value: 'enforce' }),
      field({ name: 'b', tenant_value: null, type: 'bool' }),
      field({ name: 'c', tenant_value: null }),
    ]
    expect(
      buildPolicyPatch(fields, { a: GLOBAL, b: 'off', c: GLOBAL }),
    ).toEqual({
      a: null,
      b: false,
    })
    expect(buildPolicyPatch(fields, { a: 'enforce' })).toEqual({})
    expect(buildPolicyPatch(fields, { b: 'on' })).toEqual({ b: true })
  })

  it('describes the global value', () => {
    expect(describeGlobal(field({ global_value: true, type: 'bool' }))).toBe(
      'on',
    )
    expect(describeGlobal(field({ global_value: false, type: 'bool' }))).toBe(
      'off',
    )
    expect(describeGlobal(field({}))).toBe('shadow')
  })
})

describe('labels', () => {
  it('names where a model comes from', () => {
    expect(sourceLabel('agent')).toBe('Set for this point')
    expect(sourceLabel('tenant')).toBe('Customer default')
    expect(sourceLabel('system')).toBe('System default')
  })

  it('lists the route in order', () => {
    expect(
      routeLabels({
        fallbacks: [
          { label: 'B', slug: 'b' },
          { label: 'C', slug: 'c' },
        ],
        model: { label: 'A', slug: 'a' },
      }),
    ).toEqual(['A', 'B', 'C'])
  })

  it('finds a model id by slug, or NONE', () => {
    expect(modelIdBySlug(models, 'gpt-5-nano')).toBe('id-nano')
    expect(modelIdBySlug(models, 'nope')).toBe(NONE)
    expect(modelIdBySlug(models, null)).toBe(NONE)
  })

  it('formats cost', () => {
    expect(costLabel(undefined)).toBe('-')
    expect(costLabel(0)).toBe('free')
    expect(costLabel(0.0000371)).toBe('$0.000037')
    expect(costLabel(0.0421)).toBe('$0.042')
  })
})

import { describe, expect, it } from 'vitest'
import { getMissingPortalRequiredFields } from './portalForm'

const required = (id: string, settings: Record<string, unknown> = {}) => ({
  id,
  label: id,
  type: 'SHORT_TEXT',
  settings: { validation: { fieldRule: 'REQUIRED' }, ...settings },
})

const showWhenProductIs = (value: string) => [
  {
    action: 'SHOW',
    condition: 'IS',
    fieldId: 'product',
    id: `rule-${value}`,
    value,
  },
]

const panels = [
  { fields: [required('product')], id: 'survey', settings: {} },
  {
    fields: [required('doorSize')],
    id: 'door',
    settings: { logic: showWhenProductIs('Door') },
  },
  {
    fields: [
      required('railSize', { logic: showWhenProductIs('Guide') }),
      required('ropeSize', { logic: showWhenProductIs('Governor') }),
    ],
    id: 'other',
    settings: {},
  },
]

const missingIds = (
  model: Record<string, unknown>,
  hiddenFieldIds?: Set<string>,
) =>
  getMissingPortalRequiredFields(panels, model, hiddenFieldIds).map(
    (field) => field.id,
  )

describe('getMissingPortalRequiredFields', () => {
  it('ignores fields hidden by section or field logic', () => {
    expect(missingIds({})).toEqual(['product'])
    expect(missingIds({ product: 'Door' })).toEqual(['doorSize'])
    expect(missingIds({ product: 'Guide' })).toEqual(['railSize'])
  })

  it('passes once every visible required field is filled', () => {
    expect(missingIds({ doorSize: '36', product: 'Door' })).toEqual([])
  })

  it('ignores fields the start step hides', () => {
    expect(missingIds({ product: 'Door' }, new Set(['doorSize']))).toEqual([])
  })
})

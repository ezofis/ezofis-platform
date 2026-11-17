import { describe, expect, it } from 'vitest'
import type { CheckField, CheckTemplate } from '@/api/v6/agentChecks'
import {
  arrayPathOf,
  checkProblems,
  checksDirty,
  innerFields,
  newBuilder,
  parentScope,
  parseList,
  refOptions,
  scopeOptions,
} from './agentChecksModel'

const f = (path: string, extra: Partial<CheckField> = {}): CheckField => ({
  array: false,
  in_array: null,
  label: path,
  path,
  relative: path,
  type: 'string',
  ...extra,
})
const fields: CheckField[] = [
  f('freight'),
  f('orders[]', { array: true, relative: 'orders', type: 'array' }),
  f('orders[].status', { in_array: 'orders[]', relative: 'status' }),
  f('orders[].lines[]', {
    array: true,
    in_array: 'orders[]',
    relative: 'lines',
    type: 'array',
  }),
  f('orders[].lines[].qty', { in_array: 'orders[].lines[]', relative: 'qty' }),
]

describe('agent checks model', () => {
  it('offers every list as a scope and the right fields for each level', () => {
    expect(scopeOptions(fields).map((o) => o.id)).toEqual([
      'orders[]',
      'orders[].lines[]',
    ])
    expect(refOptions(fields, null).map((o) => o.id)).toEqual([
      'output.freight',
    ])
    expect(refOptions(fields, 'orders[]').map((o) => o.id)).toEqual([
      'output.freight',
      'item.status',
    ])
    expect(refOptions(fields, 'orders[].lines[]').map((o) => o.id)).toEqual([
      'output.freight',
      'parent.status',
      'item.qty',
    ])
    expect(refOptions(fields, 'orders[]', true).map((o) => o.id)).toEqual([
      'output.orders',
      'item.lines',
    ])
    expect(parentScope('orders[].lines[]')).toBe('orders[]')
    expect(parentScope('orders[]')).toBeNull()
  })

  it('finds the list a reference points to and the fields inside it', () => {
    const path = arrayPathOf(fields, 'orders[]', 'item.lines')
    expect(path).toBe('orders[].lines[]')
    expect(innerFields(fields, path).map((x) => x.relative)).toEqual(['qty'])
  })

  it('starts a builder from a template with empty parts', () => {
    const t: CheckTemplate = {
      id: 'required_when',
      needs_when: true,
      params: [
        { name: 'field', type: 'field' },
        { kinds: ['count'], name: 'm', type: 'measure' },
        { name: 'v', type: 'list' },
      ],
      sentence: '',
      title: 'Required when',
    }
    const b = newBuilder(t)
    expect(b.template).toBe('required_when')
    expect(b.when).toHaveLength(1)
    expect(b.params.v).toEqual([])
    expect(b.params.m).toMatchObject({ kind: 'count' })
  })

  it('parses lists, finds problems and ignores the reading when comparing', () => {
    expect(parseList('0, 375, abc,')).toEqual([0, 375, 'abc'])
    expect(
      checkProblems([
        { id: '', severity: 'error' },
        { expect: '', id: 'A', severity: 'error' },
      ]),
    ).toHaveLength(3)
    expect(
      checkProblems([
        { expect: 'x', id: 'A', severity: 'error' },
        { expect: 'y', id: 'a', severity: 'error' },
      ]),
    ).toHaveLength(1)
    const a = {
      expect: 'x',
      id: 'A',
      plain: { kind: 'advanced' as const, source: null, text: null },
      severity: 'error' as const,
    }
    expect(checksDirty([a], [{ ...a, plain: undefined }])).toBe(false)
    expect(checksDirty([a], [{ ...a, severity: 'warn' }])).toBe(true)
  })
})

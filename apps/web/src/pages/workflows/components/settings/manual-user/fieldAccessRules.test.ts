import { describe, expect, it } from 'vitest'
import {
  getStageEditableFieldIds,
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '@/pages/requests/utils/stageFormAccess'
import {
  personRuleCount,
  readFieldAccess,
  writeFieldAccess,
} from './fieldAccessRules'

const fields = ['a', 'b', 'c']

describe('readFieldAccess', () => {
  it('reads a step with no settings as every field editable', () => {
    const grid = readFieldAccess({}, fields)
    expect(Object.values(grid).map((r) => r.access)).toEqual([
      'edit',
      'edit',
      'edit',
    ])
  })

  it('reads hidden, editable and required fields from the everyone rules', () => {
    const grid = readFieldAccess(
      {
        formEditAccess: 'CUSTOM',
        formEditControls: [{ formFields: ['a'], userId: '' }],
        formSecureControls: [
          { formFields: ['c'], userId: '', visibilityMode: 'HIDE' },
        ],
        formVisibilityAccess: 'CUSTOM',
        mandatoryFields: ['b'],
      },
      fields,
    )
    expect(grid).toEqual({
      a: { access: 'edit', required: false },
      b: { access: 'edit', required: true },
      c: { access: 'hide', required: false },
    })
  })

  it('reads "show only" rules as hiding the other fields', () => {
    const grid = readFieldAccess(
      {
        formSecureControls: [
          { formFields: ['a'], userId: '', visibilityMode: 'SHOW' },
        ],
        formVisibilityAccess: 'CUSTOM',
      },
      fields,
    )
    expect(grid.b.access).toBe('hide')
    expect(grid.a.access).toBe('edit')
  })
})

describe('writeFieldAccess', () => {
  it('stores "All fields" when everything is editable', () => {
    const out = writeFieldAccess({}, readFieldAccess({}, fields))
    expect(out.formEditAccess).toBe('ALL')
    expect(out.formVisibilityAccess).toBe('ALL')
    expect(out.mandatoryFields).toEqual([])
  })

  it('keeps rules for specific people and replaces only the everyone rule', () => {
    const data = {
      formEditAccess: 'CUSTOM',
      formEditControls: [
        { formFields: ['b'], id: 'p1', userId: 'u1' },
        { formFields: ['a'], id: 'old', userId: '' },
      ],
    }
    const out = writeFieldAccess(data, {
      a: { access: 'view', required: false },
      b: { access: 'edit', required: false },
      c: { access: 'hide', required: false },
    })
    expect(out.formEditControls).toEqual([
      { formFields: ['b'], id: 'p1', userId: 'u1' },
      { formFields: ['b'], id: 'everyone', userId: '' },
    ])
    expect(personRuleCount(data)).toBe(1)
  })

  it('makes a required field editable, and never requires a hidden one', () => {
    const out = writeFieldAccess(
      {},
      {
        a: { access: 'view', required: true },
        b: { access: 'hide', required: true },
        c: { access: 'view', required: false },
      },
    )
    expect(out.mandatoryFields).toEqual(['a'])
    expect(out.formEditControls).toEqual([
      { formFields: ['a'], id: 'everyone', userId: '' },
    ])
  })

  it('is what the request page applies for any person on the step', () => {
    const settings = writeFieldAccess(
      { users: ['u1', 'u2'] },
      {
        a: { access: 'edit', required: false },
        b: { access: 'view', required: false },
        c: { access: 'hide', required: false },
      },
    )
    expect([...(getStageHiddenFieldIds(settings, fields, 'u2') || [])]).toEqual(
      ['c'],
    )
    expect([...(getStageEditableFieldIds(settings, 'u2') || [])]).toEqual(['a'])
    expect(
      [...(getStageReadOnlyFieldIds(settings, fields, 'u2') || [])].sort(),
    ).toEqual(['b', 'c'])
  })
})

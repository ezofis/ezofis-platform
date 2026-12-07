import { describe, expect, it } from 'vitest'
import {
  composeRequestTitle,
  effectiveMaxPick,
  EMPTY_MULTI_FORM,
  extraFormOptions,
  formsToFill,
  mainFormOptions,
  maxPickError,
  type MultiFormSettings,
  parseFormsCondition,
  parseMultiFormSettings,
  parseStageFormAccess,
  requestTitleFieldsOf,
  requestTitleModeOf,
  sameFormId,
  serializeMultiFormSettings,
  stageAccessFor,
  stageFieldSettingsFor,
  stagePreview,
  validateMultiFormSettings,
  validatePickedForms,
  withMaxPick,
} from './multiForm'

const settings = (
  patch: Partial<MultiFormSettings> = {},
): MultiFormSettings => ({
  enabled: true,
  forms: [
    { formId: '1', required: true },
    { formId: '2', required: false },
    { formId: '3', required: false },
    { formId: '4', required: false },
  ],
  initiateRule: 'PICK',
  maxPick: 2,
  pickMode: 'CUSTOM',
  question: '',
  ...patch,
})

describe('parseMultiFormSettings', () => {
  it('reads a missing or broken value as the one-form default', () => {
    expect(parseMultiFormSettings(undefined)).toEqual(EMPTY_MULTI_FORM)
    expect(parseMultiFormSettings('x')).toEqual(EMPTY_MULTI_FORM)
  })

  it('drops duplicate and empty form ids and keeps the order', () => {
    const parsed = parseMultiFormSettings({
      enabled: true,
      forms: [
        { formId: 5, required: true },
        { formId: '5' },
        { formId: '' },
        { formId: 7 },
      ],
      maxPick: 0,
      pickMode: 'SINGLE',
    })
    expect(parsed.forms).toEqual([
      { formId: '5', required: true },
      { formId: '7', required: false },
    ])
    expect(parsed.maxPick).toBe(1)
    expect(parsed.pickMode).toBe('SINGLE')
  })

  it('reads an older "fill all forms" save as every form being Required', () => {
    const parsed = parseMultiFormSettings({
      enabled: true,
      forms: [{ formId: 'a', required: true }, { formId: 'b' }],
      initiateRule: 'ALL',
    })
    expect(parsed.initiateRule).toBe('PICK')
    expect(parsed.forms.every((f) => f.required)).toBe(true)
  })

  it('treats a limit of 1 as single choice', () => {
    expect(withMaxPick(settings(), 1).pickMode).toBe('SINGLE')
    expect(withMaxPick(settings(), 2).pickMode).toBe('CUSTOM')
    expect(serializeMultiFormSettings(settings({ maxPick: 1 }))?.pickMode).toBe(
      'SINGLE',
    )
  })

  it('round-trips through serialize', () => {
    const value = settings({ question: '  Which cover?  ' })
    const parsed = parseMultiFormSettings(serializeMultiFormSettings(value))
    expect(parsed).toEqual({ ...value, question: 'Which cover?' })
  })

  it('saves nothing for a workflow that never used it', () => {
    expect(serializeMultiFormSettings(EMPTY_MULTI_FORM)).toBeNull()
  })
})

describe('pick rules', () => {
  it('limits a custom number to the optional forms', () => {
    expect(maxPickError(settings({ maxPick: 3 }))).toBeNull()
    expect(maxPickError(settings({ maxPick: 5 }))).toBe(
      'Only 3 optional forms are added to this workflow. Enter a number from 1 to 3.',
    )
    expect(maxPickError(settings({ maxPick: null }))).toBeNull()
  })

  it('needs at least two forms', () => {
    expect(
      validateMultiFormSettings(
        settings({ forms: [{ formId: '1', required: true }] }),
      ),
    ).toBe('Add at least one sub form, or switch Number of forms to One form.')
  })

  it('single choice picks exactly one', () => {
    const single = settings({ pickMode: 'SINGLE' })
    expect(effectiveMaxPick(single)).toBe(1)
    expect(validatePickedForms(single, [])).toBe(
      'Pick one form before you submit.',
    )
    expect(validatePickedForms(single, ['2', '3'])).toBe(
      'You can pick only one form.',
    )
    expect(validatePickedForms(single, ['2'])).toBeNull()
  })

  it('custom number allows up to the limit', () => {
    expect(validatePickedForms(settings(), ['2', '3'])).toBeNull()
    expect(validatePickedForms(settings(), ['2', '3', '4'])).toBe(
      'You can pick up to 2 forms.',
    )
  })

  it('fills must-fill forms plus the picked ones, or all forms', () => {
    expect(formsToFill(settings(), ['3']).map((f) => f.formId)).toEqual([
      '1',
      '3',
    ])
    expect(
      formsToFill(settings({ initiateRule: 'ALL' }), []).map((f) => f.formId),
    ).toEqual(['1', '2', '3', '4'])
    expect(
      validatePickedForms(settings({ initiateRule: 'ALL' }), []),
    ).toBeNull()
  })
})

describe('stage form access', () => {
  it('defaults to view only and hides unfilled forms', () => {
    const access = stageAccessFor([], '9')
    expect(access).toMatchObject({ access: 'VIEW', whenNotFilled: 'HIDE' })
    expect(stagePreview(access, true)).toBe('VIEW')
    expect(stagePreview(access, false)).toBe('NOT_FILLED')
  })

  it('keeps must complete for edit access only', () => {
    const list = parseStageFormAccess([
      { access: 'EDIT', formId: 1, mustComplete: true, whenNotFilled: 'SHOW' },
      { access: 'VIEW', formId: 2, mustComplete: true },
      { access: 'HIDDEN', formId: 3 },
    ])
    expect(list.map((a) => a.mustComplete)).toEqual([true, false, false])
    expect(stagePreview(list[0], false)).toBe('EMPTY_EDIT')
    expect(stagePreview(list[2], true)).toBe('HIDDEN')
  })
})

describe('forms condition', () => {
  it('reads defaults and de-duplicates forms', () => {
    expect(parseFormsCondition(null)).toEqual({
      combine: 'ANY',
      forms: [],
      operator: 'FILLED',
    })
    expect(
      parseFormsCondition({
        combine: 'ALL',
        forms: [1, '1', 2],
        operator: 'NOT_FILLED',
      }),
    ).toEqual({ combine: 'ALL', forms: ['1', '2'], operator: 'NOT_FILLED' })
  })

  it('compares form ids as text', () => {
    expect(sameFormId(12, '12')).toBe(true)
    expect(sameFormId('0', 0)).toBe(false)
  })
})

describe('request title from several forms', () => {
  it('reads the title fields in order, falling back to the single field', () => {
    expect(requestTitleFieldsOf({ requestTitleField: 'a' })).toEqual(['a'])
    expect(
      requestTitleFieldsOf({
        requestTitleField: 'a',
        requestTitleFields: ['b', 'a', 'b'],
      }),
    ).toEqual(['b', 'a'])
    expect(requestTitleFieldsOf(null)).toEqual([])
  })

  it('uses the first value, or joins them all, skipping empty ones', () => {
    expect(composeRequestTitle(['', 'Asha', 'TN01'], 'FIRST')).toBe('Asha')
    expect(composeRequestTitle(['', 'Asha', null, 'TN01'], 'JOIN')).toBe(
      'Asha - TN01',
    )
    expect(composeRequestTitle(['', undefined], 'JOIN')).toBeNull()
    expect(requestTitleModeOf({ requestTitleMode: 'JOIN' })).toBe('JOIN')
    expect(requestTitleModeOf({})).toBe('FIRST')
  })
})

describe('stage field settings per form', () => {
  const stage = {
    formEditAccess: 'NONE',
    formFieldAccess: {
      'FORM-B': { formEditAccess: 'CUSTOM', mandatoryFields: ['x'] },
    },
    users: ['u1'],
  }

  it('keeps the first form on the stage and the others in formFieldAccess', () => {
    expect(stageFieldSettingsFor(stage, 'a', true)).toBe(stage)
    expect(stageFieldSettingsFor(stage, 'form-b', false)).toEqual({
      formEditAccess: 'CUSTOM',
      mandatoryFields: ['x'],
      selectedUsers: undefined,
      users: ['u1'],
    })
    expect(
      stageFieldSettingsFor(stage, 'form-c', false).formEditAccess,
    ).toBeUndefined()
  })
})

describe('form pickers by Form Type', () => {
  const forms = [
    { id: 'w1', type: 'WORKFLOW' },
    { id: 'e1', type: 'EXTRA' },
    { id: 'm1', type: 'MASTER' },
    { id: 'old', type: null },
    { id: 'e2', type: 'extra' },
  ]
  const ids = (list: { id: unknown }[]) => list.map((f) => f.id)

  it('main form: Workflow forms and untyped forms only', () => {
    expect(ids(mainFormOptions(forms))).toEqual(['w1', 'old'])
  })

  it('main form: keeps the saved form even with another type', () => {
    expect(ids(mainFormOptions(forms, 'M1'))).toEqual(['w1', 'm1', 'old'])
  })

  it('sub forms: Sub forms only', () => {
    expect(ids(extraFormOptions(forms))).toEqual(['e1', 'e2'])
  })

  it('sub forms: keeps forms already in the workflow', () => {
    expect(ids(extraFormOptions(forms, ['m1', 'w1']))).toEqual([
      'w1',
      'e1',
      'm1',
      'e2',
    ])
  })
})

import { describe, expect, it } from 'vitest'
import type { EvalCase, EvalCaseRow } from '@/api/v6/agentEvaluation'
import {
  caseToForm,
  expectedText,
  formatOfFile,
  formToBody,
  IMPORT_SAMPLES,
  parseFieldLines,
  percent,
  sampleHref,
  sortRows,
} from './evaluationModel'

const original: EvalCase = {
  expected: { category: 'office', decision: 'approve' },
  id: 'c1',
  important: true,
  inputs: {
    fields: { amount: 450 },
    files: [{ name: 'a.pdf' }],
    message: 'Hi',
  },
  name: 'Small order',
  notes: '',
  tags: ['important'],
  testSetId: 's1',
}

describe('evaluationModel', () => {
  it('shows a case in the form and sends it back unchanged', () => {
    const form = caseToForm(original)
    expect(form).toMatchObject({
      decision: 'approve',
      fields: 'amount: 450',
      message: 'Hi',
    })
    const { body, problems } = formToBody(form, original)
    expect(problems).toEqual([])
    // the number keeps its type; files and other expected keys stay
    expect(body.inputs).toEqual({
      fields: { amount: 450 },
      files: [{ name: 'a.pdf' }],
      message: 'Hi',
    })
    expect(body.expected).toEqual({ category: 'office', decision: 'approve' })
  })

  it('sends a changed field as text and reports bad lines', () => {
    expect(parseFieldLines('amount: 500\n\nbad line', { amount: 450 })).toEqual(
      {
        fields: { amount: '500' },
        problems: ['bad line'],
      },
    )
  })

  it('sends no expected object when the decision is empty', () => {
    const { body } = formToBody({
      decision: ' ',
      fields: '',
      important: false,
      message: 'x',
      name: ' New ',
      notes: '',
    })
    expect(body).toMatchObject({
      expected: null,
      inputs: { message: 'x' },
      name: 'New',
    })
  })

  it('puts wrong cases first, important ones on top', () => {
    const row = (
      caseId: string,
      result: EvalCaseRow['result'],
      important = false,
    ) => ({
      caseId,
      important,
      name: caseId,
      result,
      runs: 1,
      runsRight: 0,
      whyShort: '',
    })
    expect(
      sortRows([
        row('a', 'right'),
        row('b', 'different'),
        row('c', 'error', true),
        row('d', 'not_run'),
      ]).map((r) => r.caseId),
    ).toEqual(['c', 'b', 'a', 'd'])
  })

  it('formats a share', () => {
    expect(percent(0.8333)).toBe('83%')
    expect(percent(null)).toBe('–')
  })
})

describe('import helpers', () => {
  it('suggests a format from the file name and offers valid samples', () => {
    expect(formatOfFile('cases.JSON')).toBe('json')
    expect(formatOfFile('cases.csv')).toBe('csv')
    expect(formatOfFile('cases.xlsx')).toBeNull()
    expect(JSON.parse(IMPORT_SAMPLES.json)).toHaveLength(2)
    expect(IMPORT_SAMPLES.csv.split('\n')[0]).toBe(
      'name,message,expected,tags,important,notes,amount',
    )
    expect(decodeURIComponent(sampleHref('json'))).toMatch(
      /^data:application\/json;charset=utf-8,\[/,
    )
    expect(expectedText({ decision: 'approve' })).toBe('approve')
    expect(expectedText(null)).toBe('')
  })
})

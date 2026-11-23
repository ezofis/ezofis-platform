import { describe, expect, it } from 'vitest'
import type { FormulaTool } from '@/api/v6/agentTools'
import {
  emptyTool,
  namesAt,
  newInput,
  newStep,
  sampleDefaults,
  sampleInputs,
  sandboxWords,
  toolProblems,
  toolSlug,
  toolSummary,
} from './agentToolsModel'

const budget: FormulaTool = {
  description: 'Check an amount against its category limit.',
  inputs: [
    { name: 'amount', required: true, type: 'number' },
    { name: 'category', required: true, type: 'string' },
  ],
  name: 'budget_check',
  result: [{ expr: 'within ? "ok" : "over"', name: 'status', type: 'string' }],
  steps: [
    { id: 'limit_row', key: 'category', kind: 'lookup', table: 'limits' },
    {
      expr: 'limit_row.found && amount <= double(limit_row.row.limit)',
      id: 'within',
      kind: 'calc',
    },
  ],
}

describe('agentToolsModel', () => {
  it('accepts a complete tool and describes it in one sentence', () => {
    expect(toolProblems(budget)).toEqual([])
    expect(toolSummary(budget)).toBe('Takes amount, category; gives status.')
  })

  it('says what is missing, in plain words', () => {
    const p = toolProblems({
      ...emptyTool(),
      description: ' ',
      name: 'Budget Check',
      steps: [
        { id: 'a', key: '', kind: 'lookup', table: '' },
        { expr: '', id: 'b', kind: 'calc' },
      ],
    })
    expect(p.join('\n')).toContain('tool name')
    expect(p.join('\n')).toContain('Say what the tool does')
    expect(p.join('\n')).toContain('choose a table')
    expect(p.join('\n')).toContain('write the calculation')
    expect(p.join('\n')).toContain('say how to work it out')
  })

  it('refuses built-in names, duplicate names and optional inputs without a default', () => {
    expect(toolProblems({ ...budget, name: 'calculate' }).length).toBe(1)
    const dup = toolProblems({
      ...budget,
      steps: [{ expr: '1', id: 'amount', kind: 'calc' }],
    })
    expect(dup.join()).toContain('must all be different')
    const opt = toolProblems({
      ...budget,
      inputs: [{ name: 'x', required: false, type: 'string' }],
    })
    expect(opt.join()).toContain('needs a default')
  })

  it('flags file, network and code access the way the server does, but not text or columns', () => {
    const bad = (expr: string) =>
      toolProblems({ ...budget, result: [{ expr, name: 'r', type: 'string' }] })
    expect(bad('open("/etc/passwd")').join()).toContain('"open" is not allowed')
    expect(bad('http.get("x")').join()).toContain('http')
    expect(bad('os.system("ls")').join()).toContain('os')
    expect(bad('category == "open"')).toEqual([])
    expect(bad('limit_row.row.path')).toEqual([])
    expect(sandboxWords('__import__("os") && eval(x)')).toEqual([
      '__import__',
      'eval',
    ])
  })

  it('lists the names an expression may use at each point', () => {
    expect(namesAt(budget, 0).map((n) => n.insert)).toEqual([
      'amount',
      'category',
    ])
    expect(namesAt(budget, 1).map((n) => n.insert)).toEqual([
      'amount',
      'category',
      'limit_row.found',
      'limit_row.row.',
    ])
    expect(namesAt(budget, 2).map((n) => n.insert)).toContain('within')
  })

  it('makes unique names for new inputs and steps', () => {
    const t = { ...budget, inputs: [{ ...newInput(budget), name: 'input1' }] }
    expect(newInput(t).name).toBe('input2')
    expect(newStep(budget, 'lookup').id).toBe('row1')
    expect(newStep(budget, 'rules').rules).toHaveLength(1)
    expect(toolSlug('Budget check!')).toBe('budget_check')
    expect(toolSlug('9 lives')).toBe('lives')
  })

  it('turns sample text into typed inputs and says what is wrong', () => {
    expect(
      sampleInputs(budget, { amount: '6,000.5', category: 'travel' }).inputs,
    ).toEqual({
      amount: 6000.5,
      category: 'travel',
    })
    expect(
      sampleInputs(budget, { amount: 'lots', category: 'travel' }).error,
    ).toContain('number')
    expect(sampleInputs(budget, { amount: '', category: 'x' }).error).toContain(
      'amount',
    )
    const opt: FormulaTool = {
      ...budget,
      inputs: [
        { name: 'n', required: true, type: 'integer' },
        { default: true, name: 'flag', required: false, type: 'boolean' },
      ],
    }
    expect(sampleInputs(opt, { flag: '', n: '3' }).inputs).toEqual({ n: 3 })
    expect(sampleInputs(opt, { flag: 'yes', n: '3.5' }).error).toContain(
      'whole number',
    )
    expect(sampleDefaults(opt)).toEqual({ flag: 'true', n: '' })
  })
})

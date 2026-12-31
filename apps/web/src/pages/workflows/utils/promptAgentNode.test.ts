import { describe, expect, it } from 'vitest'
import { flattenOutput } from './agentMapping'
import {
  answerSchema,
  keepCorrections,
  promptAgentIssues,
  type PromptAgentSettings,
  toOwnPrompt,
} from './promptAgentNode'
import { countStepIssues } from './stepIssues'

const complete: PromptAgentSettings = {
  format: {
    fields: [{ name: 'supplier', required: true, type: 'text' }],
    kind: 'json',
  },
  prompt: 'Read the supplier.',
  routes: [
    { to: 'next', when: 'SUCCEEDED' },
    { to: 'fix', when: '*' },
  ],
}
const edges = [{ target: 'next' }, { target: 'fix' }]

describe('promptAgentIssues', () => {
  it('is empty for a complete step, also with a plain text answer', () => {
    expect(promptAgentIssues(complete, edges)).toEqual([])
    const text = { ...complete, format: { fields: [], kind: 'text' as const } }
    expect(promptAgentIssues(text, edges)).toEqual([])
  })

  it('names what is missing', () => {
    expect(promptAgentIssues({}, [])).toEqual(['prompt', 'success', 'failure'])
    expect(
      promptAgentIssues({ ...complete, format: undefined }, edges),
    ).toEqual(['format'])
    expect(promptAgentIssues(complete, [{ target: 'next' }])).toEqual([
      'failure',
    ])
  })

  it('does not ask an older step for a prompt or a format', () => {
    const older = { routes: complete.routes, step: 'classification' }
    expect(promptAgentIssues(older, edges)).toEqual([])
  })

  it('is counted on the canvas', () => {
    const node = { data: { toolType: 'prompt_agent' }, id: 'p' }
    expect(countStepIssues(node, [node], [])).toBe(3)
  })
})

describe('keepCorrections', () => {
  const next = {
    fields: [
      { name: 'total', required: false, type: 'text' as const },
      { name: 'date', required: false, type: 'date' as const },
    ],
    kind: 'json' as const,
  }
  const before = {
    fields: [{ name: 'total', required: true, type: 'number' as const }],
    kind: 'json' as const,
  }

  it('keeps the type and required of fields that are still there', () => {
    expect(keepCorrections({ ...next, source: 'ai' }, before).fields).toEqual([
      before.fields[0],
      next.fields[1],
    ])
  })

  it('keeps only required for a JSON sample', () => {
    expect(
      keepCorrections({ ...next, source: 'sample' }, before).fields[0],
    ).toEqual({ name: 'total', required: true, type: 'text' })
  })
})

describe('answerSchema', () => {
  it('offers the answer fields and tables for the form mapping', () => {
    const rows = flattenOutput(
      answerSchema({
        fields: [
          { name: 'total', required: false, type: 'number' },
          {
            fields: [{ name: 'qty', required: false, type: 'number' }],
            name: 'lines',
            required: false,
            type: 'list',
          },
        ],
        kind: 'json',
      }),
    )
    expect(rows.map((r) => [r.path, r.kind])).toEqual(
      expect.arrayContaining([
        ['result.total', expect.any(String)],
        ['result.lines', 'table'],
      ]),
    )
    const text = flattenOutput(answerSchema({ fields: [], kind: 'text' }))
    expect(text.map((r) => r.path)).toContain('text')
  })
})

describe('toOwnPrompt', () => {
  it('fills a field that took Extraction Status from Status', () => {
    const own = toOwnPrompt(
      {
        form: {
          formId: 'f',
          mapping: [
            { controlJsonId: 'a', kind: 'field', path: 'Extraction Status' },
            { controlJsonId: 'b', kind: 'field', path: 'finished_at' },
          ],
        },
        step: 'ocr_to_json',
      },
      { format: { fields: [], kind: 'text' }, prompt: 'Read it.' },
    )
    expect(own.step).toBeUndefined()
    expect(own.form?.mapping.map((m) => m.path)).toEqual([
      'Status',
      'finished_at',
    ])
  })
})

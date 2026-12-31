// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  classificationIssues,
  type ClassificationSettings,
  formFieldLabels,
  readsOf,
} from './classificationNode'
import { exportWorkflow } from './exportWorkflow'
import { importWorkflow } from './importWorkflow'
import { countStepIssues, getStepKind } from './stepIssues'

const complete: ClassificationSettings = {
  categories: [{ id: 'invoice', label: 'Invoice' }],
  fields: ['Request type'],
  readFile: true,
  readForm: true,
  routes: [
    { to: 'acc', when: 'invoice' },
    { to: 'admin', when: 'other' },
    { to: 'person', when: 'unsure' },
  ],
}
const edges = ['acc', 'admin', 'person'].map((target) => ({
  id: target,
  source: 'c',
  target,
}))
const step = (classification?: ClassificationSettings) => ({
  data: { classification, toolType: 'document_classification' },
  id: 'c',
})

describe('classificationIssues', () => {
  it('is empty for a complete step', () => {
    expect(classificationIssues(complete, edges)).toEqual([])
    expect(countStepIssues(step(complete), [step(complete)], edges)).toBe(0)
  })

  it('names what is missing on a new step', () => {
    expect(classificationIssues({}, [])).toEqual(['categories', 'routes'])
  })

  it('needs a connected step for every result, Other and Unsure included', () => {
    expect(classificationIssues(complete, edges.slice(0, 2))).toEqual([
      'routes',
    ])
  })

  it('needs something to read', () => {
    expect(
      classificationIssues(
        { ...complete, readFile: false, readForm: false },
        edges,
      ),
    ).toEqual(['source'])
  })
})

describe('readsOf', () => {
  it('reads the form too, unless the workflow starts from an email', () => {
    const form = { data: { toolType: 'manual_user' } }
    const mail = { data: { toolType: 'gmail' } }
    expect(readsOf({}, [form])).toEqual({ readFile: true, readForm: true })
    expect(readsOf({}, [mail])).toEqual({ readFile: true, readForm: false })
    expect(readsOf({ readForm: true }, [mail]).readForm).toBe(true)
  })
})

describe('formFieldLabels', () => {
  it('lists each field once, without layout and file fields', () => {
    const form = {
      panels: [
        {
          fields: [
            { label: 'Type', type: 'SINGLE_SELECT' },
            { label: 'Line', type: 'DIVIDER' },
            { label: 'File', type: 'FILE_UPLOAD' },
          ],
        },
      ],
      secondaryPanels: [{ fields: [{ label: 'Type' }, { label: 'Notes' }] }],
    }
    expect(formFieldLabels(JSON.stringify(form))).toEqual(['Type', 'Notes'])
    expect(formFieldLabels(null)).toEqual([])
  })
})

describe('saving and opening the workflow', () => {
  it('keeps the step type and its settings', () => {
    expect(getStepKind(step().data)).toBe('agent')
    const node = {
      ...step(complete),
      data: { ...step(complete).data, label: 'Classification' },
      position: { x: 0, y: 0 },
      type: 'custom',
    }
    const saved = exportWorkflow([node] as any, [] as any) as any
    const block = saved.blocks.find((b: any) => b.id === 'c')
    expect(block.type).toBe('DOCUMENT_CLASSIFICATION')
    expect(block.settings.classification).toEqual(complete)

    const opened = importWorkflow(saved) as any
    const again = opened.nodes.find((n: any) => n.id === 'c')
    expect(again.data.toolType).toBe('document_classification')
    expect(again.data.classification).toEqual(complete)
  })
})

import type { Edge, Node } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import { runActions } from './builderActions'

const node = (id: string, toolType: string, y = 0): Node => ({
  data: { label: id, toolType },
  id,
  position: { x: 0, y },
  type: 'custom',
})
const edge = (source: string, target: string, action?: string): Edge => ({
  data: action ? { action, proceedAction: action } : undefined,
  id: `${source}-${target}`,
  source,
  target,
})
const nodes = [
  node('start', 'gmail', 0),
  node('ocr', 'ocr_agent', 250),
  node('end', 'end', 500),
]
const edges = [edge('start', 'ocr'), edge('ocr', 'end', 'SUCCEEDED')]

describe('EZOFIS AI canvas actions', () => {
  it('adds a step between a step and the next one, moving what follows down', () => {
    const out = runActions(
      [
        {
          after: 'ocr',
          name: 'Review',
          op: 'add_step',
          ref: 'r',
          tool: 'manual_user',
        },
        { op: 'set', step: 'r', values: { partialApprove: 'ALL' } },
      ],
      nodes,
      edges,
    )
    const added = out.nodes.find((n) => n.data.label === 'Review')!
    expect(added.data).toMatchObject({
      partialApprove: 'ALL',
      toolType: 'manual_user',
    })
    expect(
      out.edges.some(
        (e) =>
          e.source === 'ocr' &&
          e.target === added.id &&
          e.data?.action === 'SUCCEEDED',
      ),
    ).toBe(true)
    expect(
      out.edges.some((e) => e.source === added.id && e.target === 'end'),
    ).toBe(true)
    expect(
      out.edges.some((e) => e.source === 'ocr' && e.target === 'end'),
    ).toBe(false)
    expect(out.nodes.find((n) => n.id === 'end')!.position.y).toBe(750)
    expect(out.nodes.find((n) => n.id === 'start')!.position.y).toBe(0)
  })

  it('deletes a step and joins the steps around it', () => {
    const out = runActions([{ op: 'delete_step', step: 'ocr' }], nodes, edges)
    expect(out.nodes.map((n) => n.id)).toEqual(['start', 'end'])
    expect(
      out.edges.some((e) => e.source === 'start' && e.target === 'end'),
    ).toBe(true)
  })

  it('never deletes the first step or changes what a step is', () => {
    expect(() =>
      runActions([{ op: 'delete_step', step: 'start' }], nodes, edges),
    ).toThrow(/starts the workflow/)
    expect(() =>
      runActions(
        [{ op: 'set', step: 'ocr', values: { toolType: 'end' } }],
        nodes,
        edges,
      ),
    ).toThrow()
  })

  it('renames, sets nested options and changes a route', () => {
    const out = runActions(
      [
        { name: 'Read invoice', op: 'rename', step: 'ocr' },
        {
          op: 'set',
          step: 'ocr',
          values: { 'agentNode.onFailed.maxAttempts': 3 },
        },
        { from: 'ocr', op: 'set_route', route: 'FAILED', to: 'end' },
      ],
      nodes,
      edges,
    )
    const ocr = out.nodes.find((n) => n.id === 'ocr')!
    expect(ocr.data.label).toBe('Read invoice')
    expect((ocr.data as any).agentNode.onFailed.maxAttempts).toBe(3)
    expect(out.edges.find((e) => e.source === 'ocr')!.data?.action).toBe(
      'FAILED',
    )
  })
})

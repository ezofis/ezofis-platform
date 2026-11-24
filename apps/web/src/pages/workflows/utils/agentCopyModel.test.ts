import type { Node } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import {
  looksLikeCopySlug,
  repointAgentNodes,
  savedWorkflowId,
} from './agentCopyModel'

const agentNode = (id: string, slug: string, extra = {}): Node =>
  ({
    data: {
      agentNode: {
        agentSlug: slug,
        pinnedVersion: 3,
        versionPolicy: 'pinned',
        ...extra,
      },
      label: id,
    },
    id,
    position: { x: 0, y: 0 },
  }) as Node

describe('agentCopyModel', () => {
  it('recognises the slug of a workflow copy and nothing else', () => {
    expect(looksLikeCopySlug('invoice-prep--3333abcd')).toBe(true)
    expect(looksLikeCopySlug('invoice-prep--3333abcd-9f2e')).toBe(true)
    expect(looksLikeCopySlug('invoice-prep')).toBe(false)
    expect(looksLikeCopySlug('invoice--prep')).toBe(false)
  })

  it('accepts only a saved workflow id', () => {
    expect(savedWorkflowId('33333333-3333-4333-8333-333333333333')).toBe(
      '33333333-3333-4333-8333-333333333333',
    )
    expect(savedWorkflowId('')).toBe('')
    expect(savedWorkflowId('42')).toBe('')
    expect(savedWorkflowId(undefined)).toBe('')
  })

  it('points every step of that agent at the copy, and no other step', () => {
    const nodes = [
      agentNode('a', 'invoice-prep'),
      agentNode('b', 'invoice-prep'),
      agentNode('c', 'other-agent'),
      { data: {}, id: 'd', position: { x: 0, y: 0 } } as Node,
    ]
    const next = repointAgentNodes(
      nodes,
      'invoice-prep',
      'invoice-prep--3333abcd',
    )
    const slugs = next.map(
      (n) =>
        (n.data as { agentNode?: { agentSlug: string } }).agentNode?.agentSlug,
    )
    expect(slugs).toEqual([
      'invoice-prep--3333abcd',
      'invoice-prep--3333abcd',
      'other-agent',
      undefined,
    ])
    expect(next[2]).toBe(nodes[2])
    expect(next[3]).toBe(nodes[3])
  })

  it('drops a version pin that belonged to the other agent and keeps the rest of the step', () => {
    const [moved] = repointAgentNodes(
      [agentNode('a', 'invoice-prep', { timeoutSec: 90 })],
      'invoice-prep',
      'invoice-prep--3333abcd',
    )
    const settings = (moved.data as { agentNode: Record<string, unknown> })
      .agentNode
    expect(settings.versionPolicy).toBe('latest')
    expect(settings.pinnedVersion).toBeUndefined()
    expect(settings.timeoutSec).toBe(90)
  })

  it('returns the same nodes when nothing matches or nothing changes', () => {
    const nodes = [agentNode('a', 'x')]
    expect(repointAgentNodes(nodes, 'y', 'z')).toBe(nodes)
    expect(repointAgentNodes(nodes, 'x', 'x')).toBe(nodes)
  })
})

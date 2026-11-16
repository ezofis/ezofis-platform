// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { exportWorkflow } from './exportWorkflow'
import { importWorkflow } from './importWorkflow'

const excerpt = loadContractFixture(
  'node-settings/rfq-generic.workflow-excerpt.json',
)

const toLegacy = () => {
  const blocks = (excerpt as any).Blocks.map((b: any, i: number) => ({
    id: b.Id,
    left: 0,
    top: i * 200,
    type: b.Type,
    settings: {
      label: b.Id,
      ...(b.Settings || {}),
      ...(b.Type === 'AGENT' ? { toolType: 'agent' } : {}),
    },
  }))
  const rules = ((excerpt as any).Rules || []).map((r: any) => ({
    action: r.ProceedAction,
    fromBlockId: r.FromBlockId,
    id: r.Id,
    toBlockId: r.ToBlockId,
  }))
  return { blocks, layoutVersion: 2, rules }
}

describe('Agent node import / export', () => {
  const { edges, nodes } = importWorkflow(toLegacy())

  it('imports AGENT blocks as agent nodes with the settings untouched', () => {
    const agents = nodes.filter((n: any) => n.data.toolType === 'agent')
    expect(agents.map((n) => n.id)).toEqual(['act_prep', 'act_qualify'])
    const source = (excerpt as any).Blocks.find(
      (b: any) => b.Id === 'act_qualify',
    )
    expect((agents[1].data as any).agentNode).toEqual(source.Settings.agentNode)
    expect((agents[1].data as any).icon).toBe('lucide:bot')
  })

  it('exports the same agentNode, as an AGENT block, and keeps rule ids', () => {
    const out = exportWorkflow(nodes, edges)
    for (const id of ['act_prep', 'act_qualify']) {
      const block = out.blocks.find((b: any) => b.id === id) as any
      const source = (excerpt as any).Blocks.find((b: any) => b.Id === id)
      expect(block.type).toBe('AGENT')
      expect(block.settings.toolType).toBe('agent')
      expect(block.settings.agentNode).toEqual(source.Settings.agentNode)
    }
    const ruleIds = new Set(out.rules.map((r: any) => r.id))
    for (const rule of (excerpt as any).Rules || []) {
      expect(ruleIds.has(rule.Id)).toBe(true)
    }
  })

  it('survives a second import/export cycle unchanged', () => {
    const first = exportWorkflow(nodes, edges)
    const again = importWorkflow(first)
    const second = exportWorkflow(again.nodes, again.edges)
    const pick = (o: any) =>
      o.blocks
        .filter((b: any) => b.type === 'AGENT')
        .map((b: any) => b.settings.agentNode)
    expect(pick(second)).toEqual(pick(first))
  })
})

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { type AgentNodeSettings, cleanAgentNode } from './agentNode'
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

describe('numberSeries.derived is not dropped by the editor', () => {
  const quote = loadContractFixture(
    'node-settings/quote.agent-node.json',
  ) as unknown as AgentNodeSettings

  it('survives import, cleaning and export of an Agent block', () => {
    const legacy = {
      blocks: [
        {
          id: 'act_quote',
          left: 0,
          settings: { agentNode: quote, label: 'Quote', toolType: 'agent' },
          top: 0,
          type: 'AGENT',
        },
      ],
      layoutVersion: 2,
      rules: [],
    }
    const { edges, nodes } = importWorkflow(legacy)
    const node = nodes.find((n: any) => n.id === 'act_quote') as any
    node.data.agentNode = cleanAgentNode(node.data.agentNode)
    const out = exportWorkflow(nodes, edges)
    const saved = (out.blocks.find((b: any) => b.id === 'act_quote') as any)
      .settings.agentNode as AgentNodeSettings
    expect(saved.form?.numberSeries?.derived).toEqual(
      quote.form?.numberSeries?.derived,
    )
    expect(saved.form?.numberSeries?.derived?.map((d) => d.suffix)).toEqual([
      'Q2',
      'Q3',
    ])
  })

  it('is kept when the mapping or protected fields are edited (the panel spreads the form)', () => {
    // Same update shape as AgentInputsMappingSection: form: { ...prev.form, mapping: next }.
    const edited = {
      ...quote,
      form: { ...(quote.form as any), mapping: [], protectedFields: ['x'] },
    } as AgentNodeSettings
    expect(cleanAgentNode(edited).form?.numberSeries?.derived).toHaveLength(2)
  })
})

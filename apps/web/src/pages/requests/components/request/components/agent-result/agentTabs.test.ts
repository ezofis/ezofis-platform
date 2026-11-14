// Which agent tabs a ticket shows, and what they are called, when generic
// Agent nodes (type AGENT) sit beside legacy agent blocks.
import { describe, expect, it } from 'vitest'
import {
  agentHasResponse,
  agentIsRunning,
  formatAgentDisplayLabel,
  getAgentResponseTabs,
} from '../generic-overview/AgentSummaryBoxes'
import { latestRunByActivity } from './agentResultModel'
import { instanceRuns } from './fixtures'

const prep = {
  id: 'act_prep',
  type: 'AGENT',
  settings: {
    agentNode: { display: { tabTitle: 'Documents' } },
    label: 'Document Preparation',
  },
}
const qualify = {
  id: 'act_qualify',
  type: 'AGENT',
  settings: { label: 'Qualify' },
}
const legacyQuote = {
  id: 'act_quote',
  type: 'QUOTE_AGENT',
  settings: { label: 'Quote Agent' },
}
const runs = latestRunByActivity(instanceRuns())

describe('generic Agent nodes in the ticket tabs', () => {
  it('title comes from display.tabTitle, then the node label', () => {
    expect(formatAgentDisplayLabel(prep)).toBe('Documents')
    expect(formatAgentDisplayLabel(qualify)).toBe('Qualify')
  })

  it('has a response only when a run is stored; legacy fields are ignored for AGENT', () => {
    expect(agentHasResponse(qualify, {}, undefined, runs)).toBe(true)
    expect(
      agentHasResponse(qualify, { agentResponse: { x: 1 } }, undefined, {}),
    ).toBe(false)
  })

  it('running = active run, or the ticket sits on the node with no run yet', () => {
    expect(
      agentIsRunning(qualify, { activityId: 'act_qualify' }, undefined, {}),
    ).toBe(true)
    expect(
      agentIsRunning(qualify, { activityId: 'act_qualify' }, undefined, runs),
    ).toBe(false)
    expect(
      agentIsRunning(qualify, { activityId: 'other' }, undefined, {}),
    ).toBe(false)
  })

  it('tabs: newest first, node without run only while current, legacy blocks keep working', () => {
    const tabs = getAgentResponseTabs(
      [prep, qualify, legacyQuote],
      { activityId: 'other' },
      undefined,
      runs,
    )
    expect(tabs.map((b) => b.id)).toEqual(['act_qualify', 'act_prep'])
    const waiting = getAgentResponseTabs(
      [prep, qualify],
      { activityId: 'act_qualify' },
      undefined,
      {},
    )
    expect(waiting.map((b) => b.id)).toEqual(['act_qualify'])
    const legacy = getAgentResponseTabs([legacyQuote], {
      quoteAgentResponse: { quote_result: {} },
    })
    expect(legacy.map((b) => b.id)).toEqual(['act_quote'])
  })
})

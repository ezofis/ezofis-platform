// Which agent tabs a ticket shows, and what they are called, when generic
// Agent nodes (type AGENT) sit beside legacy agent blocks.
import { describe, expect, it } from 'vitest'
import {
  agentHasResponse,
  agentIsRunning,
  formatAgentDisplayLabel,
  getAgentResponseTabs,
  getMergedAgentBlocks,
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

  it('tabs: flow order (newest last), node without run only while current, legacy blocks keep working', () => {
    const tabs = getAgentResponseTabs(
      [prep, qualify, legacyQuote],
      { activityId: 'other' },
      undefined,
      runs,
    )
    expect(tabs.map((b) => b.id)).toEqual(['act_prep', 'act_qualify'])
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

describe('"show together with the next Agent step"', () => {
  const merged = {
    ...prep,
    settings: {
      ...prep.settings,
      agentNode: { display: { showWithNext: true, tabTitle: 'Documents' } },
    },
  }
  const both = { act_prep: runs.act_prep, act_qualify: runs.act_qualify }

  it("one tab: the merged node goes into the next node's tab, which opens first", () => {
    const tabs = getAgentResponseTabs(
      [merged, qualify],
      { activityId: 'x' },
      undefined,
      both,
    )
    expect(tabs.map((b) => b.id)).toEqual(['act_qualify'])
    expect(
      getMergedAgentBlocks(
        'act_qualify',
        [merged, qualify],
        { activityId: 'x' },
        undefined,
        both,
      ).map((b) => b.id),
    ).toEqual(['act_prep'])
  })

  it('while the next node is only running it already hosts the merged result', () => {
    const tabs = getAgentResponseTabs(
      [merged, qualify],
      { activityId: 'act_qualify' },
      undefined,
      { act_prep: runs.act_prep },
    )
    expect(tabs.map((b) => b.id)).toEqual(['act_qualify'])
    expect(
      getMergedAgentBlocks(
        'act_qualify',
        [merged, qualify],
        { activityId: 'act_qualify' },
        undefined,
        { act_prep: runs.act_prep },
      ).map((b) => b.id),
    ).toEqual(['act_prep'])
  })

  it('keeps its own tab when the next node has no tab (never reached): a result is never hidden', () => {
    const tabs = getAgentResponseTabs(
      [merged, qualify],
      { activityId: 'review' },
      undefined,
      { act_prep: runs.act_prep },
    )
    expect(tabs.map((b) => b.id)).toEqual(['act_prep'])
    expect(
      getMergedAgentBlocks(
        'act_qualify',
        [merged, qualify],
        { activityId: 'review' },
        undefined,
        { act_prep: runs.act_prep },
      ),
    ).toEqual([])
  })

  it('a chain A -> B -> C ends up in C; a node without the setting is unchanged', () => {
    const b = {
      ...qualify,
      id: 'act_b',
      settings: { agentNode: { display: { showWithNext: true } }, label: 'B' },
    }
    const c = { id: 'act_c', type: 'AGENT', settings: { label: 'C' } }
    const r = {
      act_prep: runs.act_prep,
      act_b: runs.act_qualify,
      act_c: runs.act_qualify,
    }
    const tabs = getAgentResponseTabs(
      [merged, b, c],
      { activityId: 'x' },
      undefined,
      r,
    )
    expect(tabs.map((x) => x.id)).toEqual(['act_c'])
    expect(
      getMergedAgentBlocks(
        'act_c',
        [merged, b, c],
        { activityId: 'x' },
        undefined,
        r,
      ).map((x) => x.id),
    ).toEqual(['act_prep', 'act_b'])
    expect(
      getAgentResponseTabs(
        [prep, qualify],
        { activityId: 'x' },
        undefined,
        both,
      ).map((x) => x.id),
    ).toEqual(['act_prep', 'act_qualify'])
  })
})

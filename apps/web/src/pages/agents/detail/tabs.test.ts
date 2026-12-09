import { describe, expect, it, vi } from 'vitest'

// The registry only references the tab components; stub them so this stays a pure list test.
vi.mock('./editor-tabs/ChecksTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/InstructionsTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/OutputTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/SkillsTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/TablesTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/ToolsTab', () => ({ default: () => null }))
vi.mock('./editor-tabs/VersionsTab', () => ({ default: () => null }))
vi.mock('./overview/OverviewTab', () => ({ default: () => null }))
vi.mock('./TabPlaceholder', () => ({ default: () => null }))
vi.mock('../try/TryItTab', () => ({ default: () => null }))
vi.mock('../evaluation/EvaluationTab', () => ({ default: () => null }))
vi.mock('../use/UseItTab', () => ({ default: () => null }))

import EvaluationTab from '../evaluation/EvaluationTab'
import TryItTab from '../try/TryItTab'
import UseItTab from '../use/UseItTab'
import TabPlaceholder from './TabPlaceholder'
import { AGENT_TABS, DEFAULT_AGENT_TAB, findAgentTab } from './tabs'

describe('agent detail tab registry', () => {
  it('lists every tab of the design in order, with unique ids', () => {
    expect(AGENT_TABS.map((t) => t.id)).toEqual([
      'overview',
      'try',
      'instructions',
      'output',
      'skills',
      'tables',
      'checks',
      'tools',
      'evaluation',
      'versions',
      'use',
    ])
    expect(new Set(AGENT_TABS.map((t) => t.id)).size).toBe(AGENT_TABS.length)
  })

  it('points every tab at its own component, none at the placeholder', () => {
    expect(findAgentTab('use')?.Component).toBe(UseItTab)
    expect(findAgentTab('try')?.Component).toBe(TryItTab)
    expect(findAgentTab('evaluation')?.Component).toBe(EvaluationTab)
    for (const { id } of AGENT_TABS)
      expect(findAgentTab(id)?.Component).not.toBe(TabPlaceholder)
  })

  it('needs edit only where the draft text is shown', () => {
    const edit = AGENT_TABS.filter((t) => t.needs === 'edit').map((t) => t.id)
    expect(edit).toEqual([
      'instructions',
      'output',
      'skills',
      'tables',
      'checks',
      'tools',
      'versions',
    ])
  })

  it('finds tabs by id and starts on the overview', () => {
    expect(DEFAULT_AGENT_TAB).toBe('overview')
    expect(findAgentTab('nope')).toBeUndefined()
    expect(findAgentTab('tools')?.icon).toBeTruthy()
    for (const tab of AGENT_TABS)
      expect(tab.label.id || tab.label.message).toBeTruthy()
  })
})

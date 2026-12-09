import type { MessageDescriptor } from '@lingui/core'
import type { ComponentType } from 'react'
import { msg } from '@lingui/core/macro'
import EvaluationTab from '../evaluation/EvaluationTab'
import TryItTab from '../try/TryItTab'
import UseItTab from '../use/UseItTab'
import ChecksTab from './editor-tabs/ChecksTab'
import InstructionsTab from './editor-tabs/InstructionsTab'
import OutputTab from './editor-tabs/OutputTab'
import SkillsTab from './editor-tabs/SkillsTab'
import TablesTab from './editor-tabs/TablesTab'
import ToolsTab from './editor-tabs/ToolsTab'
import VersionsTab from './editor-tabs/VersionsTab'
import OverviewTab from './overview/OverviewTab'

export interface AgentTabDef {
  Component: ComponentType<AgentTabProps>
  icon: string
  /** URL segment: /agents/$slug/$tab */
  id: string
  label: MessageDescriptor
  /** Action needed to see the tab's content (the draft text needs `edit`). */
  needs: 'edit' | 'view'
}

export interface AgentTabProps {
  slug: string
}

/**
 * Every tab of the agent detail page, in display order. One line per tab so
 * the slices that build a tab (Try it: W2a, Evaluation: W2b, Use it: W3)
 * each change only their own line.
 */
// prettier-ignore
export const AGENT_TABS: AgentTabDef[] = [
  { Component: OverviewTab, icon: 'lucide:layout-dashboard', id: 'overview', label: msg`Overview`, needs: 'view' },
  { Component: TryItTab, icon: 'lucide:play', id: 'try', label: msg`Try it`, needs: 'view' },
  { Component: InstructionsTab, icon: 'lucide:file-text', id: 'instructions', label: msg`Instructions`, needs: 'edit' },
  { Component: OutputTab, icon: 'lucide:list', id: 'output', label: msg`Output fields`, needs: 'edit' },
  { Component: SkillsTab, icon: 'lucide:book-open', id: 'skills', label: msg`Skills`, needs: 'edit' },
  { Component: TablesTab, icon: 'lucide:table-2', id: 'tables', label: msg`Tables`, needs: 'edit' },
  { Component: ChecksTab, icon: 'lucide:shield-check', id: 'checks', label: msg`Guardrails`, needs: 'edit' },
  { Component: ToolsTab, icon: 'lucide:wrench', id: 'tools', label: msg`Tools`, needs: 'edit' },
  { Component: EvaluationTab, icon: 'lucide:clipboard-check', id: 'evaluation', label: msg`Evaluation`, needs: 'view' },
  { Component: VersionsTab, icon: 'lucide:history', id: 'versions', label: msg`Versions`, needs: 'edit' },
  { Component: UseItTab, icon: 'lucide:rocket', id: 'use', label: msg`Use it`, needs: 'view' },
]

export const DEFAULT_AGENT_TAB = 'overview'

export const findAgentTab = (id: string): AgentTabDef | undefined =>
  AGENT_TABS.find((tab) => tab.id === id)

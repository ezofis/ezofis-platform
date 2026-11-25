import { createContext, useContext } from 'react'
import type { AgentOverviewItem } from '@/api/v6/agentLifecycle'
import type { AgentDraftSession } from './useAgentDraftSession'

export interface AgentDetailContextValue {
  /** The list row of this agent (name, status, purpose); null while unknown. */
  agent: AgentOverviewItem | null
  /** The shared draft with autosave; its editor is empty for view-only people. */
  session: AgentDraftSession
  slug: string
  can: (action: string) => boolean
  goToTab: (tab: string) => void
}

export const AgentDetailContext = createContext<AgentDetailContextValue | null>(
  null,
)

export const useAgentDetail = () => {
  const value = useContext(AgentDetailContext)
  if (!value) throw new Error('useAgentDetail outside AgentDetailPage')
  return value
}

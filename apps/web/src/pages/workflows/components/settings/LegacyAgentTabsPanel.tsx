import type { Node } from '@xyflow/react'
import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEdges } from '@xyflow/react'
import { useRef, useState } from 'react'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import NodePanelShell from '../panel-shell/NodePanelShell'
import { ROUTING_TABS, SectionTabsContext } from './common/SectionTabsContext'

export interface SectionTab {
  /** The tab's label. */
  label: string
  /** The SettingsSection title it shows, exactly as the panel sets it. */
  title: string
}

interface Props {
  /** The step's own settings panel, unchanged. */
  children: ReactNode
  chrome: PanelChrome
  node: Node
  /** Its sections, in tab order. Request page, data sync and routes follow. */
  sections: SectionTab[]
  subtitle: string
}

/**
 * The tabbed step panel for agent steps whose settings are a list of
 * collapsible sections. Each section becomes a tab, followed by Page, Update
 * data and Routes; the panel's own settings and logic are untouched.
 */
export default function LegacyAgentTabsPanel({
  children,
  chrome,
  node,
  sections,
  subtitle,
}: Props) {
  const { t } = useLingui()
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<string>(
    sections[0]?.title ?? ROUTING_TABS.page,
  )
  const data = (node.data || {}) as Record<string, unknown>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current
  const routeCount = liveEdges.filter((e) => e.source === node.id).length

  const issues: PanelIssue<string>[] =
    routeCount === 0
      ? [{ message: t`connect it to the next step`, tab: ROUTING_TABS.routes }]
      : []

  const tabs: PanelTab<string>[] = [
    ...sections.map((s) => ({ id: s.title, label: s.label })),
    { id: ROUTING_TABS.page, label: t`Page` },
    {
      id: ROUTING_TABS.data,
      label: t`Update data`,
      state: (data.endSync as { enabled?: boolean } | undefined)?.enabled
        ? 'done'
        : 'off',
    },
    { count: routeCount, id: ROUTING_TABS.routes, label: t`Routes` },
  ]

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={subtitle}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      <SectionTabsContext.Provider value={activeTab}>
        {children}
      </SectionTabsContext.Provider>
    </NodePanelShell>
  )
}

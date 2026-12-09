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
  /** With agentTabs: which of the five agent tabs it sits on (default Setup). */
  group?: Exclude<AgentTabId, 'page'>
}

type AgentTabId = 'agent' | 'guardrails' | 'page' | 'setup' | 'tools'

interface Props {
  /** The step's own settings panel, unchanged. */
  children: ReactNode
  chrome: PanelChrome
  node: Node
  /** Its sections, in tab order. Request page, data sync and routes follow. */
  sections: SectionTab[]
  subtitle: string
  /**
   * Use the AI agent's five tabs (Setup, Agent, Tools, Guardrails, User
   * view) and place each section on its group's tab. Update data sits on
   * Setup, routes on Guardrails and the request page on User view.
   */
  agentTabs?: boolean
  /** Label of the data sync tab (default "Update data"). */
  dataLabel?: string
  /** Step-specific things to fix, by section title (or a ROUTING_TABS id). */
  extraIssues?: PanelIssue<string>[]
  /** Shown above the open tab, e.g. a preview note. */
  note?: ReactNode
  /** Whether a missing route counts as a thing to fix (default yes). */
  routeRequired?: boolean
  /** Label of the routes tab (default "Routes"). */
  routesLabel?: string
  /** Show the request page tab; only agent steps have one (default yes). */
  withPage?: boolean
}

/**
 * The tabbed step panel for steps whose settings are a list of collapsible
 * sections (the older agents, Condition, Workflow connector). Each section
 * becomes a tab, followed by Page, Update data and Routes; the panel's own
 * settings and logic are untouched.
 */
export default function SectionTabsPanel({
  agentTabs = false,
  children,
  chrome,
  dataLabel,
  extraIssues = [],
  node,
  note,
  routeRequired = true,
  routesLabel,
  sections,
  subtitle,
  withPage = true,
}: Props) {
  const { t } = useLingui()
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<string>(
    agentTabs
      ? 'setup'
      : (sections[0]?.title ??
          (withPage ? ROUTING_TABS.page : ROUTING_TABS.data)),
  )
  const data = (node.data || {}) as Record<string, unknown>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current
  const routeCount = liveEdges.filter((e) => e.source === node.id).length

  const issues: PanelIssue<string>[] = [
    ...extraIssues,
    ...(routeRequired && routeCount === 0
      ? [{ message: t`connect it to the next step`, tab: ROUTING_TABS.routes }]
      : []),
  ]

  const syncOn = Boolean(
    (data.endSync as { enabled?: boolean } | undefined)?.enabled,
  )
  // Agent layout: each tab shows its sections plus one routing part.
  const routingOf: Record<AgentTabId, string[]> = {
    agent: [],
    guardrails: [ROUTING_TABS.routes],
    page: [ROUTING_TABS.page],
    tools: [],
    setup: [ROUTING_TABS.data],
  }
  const groupOf = (s: SectionTab) => s.group ?? 'setup'
  const agentIssues = issues.map((issue) => ({
    ...issue,
    tab:
      issue.tab === ROUTING_TABS.routes
        ? 'guardrails'
        : issue.tab === ROUTING_TABS.data
          ? 'setup'
          : issue.tab === ROUTING_TABS.page
            ? 'page'
            : (sections.find((s) => s.title === issue.tab)?.group ?? 'setup'),
  }))
  const agentTabList: PanelTab<string>[] = [
    { id: 'setup', label: t`Setup`, state: syncOn ? 'done' : undefined },
    { id: 'agent', label: t`Agent` },
    { id: 'tools', label: t`Tools` },
    // No route count here: as in the design, Guardrails only gets a badge when something needs fixing.
    { id: 'guardrails', label: t`Guardrails` },
    { id: 'page', label: t`User view` },
  ]
  const openSections = agentTabs
    ? [
        ...sections.filter((s) => groupOf(s) === activeTab).map((s) => s.title),
        ...routingOf[activeTab as AgentTabId],
      ]
    : activeTab
  const emptyAgentTab =
    agentTabs && activeTab !== 'page' && (openSections as string[]).length === 0

  const tabs: PanelTab<string>[] = agentTabs
    ? agentTabList
    : [
        ...sections.map((s) => ({ id: s.title, label: s.label })),
        ...(withPage ? [{ id: ROUTING_TABS.page, label: t`Page` }] : []),
        {
          id: ROUTING_TABS.data,
          label: dataLabel ?? t`Update data`,
          state: (data.endSync as { enabled?: boolean } | undefined)?.enabled
            ? 'done'
            : 'off',
        },
        {
          count: routeCount,
          id: ROUTING_TABS.routes,
          label: routesLabel ?? t`Routes`,
        },
      ]

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={agentTabs ? agentIssues : issues}
      subtitle={subtitle}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      {note}
      <SectionTabsContext.Provider value={openSections}>
        {children}
      </SectionTabsContext.Provider>
      {emptyAgentTab ? (
        <p className='rounded-xl border border-dashed border-wf-input bg-surface p-4 text-13 text-wf-muted'>
          {activeTab === 'agent'
            ? t`This agent has no instructions or skills to set here. It works from the settings on Setup.`
            : t`This agent has no extra tools or knowledge to set here.`}
        </p>
      ) : null}
    </NodePanelShell>
  )
}

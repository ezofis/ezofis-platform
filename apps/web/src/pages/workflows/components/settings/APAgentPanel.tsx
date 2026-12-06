import type { Node } from '@xyflow/react'
import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEdges } from '@xyflow/react'
import { useRef, useState } from 'react'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import ConnectionsRouting from './common/ConnectionsRouting'

type APTab = 'checks' | 'data' | 'page' | 'results' | 'routes' | 'setup'

interface Props {
  /** Processing mode, invoice type, PO matching and master forms. */
  basicBody: ReactNode
  chrome: PanelChrome
  node: Node
  /** Scoring weights and the approved / partial thresholds. */
  scoringBody: ReactNode
  scoringIssues: {
    isThresholdInvalid: boolean
    totalWeight: number
    weightCount: number
  }
  /** Vendor check, GL / matter sync, duplicate and back-order checks. */
  validationBody: ReactNode
}

/**
 * The AP Agent step in the tabbed panel. The settings are the same ones the
 * section layout shows (APAgentSettingsPanel builds them); only where they
 * sit changes.
 */
export default function APAgentPanel({
  basicBody,
  chrome,
  node,
  scoringBody,
  scoringIssues,
  validationBody,
}: Props) {
  const { t } = useLingui()
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<APTab>('setup')
  const data = (node.data || {}) as Record<string, unknown>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current
  const routeCount = liveEdges.filter((e) => e.source === node.id).length
  const { isThresholdInvalid, totalWeight, weightCount } = scoringIssues

  const issues: PanelIssue<APTab>[] = []
  if (weightCount > 0 && totalWeight !== 100)
    issues.push({
      message: t`make the scoring weights add up to 100% (now ${totalWeight}%)`,
      tab: 'results',
    })
  if (isThresholdInvalid)
    issues.push({
      message: t`set Partial match below Approved`,
      tab: 'results',
    })
  if (routeCount === 0)
    issues.push({
      message: t`connect it to the next step`,
      tab: 'routes',
    })

  const tabs: PanelTab<APTab>[] = [
    { id: 'setup', label: t`Setup` },
    { id: 'checks', label: t`Checks` },
    { id: 'results', label: t`Results` },
    { id: 'page', label: t`Page` },
    {
      id: 'data',
      label: t`Update data`,
      state: (data.endSync as { enabled?: boolean } | undefined)?.enabled
        ? 'done'
        : 'off',
    },
    { count: routeCount, id: 'routes', label: t`Routes` },
  ]

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={t`AP agent · reads and matches invoices`}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      {activeTab === 'setup' && (
        <div className='flex flex-col gap-3'>{basicBody}</div>
      )}

      {activeTab === 'checks' && (
        <div className='flex flex-col gap-3'>{validationBody}</div>
      )}

      {activeTab === 'results' && (
        <div className='flex flex-col gap-3'>{scoringBody}</div>
      )}

      {activeTab === 'page' && (
        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: false, requestPage: true, routing: false }}
        />
      )}

      {activeTab === 'data' && (
        <ConnectionsRouting
          node={node}
          parts={{ dataIntegration: true, requestPage: false, routing: false }}
        />
      )}

      {activeTab === 'routes' && (
        <PanelCard
          description={t`Where the request goes for each result.`}
          icon='lucide:git-branch'
          title={t`Routes`}
        >
          <ConnectionsRouting
            node={node}
            bare
            parts={{
              dataIntegration: false,
              requestPage: false,
              routing: true,
            }}
          />
        </PanelCard>
      )}
    </NodePanelShell>
  )
}

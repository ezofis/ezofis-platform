import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useEdges, useNodes } from '@xyflow/react'
import { useRef, useState } from 'react'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import {
  getReprocessStageOptions,
  type ReprocessSettings,
} from '../../utils/reprocess'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import PlainWords from '../panel-shell/PlainWords'
import ConnectionsRouting from './common/ConnectionsRouting'
import ReprocessSection from './common/ReprocessSection'

type EndTab = 'data' | 'restart' | 'routes'

// The Data Integration section (shared by all blocks) renders inside
// ConnectionsRouting, above the routing settings.
export default function EndNodeSettings({
  chrome,
  node: initialNode,
}: {
  chrome?: PanelChrome
  node: Node
}) {
  const liveNodes = useNodes()
  const currentNode =
    liveNodes.find((n) => n.id === initialNode.id) || initialNode

  if (chrome) return <EndPanel chrome={chrome} node={currentNode} />

  return (
    <div className='h-full space-y-3 overflow-y-auto px-4 pt-3 pb-4'>
      <ReprocessSection node={currentNode} />
      <ConnectionsRouting node={currentNode} />
    </div>
  )
}

/** The End step in the tabbed panel: Restart, Update data and Routes. */
function EndPanel({ chrome, node }: { chrome: PanelChrome; node: Node }) {
  const { t } = useLingui()
  const liveNodes = useNodes()
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<EndTab>('restart')
  const data = (node.data || {}) as Record<string, any>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current

  const reprocess: ReprocessSettings = data.reprocess || {
    enabled: false,
    targetBlockId: null,
  }
  const stageOptions = getReprocessStageOptions(liveNodes as any)
  const stageGone =
    Boolean(reprocess.targetBlockId) &&
    !stageOptions.some((o) => o.id === reprocess.targetBlockId)
  const noAudience =
    reprocess.audience === 'stages' &&
    !stageOptions.some((o) =>
      (reprocess.audienceStageIds || []).includes(String(o.id)),
    )
  const restartName =
    stageOptions.find((o) => o.id === reprocess.targetBlockId)?.name ?? ''

  const issues: PanelIssue<EndTab>[] = []
  if (reprocess.enabled && noAudience)
    issues.push({
      message: t`pick who sees the Re-initiate button`,
      tab: 'restart',
    })
  if (reprocess.enabled && stageGone)
    issues.push({
      message: t`the restart step is no longer in the workflow`,
      tab: 'restart',
    })

  const routeCount = liveEdges.filter((e) => e.source === node.id).length
  const hasDataSync = Boolean(data.endSync?.enabled)

  const tabs: PanelTab<EndTab>[] = [
    {
      id: 'restart',
      label: t`Restart`,
      state: reprocess.enabled ? 'done' : 'off',
    },
    // Data sync is its own step now; the tab stays only for End steps that already sync.
    ...(hasDataSync
      ? [{ id: 'data' as const, label: t`Update data`, state: 'done' as const }]
      : []),
    { count: routeCount, id: 'routes', label: t`Routes` },
  ]

  const restartSummary = !reprocess.enabled
    ? t`Requests that end here stay closed.`
    : restartName
      ? t`People can restart a finished request. It goes back to ${restartName}.`
      : t`People can restart a finished request. It goes back to the start.`

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={t`End step`}
      tabs={tabs}
      onTabChange={setActiveTab}
    >
      {activeTab === 'restart' && (
        <section className='animate-in fade-in slide-in-from-bottom-1 flex shrink-0 flex-col gap-3 rounded-xl border border-wf-line bg-surface p-4 text-wf-ink duration-200'>
          <ReprocessSection
            node={node}
            bare
            heading={{
              description: t`Adds a Re-initiate button to requests that end here.`,
              title: t`Let people restart a finished request?`,
            }}
          />
          {reprocess.enabled && <PlainWords>{restartSummary}</PlainWords>}
        </section>
      )}

      {activeTab === 'data' && (
        <ConnectionsRouting node={node} parts={{ routing: false }} />
      )}

      {activeTab === 'routes' && (
        <PanelCard
          description={t`Requests stop here. Add a button only if someone should send it on to another step.`}
          icon='lucide:git-branch'
          title={t`Buttons on the finished request`}
        >
          <ConnectionsRouting
            node={node}
            parts={{ dataIntegration: false }}
            bare
          />
        </PanelCard>
      )}
    </NodePanelShell>
  )
}

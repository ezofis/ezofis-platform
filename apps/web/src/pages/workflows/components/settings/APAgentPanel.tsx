import type { Node } from '@xyflow/react'
import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEdges, useStore } from '@xyflow/react'
import { useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import { useSamplePreviewOn } from '../../stores/useSamplePreviewStore'
import { ToolPermissionsPreview } from '../agent/AgentExtrasPreviews'
import {
  APAgentPreviews,
  APBuiltInToolsPreview,
  APOutputMappingPreview,
  APSetupPreviews,
} from '../agent/APAgentPreviews'
import {
  FailedChecksPreview,
  McpServersPreview,
  SamplePreviewSwitch,
} from '../agent/SamplePreviews'
import {
  CardFieldsPreview,
  ReasonsPreview,
  RequestPagePicture,
} from '../agent/UserViewPreviews'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import ConnectionsRouting from './common/ConnectionsRouting'
import AgentRunPanel from './common/run-panel/AgentRunPanel'

type APTab = 'agent' | 'guardrails' | 'page' | 'setup' | 'test' | 'tools'

/** The agent builder's built-in AP Invoice agent, which the Test button tries. */
const AP_INVOICE_AGENT = 'ap-invoice'

interface Props {
  chrome: PanelChrome
  /** Which invoice type is picked, for the Agent and Tools tabs. */
  invoiceType: 'non-po' | 'other' | 'po'
  /** PO matching (shown for PO invoices). */
  matchingBody: ReactNode
  /** Processing mode and invoice type. */
  modeBody: ReactNode
  node: Node
  /** Master forms the agent looks things up in (shown for non-PO invoices). */
  resourcesBody: ReactNode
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
 * The AP Agent step in the tabbed panel, with the same tabs as an AI agent
 * step: Setup, Agent, Tools, Guardrails, User view. The settings are the same ones the
 * section layout shows (APAgentSettingsPanel builds them); only where they
 * sit changes.
 */
export default function APAgentPanel({
  chrome,
  invoiceType,
  matchingBody,
  modeBody,
  node,
  resourcesBody,
  scoringBody,
  scoringIssues,
  validationBody,
}: Props) {
  const { t } = useLingui()
  const previewOn = useSamplePreviewOn()
  const isPO = invoiceType === 'po'
  const isNonPO = invoiceType === 'non-po'
  const liveEdges = useEdges()
  const [activeTab, setActiveTab] = useState<APTab>('setup')
  const data = (node.data || {}) as Record<string, unknown>
  const openedDataRef = useRef(JSON.stringify(data))
  const edited = JSON.stringify(data) !== openedDataRef.current
  const routeCount = liveEdges.filter((e) => e.source === node.id).length
  const { isThresholdInvalid, totalWeight, weightCount } = scoringIssues
  const isTest = activeTab === 'test'

  const issues: PanelIssue<APTab>[] = []
  if (weightCount > 0 && totalWeight !== 100)
    issues.push({
      message: t`make the scoring weights add up to 100% (now ${totalWeight}%)`,
      tab: 'guardrails',
    })
  if (isThresholdInvalid)
    issues.push({
      message: t`set Partial match below Approved`,
      tab: 'guardrails',
    })
  if (routeCount === 0)
    issues.push({
      message: t`connect it to the next step`,
      tab: 'guardrails',
    })

  const syncOn = Boolean(
    (data.endSync as { enabled?: boolean } | undefined)?.enabled,
  )
  const tabs: PanelTab<APTab>[] = [
    { id: 'setup', label: t`Setup`, state: syncOn ? 'done' : undefined },
    { id: 'agent', label: t`Agent` },
    { id: 'tools', label: t`Tools` },
    // No route count here: as in the design, Guardrails only gets a badge when something needs fixing.
    { id: 'guardrails', label: t`Guardrails` },
    { id: 'page', label: t`User view` },
  ]
  const previousStep = useStore((state) => {
    const edge = state.edges.find((e) => e.target === node.id)
    const source = edge ? state.nodeLookup.get(edge.source) : undefined
    return source ? String(source.data?.label || '') : ''
  })
  const subtitle = previousStep
    ? t`AP agent · after ${previousStep}`
    : t`AP agent · reads and matches invoices`
  const nothingHere = (text: string) => (
    <p className='rounded-xl border border-dashed border-gray-4 bg-surface p-4 text-13 text-gray-10'>
      {text}
    </p>
  )

  return (
    <NodePanelShell
      activeTab={activeTab}
      chrome={chrome}
      edited={edited}
      issues={issues}
      subtitle={subtitle}
      tabs={tabs}
      footerActions={
        <Button
          color='gray'
          icon='lucide:flask-conical'
          variant='outline'
          onClick={() => setActiveTab(isTest ? 'setup' : 'test')}
        >
          {isTest ? t`Back to settings` : t`Test`}
        </Button>
      }
      onTabChange={setActiveTab}
    >
      {isTest && (
        <PanelCard
          description={t`Runs the AP Invoice agent from the agent builder on a sample invoice. Nothing is saved or sent.`}
          icon='lucide:flask-conical'
          title={t`Try it on a document`}
        >
          <AgentRunPanel agentSlug={AP_INVOICE_AGENT} node={node} />
        </PanelCard>
      )}

      {activeTab === 'setup' && (
        <>
          {previewOn && <APSetupPreviews />}
          <div className='flex flex-col gap-3'>{modeBody}</div>
          {previewOn && <APOutputMappingPreview />}
          <ConnectionsRouting
            node={node}
            parts={{
              dataIntegration: true,
              requestPage: false,
              routing: false,
            }}
          />
          <SamplePreviewSwitch />
        </>
      )}

      {activeTab === 'agent' && (
        <>
          {previewOn && <APAgentPreviews />}
          {isPO ? (
            <div className='flex flex-col gap-3'>{matchingBody}</div>
          ) : (
            nothingHere(
              t`How the agent matches invoices to purchase orders. Shown when Processing Mode on Setup is PO Invoices.`,
            )
          )}
          <SamplePreviewSwitch />
        </>
      )}

      {activeTab === 'tools' && (
        <>
          {isNonPO ? (
            <div className='flex flex-col gap-3'>{resourcesBody}</div>
          ) : (
            nothingHere(
              t`The master forms the agent looks things up in. Shown when Processing Mode on Setup is Non-PO.`,
            )
          )}
          {previewOn && <APBuiltInToolsPreview />}
          {previewOn && <McpServersPreview />}
          {previewOn && <ToolPermissionsPreview />}
          <SamplePreviewSwitch />
        </>
      )}

      {activeTab === 'guardrails' && (
        <>
          <div className='flex flex-col gap-3'>{validationBody}</div>
          {previewOn && <FailedChecksPreview />}
          <div className='flex flex-col gap-3'>{scoringBody}</div>
        </>
      )}

      {activeTab === 'page' && (
        <>
          <RequestPagePicture node={node} tabTitle={chrome.title} />
          {previewOn && <ReasonsPreview />}
          <ConnectionsRouting
            node={node}
            parts={{
              dataIntegration: false,
              requestPage: true,
              routing: false,
            }}
          />
          {previewOn && <CardFieldsPreview />}
          <SamplePreviewSwitch />
        </>
      )}

      {activeTab === 'guardrails' && (
        <PanelCard
          description={t`Where the request goes for each result.`}
          icon='lucide:git-branch'
          title={t`Outcome routing`}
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
      {activeTab === 'guardrails' && <SamplePreviewSwitch />}
    </NodePanelShell>
  )
}

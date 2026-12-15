import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import type { AgentFormView } from './formView'
import type { RerunDoc } from './rerunDocuments'
import AgentNodeTab from './AgentNodeTab'
import { chipForRun } from './agentResultModel'

/** An Agent node whose result is shown inside another node's tab (display.showWithNext). */
export type MergedAgent = {
  block: Block
  run?: InstanceAgentRun
  title: string
}

type Block = {
  id: string
  settings?: { agentNode?: unknown; label?: string }
  type?: string
}

/** One merged node's result as a collapsible section of the host tab. Native details/summary: keyboard and screen reader friendly, no script. */
const MergedSection = ({
  attachments,
  defaultOpen,
  formView,
  instanceId,
  isLoading,
  merged,
  nodeIsCurrent,
  rawWorkflowData,
  requestData,
  shownWithCurrent,
  viewOnly,
  workflowId,
  onOpenAttachments,
  onOpenForm,
}: {
  attachments?: RerunDoc[]
  defaultOpen: boolean
  formView?: AgentFormView
  instanceId: number | string
  isLoading?: boolean
  merged: MergedAgent
  nodeIsCurrent: boolean
  rawWorkflowData?: unknown
  requestData?: unknown
  shownWithCurrent: boolean
  viewOnly?: boolean
  workflowId: number | string
  onOpenAttachments?: () => void
  onOpenForm?: () => void
}) => {
  const { t } = useLingui()
  const [open, setOpen] = useState(defaultOpen)
  const env = merged.run?.run
  const chip = env ? chipForRun(env) : null
  return (
    <details
      className='mt-3 rounded-xl border border-gray-3 bg-surface'
      data-testid={`merged-agent-${merged.block.id}`}
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
    >
      <summary className='flex cursor-pointer items-center justify-between gap-2 p-3 text-13 font-semibold text-gray-13 select-none'>
        <span className='flex items-center gap-2'>
          <Icon
            className='size-4 text-gray-10'
            icon={open ? 'lucide:chevron-down' : 'lucide:chevron-right'}
            aria-hidden
          />
          {merged.title}
        </span>
        {chip ? (
          <span className='rounded-md border border-gray-3 bg-gray-2 px-2 py-0.5 text-11 font-semibold text-gray-11'>
            {chip.label}
          </span>
        ) : (
          <span className='text-11 text-gray-10'>{t`Pending`}</span>
        )}
      </summary>
      <div className='border-t border-gray-3 p-2'>
        <AgentNodeTab
          activityId={merged.block.id}
          agentBlock={merged.block as never}
          attachments={attachments}
          formView={formView}
          instanceId={instanceId}
          isLoading={isLoading}
          nodeIsCurrent={nodeIsCurrent}
          nodeName={merged.title}
          rawWorkflowData={rawWorkflowData}
          requestData={requestData}
          run={merged.run}
          shownWithCurrent={shownWithCurrent}
          viewOnly={viewOnly}
          workflowId={workflowId}
          embedded
          onOpenAttachments={onOpenAttachments}
          onOpenForm={onOpenForm}
        />
      </div>
    </details>
  )
}

/**
 * Detail pane for a generic Agent node (type AGENT). GenericRequestOverview
 * renders this instead of the legacy AgentDetailPlaceholder for those nodes.
 * `merged` are earlier nodes set to "show together with the next Agent step": their results are sections below this node's own result
 * (collapsed once this node has a result, open while it has none yet).
 */
const GenericAgentDetail = ({
  agentBlock,
  attachments,
  formView,
  isLoading,
  merged,
  rawWorkflowData,
  requestData,
  run,
  title,
  viewOnly,
  onOpenAttachments,
  onOpenForm,
}: {
  agentBlock: Block
  /** The ticket's current attachments (the re-run dialog shows them). */
  attachments?: RerunDoc[]
  /** Form values and setters of the ticket (the quote screen of a node with display.renderer "quote-form" needs them). */
  formView?: AgentFormView
  isLoading?: boolean
  merged?: MergedAgent[]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rawWorkflowData?: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  requestData: any
  run?: InstanceAgentRun
  title: string
  viewOnly?: boolean
  onOpenAttachments?: () => void
  onOpenForm?: () => void
}) => {
  const instanceId = requestData?.workflowInstanceId || requestData?.processId
  const workflowId = requestData?.workflowId || rawWorkflowData?.id
  const currentActivity = String(requestData?.activityId || '')
  return (
    <>
      <AgentNodeTab
        activityId={agentBlock.id}
        agentBlock={agentBlock as never}
        attachments={attachments}
        formView={formView}
        instanceId={instanceId}
        isLoading={isLoading}
        nodeIsCurrent={currentActivity === agentBlock.id}
        nodeName={title || run?.nodeName || agentBlock.settings?.label || ''}
        rawWorkflowData={rawWorkflowData}
        requestData={requestData}
        run={run}
        viewOnly={viewOnly}
        workflowId={workflowId}
        onOpenAttachments={onOpenAttachments}
        onOpenForm={onOpenForm}
      />
      {(merged || []).map((m) => (
        <MergedSection
          attachments={attachments}
          defaultOpen={!run}
          formView={formView}
          instanceId={instanceId}
          isLoading={isLoading}
          key={m.block.id}
          merged={m}
          nodeIsCurrent={currentActivity === m.block.id}
          rawWorkflowData={rawWorkflowData}
          requestData={requestData}
          shownWithCurrent={currentActivity === agentBlock.id}
          viewOnly={viewOnly}
          workflowId={workflowId}
          onOpenAttachments={onOpenAttachments}
          onOpenForm={onOpenForm}
        />
      ))}
    </>
  )
}

export default GenericAgentDetail

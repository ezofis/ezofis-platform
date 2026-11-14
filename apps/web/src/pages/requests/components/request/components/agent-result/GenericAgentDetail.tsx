import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import AgentNodeTab from './AgentNodeTab'

type Block = { id: string; settings?: { agentNode?: unknown; label?: string } }

/**
 * Detail pane for a generic Agent node (type AGENT). GenericRequestOverview
 * renders this instead of the legacy AgentDetailPlaceholder for those nodes.
 */
const GenericAgentDetail = ({
  agentBlock,
  isLoading,
  rawWorkflowData,
  requestData,
  run,
  title,
  viewOnly,
  onOpenForm,
}: {
  agentBlock: Block
  isLoading?: boolean
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rawWorkflowData?: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  requestData: any
  run?: InstanceAgentRun
  title: string
  viewOnly?: boolean
  onOpenForm?: () => void
}) => (
  <AgentNodeTab
    activityId={agentBlock.id}
    instanceId={requestData?.workflowInstanceId || requestData?.processId}
    isLoading={isLoading}
    nodeIsCurrent={String(requestData?.activityId || '') === agentBlock.id}
    nodeName={title || run?.nodeName || agentBlock.settings?.label || ''}
    run={run}
    viewOnly={viewOnly}
    workflowId={requestData?.workflowId || rawWorkflowData?.id}
    onOpenForm={onOpenForm}
  />
)

export default GenericAgentDetail

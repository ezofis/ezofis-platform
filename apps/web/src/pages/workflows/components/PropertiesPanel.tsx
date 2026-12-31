import type { Edge, Node } from '@xyflow/react'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'

// Lazy load APAgentNodeSettings at module scope (must be before PropertiesPanel)
const APAgentNodeSettings = lazy<
  React.ComponentType<{ chrome?: PanelChrome; node: Node }>
>(() => import('./settings/APAgentNodeSettings'))
const FTPAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/FTPAgentNodeSettings'),
)
const ClassificationNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/ClassificationNodeSettings'),
)
const PromptAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/PromptAgentNodeSettings'),
)
const KYCAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/KYCAgentNodeSettings'),
)
const ProcurementAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/ProcurementAgentNodeSettings'),
)
const DocumentGenerateAgentNodeSettings = lazy<
  React.ComponentType<{ node: Node }>
>(() => import('./settings/DocumentGenerateAgentNodeSettings'))
const QualifyAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/QualifyAgentNodeSettings'),
)
const AgentNodeNodeSettings = lazy<
  React.ComponentType<{ chrome?: PanelChrome; node: Node }>
>(() => import('./settings/AgentNodeNodeSettings'))
const QuoteAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/QuoteAgentNodeSettings'),
)
const ClassificationAgentNodeSettings = lazy<
  React.ComponentType<{ node: Node }>
>(() => import('./settings/ClassificationAgentNodeSettings'))
const OCRAgentNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/OCRAgentNodeSettings'),
)
const ManualUserNodeSettings = lazy<
  React.ComponentType<{ chrome?: PanelChrome; node: Node }>
>(() => import('./settings/ManualUserNodeSettings'))
const EndNodeSettings = lazy<
  React.ComponentType<{ chrome?: PanelChrome; node: Node }>
>(() => import('./settings/EndNodeSettings'))
const EmailNodeSettings = lazy<
  React.ComponentType<{ chrome?: PanelChrome; node: Node }>
>(() => import('./settings/EmailNodeSettings'))
const GoogleDriveNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/GoogleDriveNodeSettings'),
)
const OneDriveNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/OneDriveNodeSettings'),
)
const ConditionNodeSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/ConditionSettingsPanel'),
)
const WorkflowConnectorSettings = lazy<React.ComponentType<{ node: Node }>>(
  () => import('./settings/WorkflowConnectorSettingsPanel'),
)
import { t } from '@lingui/core/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import { isSubWorkflowIdSet } from '@/features/sub-workflow/utils/blockSettings'
import { parseOAuthConnectionSuccess } from '@/pages/workflows/utils/oauthAuthorize'
import cn from '@/utils/cn'
import type { PanelChrome } from './panel-shell/types'
import type { SectionTab } from './settings/SectionTabsPanel'
import useWorkflowStore from '../stores/useWorkflowStore'
import {
  type ClassificationIssue,
  classificationIssues,
  readClassification,
} from '../utils/classificationNode'
import { getNodeToolType, NODE_TOOL_TYPE } from '../utils/nodeToolTypes'
import {
  type PromptAgentIssue,
  promptAgentIssues,
  readPromptAgent,
} from '../utils/promptAgentNode'
import {
  firstSlaError,
  isSlaEscalationTarget,
  type SlaSettings,
  validateSlaSettings,
} from '../utils/slaSettings'
import { hasFileConnection } from '../utils/stepIssues'
import PanelResizeHandle from './PanelResizeHandle'
import ConnectionsRouting from './settings/common/ConnectionsRouting'
import { ROUTING_TABS } from './settings/common/SectionTabsContext'
import SectionTabsPanel from './settings/SectionTabsPanel'

interface PropertiesPanelProps {
  node: Node | null
  edge?: Edge | null
  onClose: () => void
}

/**
 * The agent steps drawn by SectionTabsPanel: their settings component and
 * which of its sections (by SettingsSection title) becomes which tab.
 */
function getLegacyAgentTabs(toolType: null | string | undefined): null | {
  component: React.ComponentType<{ node: Node }>
  sections: SectionTab[]
  subtitle: string
} {
  const instructionTabs: SectionTab[] = [
    { group: 'agent', label: t`Instructions`, title: 'Instruction' },
    { group: 'agent', label: t`Skills`, title: 'Skill' },
    { group: 'tools', label: t`Knowledge`, title: 'Knowledge' },
  ]
  switch (toolType) {
    case NODE_TOOL_TYPE.CLASSIFICATION_AGENT:
      return {
        component: ClassificationAgentNodeSettings,
        sections: [],
        subtitle: t`Classification agent · sorts and routes requests`,
      }
    case NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT:
      return {
        component: DocumentGenerateAgentNodeSettings,
        sections: [
          {
            group: 'setup',
            label: t`Template`,
            title: 'Document Template & Format',
          },
        ],
        subtitle: t`Document generator · creates a document from the request`,
      }
    case NODE_TOOL_TYPE.KYC_AGENT:
      return {
        component: KYCAgentNodeSettings,
        sections: [
          { group: 'setup', label: t`Setup`, title: 'Verification Setup' },
          { group: 'setup', label: t`Documents`, title: 'Required Documents' },
          {
            group: 'guardrails',
            label: t`Risk`,
            title: 'Risk & Compliance Thresholds',
          },
        ],
        subtitle: t`KYC agent · verifies identity documents`,
      }
    case NODE_TOOL_TYPE.OCR_AGENT:
      return {
        component: OCRAgentNodeSettings,
        sections: [
          { label: t`Setup`, title: 'Basic Setup' },
          { group: 'setup', label: t`Fields`, title: 'Field Extraction' },
        ],
        subtitle: t`OCR agent · reads text from documents`,
      }
    case NODE_TOOL_TYPE.PROCUREMENT_AGENT:
      return {
        component: ProcurementAgentNodeSettings,
        sections: [
          { group: 'setup', label: t`Setup`, title: 'Procurement Action' },
          {
            group: 'agent',
            label: t`Matching`,
            title: 'Vendor & Invoice Matching Rules',
          },
          {
            group: 'guardrails',
            label: t`Budget`,
            title: 'Budget & Threshold Controls',
          },
        ],
        subtitle: t`Procurement agent · checks purchases against rules`,
      }
    case NODE_TOOL_TYPE.QUALIFY_AGENT:
      return {
        component: QualifyAgentNodeSettings,
        sections: instructionTabs,
        subtitle: t`Qualify agent · scores and qualifies leads`,
      }
    case NODE_TOOL_TYPE.QUOTE_AGENT:
      return {
        component: QuoteAgentNodeSettings,
        sections: [
          { label: t`Setup`, title: 'Basic Setup' },
          { group: 'tools', label: t`Quote table`, title: 'Quote Table' },
          ...instructionTabs,
        ],
        subtitle: t`Quote agent · prepares quotes`,
      }
    default:
      return null
  }
}

function PropertiesPanel({
  edge,
  node: selectedNode,
  onClose,
}: PropertiesPanelProps) {
  const { setEdges, setNodes } = useReactFlow()
  const selectNode = useWorkflowStore((state) => state.selectNode)
  const nodes = useNodes()
  const edges = useEdges()
  // Use the live node from React Flow state to ensure updates (like label changes) are reflected immediately
  const node = selectedNode
    ? nodes.find((n) => n.id === selectedNode.id) || selectedNode
    : null

  const sortedNodes = [...nodes].sort((a, b) => {
    if (Math.abs(a.position.y - b.position.y) < 10)
      return a.position.x - b.position.x
    return a.position.y - b.position.y
  })
  const currentIndex = node
    ? sortedNodes.findIndex((n) => n.id === node.id)
    : -1
  const hasPrev = currentIndex > 0
  const hasNext = currentIndex < sortedNodes.length - 1

  const handlePrev = () => {
    if (hasPrev) selectNode(sortedNodes[currentIndex - 1])
  }

  const handleNext = () => {
    if (hasNext) selectNode(sortedNodes[currentIndex + 1])
  }

  const [isEditingLabel, setIsEditingLabel] = useState(false)
  const [editedLabel, setEditedLabel] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (node) {
      setEditedLabel((node.data.label as string) || '')
    }
  }, [node?.id, node?.data?.label])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (event.data.type === 'CONNECTION_SUCCESS') {
        const { connector, connectorId, email, label } =
          parseOAuthConnectionSuccess(event.data)
        if (!node) return

        setNodes((nodes) =>
          nodes.map((n) =>
            n.id === node.id
              ? {
                  ...n,
                  data: {
                    ...n.data,
                    account: email || connector,
                    connection: connectorId || n.data.connection,
                    connectionLabel:
                      label || connector || n.data.connectionLabel,
                    connectorId: connectorId || n.data.connectorId,
                    externalAccountEmail: email,
                  },
                }
              : n,
          ),
        )
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [node, setNodes])

  useEffect(() => {
    if (isEditingLabel && inputRef.current) {
      inputRef.current.focus()
    }
  }, [isEditingLabel])

  // Block SLA as it was when this block was opened, so Cancel can discard
  // SLA edits made in the panel.
  const slaSnapshotRef = useRef<{ nodeId: string; value: unknown } | null>(null)
  useEffect(() => {
    if (!node) return
    slaSnapshotRef.current = {
      nodeId: node.id,
      value: node.data.SlaSettings
        ? structuredClone(node.data.SlaSettings)
        : undefined,
    }
    // Only re-snapshot when a different block is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id])

  const restoreBlockSla = () => {
    const snapshot = slaSnapshotRef.current
    if (!node || snapshot?.nodeId !== node.id) return
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === node.id
          ? { ...n, data: { ...n.data, SlaSettings: snapshot.value } }
          : n,
      ),
    )
  }

  // Blocks the panel Save when the block SLA is incomplete.
  const validateBlockSla = () => {
    if (!node?.data.SlaSettings) return true
    const stageIds = nodes
      .filter((n) => n.id !== node.id && isSlaEscalationTarget(n.data))
      .map((n) => n.id)
    const message = firstSlaError(
      validateSlaSettings(
        node.data.SlaSettings as SlaSettings,
        'block',
        stageIds,
      ),
    )
    if (!message) return true
    useWorkflowStore.getState().setShowSlaErrors(true)
    showToast({ message, toastTitle: 'SLA', variant: 'default' })
    return false
  }

  const handleLabelSave = () => {
    if (node && editedLabel.trim() !== '') {
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id
            ? { ...n, data: { ...n.data, label: editedLabel } }
            : n,
        ),
      )
    }
    setIsEditingLabel(false)
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleLabelSave()
    }
  }

  if (!node && !edge) return null

  // --- EDGE VIEW ---
  if (edge) {
    const handleDeleteEdge = () => {
      setEdges((eds) => eds.filter((e) => e.id !== edge.id))
      onClose()
    }

    return (
      <div className='animate-slide-in-right relative flex h-full w-[var(--workflow-panel-width,40vw)] max-w-[85vw] min-w-[560px] shrink-0 flex-col border-l border-gray-3 bg-surface shadow-xl'>
        <PanelResizeHandle />
        {/* Header */}
        <div className='flex items-center justify-between border-b border-gray-2 px-4 py-3'>
          <div className='flex items-center gap-2'>
            <div className='flex h-8 w-8 items-center justify-center rounded-lg border border-gray-2 bg-gray-1'>
              <Icon className='h-5 w-5 text-gray-11' name='lucide:workflow' />
            </div>
            <h2 className='text-15/5 font-semibold text-gray-13'>Connection</h2>
          </div>
          <button
            className='rounded-[4px] p-1 text-gray-8 transition-colors hover:bg-gray-2'
            onClick={onClose}
          >
            <Icon className='h-5 w-5' name='lucide:x' />
          </button>
        </div>

        {/* Content */}
        <div className='flex-1 space-y-5 overflow-y-auto p-4'>
          <div className='rounded-lg border border-gray-2 bg-gray-1 p-4'>
            <div className='mb-2 text-sm text-gray-11'>Connection ID</div>
            <div className='font-mono text-xs break-all text-gray-13'>
              {edge.id}
            </div>
            <div className='mt-4 flex items-center justify-center gap-2'>
              <div className='text-xs font-medium text-gray-10'>
                Source: {edge.source}
              </div>
              <Icon className='h-3 w-3 text-gray-8' name='lucide:arrow-right' />
              <div className='text-xs font-medium text-gray-10'>
                Target: {edge.target}
              </div>
            </div>
          </div>

          <Button
            className='w-full justify-start'
            color='red'
            icon='lucide:trash-2'
            label='Delete Connection'
            variant='outline'
            onClick={handleDeleteEdge}
          />
        </div>
      </div>
    )
  }

  // --- NODE VIEW ---
  if (!node) return null // Should be unreachable given first check, but safe

  const hasIncoming = edges.some((e) => e.target === node.id)
  const isRootTrigger = !hasIncoming && node.data.type === 'trigger'
  const isSuccessNode = node.data.label === 'Workflow Success'
  const canDelete = !isRootTrigger && !isSuccessNode

  const handleDelete = () => {
    setNodes((nodes) => nodes.filter((n) => n.id !== node.id))
    onClose()
  }

  const deselectAndClose = () => {
    setNodes((nodes) =>
      nodes.map((n) => (n.id === node.id ? { ...n, selected: false } : n)),
    )
    onClose()
  }

  const handleCancel = () => {
    restoreBlockSla()
    deselectAndClose()
  }

  const handleSave = () => {
    if (!validateBlockSla()) return
    deselectAndClose()
  }

  // Common header for all nodes
  const NodeHeader = (
    <div className='flex items-center justify-between gap-2 border-b border-gray-2 px-4 py-3'>
      <div className='flex min-w-0 flex-1 items-center gap-2'>
        {/* Node Icon in Header - Adjusted for Logos */}
        <div
          className={cn(
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
            (node.data.icon as string)?.startsWith('logos:')
              ? 'bg-transparent'
              : 'border border-gray-2 bg-gray-1',
          )}
        >
          <Icon
            name={(node.data.icon as string) || 'lucide:settings-2'}
            className={
              (node.data.icon as string)?.startsWith('logos:')
                ? 'h-5 w-5'
                : 'h-4 w-4'
            }
            style={{
              color: (node.data.icon as string)?.startsWith('logos:')
                ? undefined
                : (node.data.iconColor as string) || 'var(--color-primary-9)',
            }}
          />
        </div>
        {isEditingLabel ? (
          <div className='flex flex-1 items-center gap-1'>
            <input
              className='min-w-0 flex-1 rounded border border-primary-5 bg-surface px-1 text-15/5 font-semibold text-gray-13 focus:ring-1 focus:ring-primary-5 focus:outline-none'
              ref={inputRef}
              type='text'
              value={editedLabel}
              autoFocus
              onBlur={handleLabelSave}
              onChange={(e) => setEditedLabel(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <button
              className='flex h-6 w-6 shrink-0 items-center justify-center rounded text-green-9 transition-colors hover:bg-green-1'
              title='Save'
              onClick={handleLabelSave}
              onMouseDown={(e) => e.preventDefault()}
            >
              <Icon className='h-4 w-4' name='lucide:check' />
            </button>
          </div>
        ) : (
          <>
            <h2
              className='cursor-pointer truncate text-15/5 font-semibold text-gray-13 hover:text-gray-11'
              title={node.data.label as string}
              onClick={() => setIsEditingLabel(true)}
            >
              {node.data.label as string}
            </h2>
            <Icon
              className='ml-1 h-4 w-4 shrink-0 cursor-pointer text-gray-8 hover:text-gray-11'
              name='lucide:pencil'
              onClick={() => setIsEditingLabel(true)}
            />
          </>
        )}
      </div>
      <div className='flex shrink-0 items-center gap-0.5'>
        {!isEditingLabel && (
          <>
            <div className='flex items-center gap-0.5'>
              <button
                disabled={!hasPrev}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md transition-colors',
                  hasPrev
                    ? 'text-gray-8 hover:bg-gray-2 hover:text-gray-11'
                    : 'cursor-not-allowed text-gray-4',
                )}
                onClick={handlePrev}
              >
                <Icon className='h-4 w-4' name='lucide:chevron-left' />
              </button>
              <button
                disabled={!hasNext}
                className={cn(
                  'flex h-7 w-7 items-center justify-center rounded-md transition-colors',
                  hasNext
                    ? 'text-gray-8 hover:bg-gray-2 hover:text-gray-11'
                    : 'cursor-not-allowed text-gray-4',
                )}
                onClick={handleNext}
              >
                <Icon className='h-4 w-4' name='lucide:chevron-right' />
              </button>
            </div>
            {/* Delete Node Button */}
            {canDelete && (
              <button
                className='flex h-7 w-7 items-center justify-center rounded-md text-gray-8 transition-colors hover:bg-red-1 hover:text-red-9'
                title='Delete Step'
                onClick={handleDelete}
              >
                <Icon className='h-4 w-4' name='lucide:trash-2' />
              </button>
            )}
          </>
        )}
        <button
          className='flex h-7 w-7 items-center justify-center rounded-md text-gray-8 transition-colors hover:bg-gray-2'
          onClick={onClose}
        >
          <Icon className='h-4 w-4' name='lucide:x' />
        </button>
      </div>
    </div>
  )

  const CommonFooter = (
    <div className='flex items-center justify-end gap-3 border-t border-gray-3 bg-surface px-6 py-4'>
      <Button
        className='text-gray-10 hover:bg-gray-2 hover:text-gray-13'
        variant='ghost'
        onClick={handleCancel}
      >
        Cancel
      </Button>
      <Button
        className='px-6 shadow-sm transition-all active:scale-95'
        color='primary'
        onClick={handleSave}
      >
        Save
      </Button>
    </div>
  )

  const toolType = getNodeToolType(node.data)

  // Render AP Agent node settings panel
  // Render generic Agent node settings panel

  // Human task, Start, End and Email steps are drawn in the tabbed panel
  // shell, which owns its own header and footer.
  const chrome: PanelChrome = {
    icon: (node.data.icon as string) || 'lucide:settings-2',
    iconColor: node.data.iconColor as string | undefined,
    title: (node.data.label as string) || '',
    onCancel: handleCancel,
    onClose,
    onDelete: canDelete ? handleDelete : undefined,
    onNext: hasNext ? handleNext : undefined,
    onPrev: hasPrev ? handlePrev : undefined,
    onRename: (label) =>
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id ? { ...n, data: { ...n.data, label } } : n,
        ),
      ),
    onSave: handleSave,
  }
  const shellPanel = (content: React.ReactNode) => (
    <div className='animate-slide-in-right relative flex h-full w-[var(--workflow-panel-width,40vw)] max-w-[85vw] min-w-[560px] shrink-0 flex-col border-l border-gray-3 bg-surface shadow-xl'>
      <PanelResizeHandle />
      <div className='min-h-0 flex-1'>
        {/* A fresh boundary per step and type, so a type change never shows
            the previous panel's pending state. */}
        <Suspense
          fallback={<div className='p-6 text-gray-10'>Loading settings...</div>}
          key={`${node.id}:${toolType}`}
        >
          {content}
        </Suspense>
      </div>
    </div>
  )

  if (
    toolType === NODE_TOOL_TYPE.MANUAL_USER ||
    toolType === NODE_TOOL_TYPE.FORM_SUBMISSION
  ) {
    return shellPanel(<ManualUserNodeSettings chrome={chrome} node={node} />)
  }

  if (toolType === NODE_TOOL_TYPE.END) {
    return shellPanel(<EndNodeSettings chrome={chrome} node={node} />)
  }

  if (
    toolType === NODE_TOOL_TYPE.GMAIL ||
    toolType === NODE_TOOL_TYPE.OUTLOOK
  ) {
    return shellPanel(<EmailNodeSettings chrome={chrome} node={node} />)
  }

  // Agent steps whose settings are a list of sections: each section is a tab.
  const legacyAgent = getLegacyAgentTabs(toolType)
  if (legacyAgent) {
    const Settings = legacyAgent.component
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={legacyAgent.sections}
        subtitle={legacyAgent.subtitle}
        agentTabs
      >
        <Settings node={node} />
      </SectionTabsPanel>,
    )
  }

  if (
    toolType === NODE_TOOL_TYPE.GOOGLE_DRIVE ||
    toolType === NODE_TOOL_TYPE.ONEDRIVE
  ) {
    const isGoogle = toolType === NODE_TOOL_TYPE.GOOGLE_DRIVE
    const Settings = isGoogle ? GoogleDriveNodeSettings : OneDriveNodeSettings
    const section = isGoogle ? 'Google Drive Setup' : 'OneDrive Setup'
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={[{ label: t`Files`, title: section }]}
        withPage={false}
        extraIssues={[
          ...(hasFileConnection(node.data)
            ? []
            : [{ message: t`choose the connection to use`, tab: section }]),
          ...(String(node.data.path || '').trim()
            ? []
            : [{ message: t`set the target folder`, tab: section }]),
        ]}
        subtitle={
          isGoogle
            ? t`Google Drive · saves the request's files`
            : t`OneDrive · saves the request's files`
        }
      >
        <Settings node={node} />
      </SectionTabsPanel>,
    )
  }

  // FTP is a connector (an SFTP connection), not an AI agent: no agent tabs.
  if (toolType === NODE_TOOL_TYPE.FTP_AGENT) {
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={[{ label: t`Setup`, title: 'Basic Setup' }]}
        subtitle={t`FTP · uploads the request's files to a server`}
        withPage={false}
        extraIssues={[
          ...(hasFileConnection(node.data)
            ? []
            : [
                {
                  message: t`choose the connection to use`,
                  tab: 'Basic Setup',
                },
              ]),
          ...(String(node.data.path || '').trim()
            ? []
            : [{ message: t`set the folder path`, tab: 'Basic Setup' }]),
        ]}
      >
        <FTPAgentNodeSettings node={node} />
      </SectionTabsPanel>,
    )
  }

  // Classification: sorts requests into the user's categories (EZOFIS Decide).
  if (toolType === NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION) {
    const messages: Record<
      ClassificationIssue,
      { message: string; tab: string }
    > = {
      categories: { message: t`add a category`, tab: 'Basic Setup' },
      routes: {
        message: t`set a route for each result`,
        tab: 'Outcome routes',
      },
      source: { message: t`choose what to check`, tab: 'Basic Setup' },
    }
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        subtitle={t`Classification · sorts requests into your categories`}
        agentTabs
        extraIssues={classificationIssues(
          readClassification(node.data),
          edges.filter((e) => e.source === node.id),
        ).map((issue) => messages[issue])}
        sections={[
          { group: 'setup', label: t`Setup`, title: 'Basic Setup' },
          { group: 'guardrails', label: t`Routes`, title: 'Outcome routes' },
        ]}
      >
        <ClassificationNodeSettings node={node} />
      </SectionTabsPanel>,
    )
  }

  // Prompt agent: only the tabs it has settings for.
  if (toolType === NODE_TOOL_TYPE.PROMPT_AGENT) {
    const messages: Record<PromptAgentIssue, { message: string; tab: string }> =
      {
        failure: { message: t`set the Failure route`, tab: 'Outcome routes' },
        format: { message: t`set the answer format`, tab: 'Prompt' },
        prompt: { message: t`write the prompt`, tab: 'Prompt' },
        success: { message: t`set the Success route`, tab: 'Outcome routes' },
      }
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        subtitle={t`Prompt agent · runs your prompt on the request file`}
        extraIssues={promptAgentIssues(
          readPromptAgent(node.data),
          edges.filter((e) => e.source === node.id),
        ).map((issue) => messages[issue])}
        tabGroups={[
          { id: 'prompt', label: t`Prompt`, show: ['Prompt'] },
          {
            id: 'output',
            label: t`Output`,
            show: ['Output', ROUTING_TABS.data],
          },
          {
            id: 'routes',
            label: t`Routes`,
            show: ['Outcome routes', ROUTING_TABS.routes],
          },
          { id: 'page', label: t`User view`, show: [ROUTING_TABS.page] },
        ]}
      >
        <PromptAgentNodeSettings node={node} />
      </SectionTabsPanel>,
    )
  }

  if (toolType === NODE_TOOL_TYPE.CONDITION) {
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={[{ label: t`Rules`, title: 'Basic Setup' }]}
        subtitle={t`Condition · picks the path for each request`}
        withPage={false}
      >
        <ConditionNodeSettings node={node} />
      </SectionTabsPanel>,
    )
  }

  if (toolType === NODE_TOOL_TYPE.WORKFLOW_CONNECTOR) {
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={[{ label: t`Workflow`, title: 'Connected Workflow' }]}
        subtitle={t`Workflow connector · runs another workflow`}
        withPage={false}
        extraIssues={
          isSubWorkflowIdSet(node.data.subWorkflowId)
            ? []
            : [
                {
                  message: t`pick the workflow to run`,
                  tab: 'Connected Workflow',
                },
              ]
        }
      >
        <WorkflowConnectorSettings node={node} />
      </SectionTabsPanel>,
    )
  }

  if (toolType === NODE_TOOL_TYPE.AP_AGENT) {
    return shellPanel(<APAgentNodeSettings chrome={chrome} node={node} />)
  }

  if (toolType === NODE_TOOL_TYPE.AGENT) {
    return shellPanel(<AgentNodeNodeSettings chrome={chrome} node={node} />)
  }

  // Data sync (preview): where the data goes, its fields, then outcomes.
  // The API cannot run it yet, so publishing is blocked while one is there.
  if (toolType === NODE_TOOL_TYPE.DATA_SYNC) {
    const syncOn = Boolean(
      (node.data?.endSync as { enabled?: boolean } | undefined)?.enabled,
    )
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        dataLabel={t`Destination & fields`}
        node={node}
        routesLabel={t`Outcomes`}
        sections={[]}
        subtitle={t`Data sync · sends the request's data to a table or app`}
        withPage={false}
        extraIssues={
          syncOn
            ? []
            : [
                {
                  message: t`choose where the data goes`,
                  tab: ROUTING_TABS.data,
                },
              ]
        }
        note={
          <div className='flex items-start gap-2 rounded-lg border border-orange-5 bg-wf-warning-bg p-3 text-12 text-wf-warning'>
            <Icon
              className='mt-px size-4 shrink-0'
              name='lucide:flask-conical'
            />
            {t`Preview: this step can be set up and saved in a draft, but it cannot run yet, so the workflow can't be published with it.`}
          </div>
        }
      >
        <ConnectionsRouting node={node} />
      </SectionTabsPanel>,
    )
  }

  // Slack, Teams and any step without settings of its own: only data sync
  // and routes, in the same tabbed panel.
  if (node) {
    const subtitle =
      toolType === NODE_TOOL_TYPE.SLACK
        ? t`Slack · message step`
        : toolType === NODE_TOOL_TYPE.TEAMS
          ? t`Teams · message step`
          : t`Step`
    return shellPanel(
      <SectionTabsPanel
        chrome={chrome}
        node={node}
        sections={[]}
        subtitle={subtitle}
        withPage={false}
      >
        <ConnectionsRouting node={node} />
      </SectionTabsPanel>,
    )
  }

  return (
    <div className='animate-slide-in-right relative flex h-full w-[var(--workflow-panel-width,40vw)] max-w-[85vw] min-w-[560px] shrink-0 flex-col border-l border-gray-3 bg-surface shadow-xl'>
      <PanelResizeHandle />
      {NodeHeader}

      {/* Content */}
      <div className='flex-1 space-y-1 overflow-y-auto px-4 pt-2 pb-4'>
        <ConnectionsRouting node={node!} />
      </div>
      {CommonFooter}

      {/* Resize Handle (Visual) */}
      <div className='absolute top-1/2 left-0 h-8 w-1.5 -translate-x-1/2 -translate-y-1/2 cursor-col-resize rounded-full bg-gray-3 transition-colors hover:bg-gray-4' />
    </div>
  )
}

export default PropertiesPanel

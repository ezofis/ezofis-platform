import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  restrictToParentElement,
  restrictToVerticalAxis,
} from '@dnd-kit/modifiers'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  type Edge,
  type EdgeReplaceChange,
  type Node,
  useEdges,
  useNodes,
  useReactFlow,
  useStoreApi,
} from '@xyflow/react'
import { type ReactNode, useContext, useEffect, useState } from 'react'
import type { ButtonColor } from '@/components/base/button/types'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import Tooltip from '@/components/base/Tooltip'
import {
  getNodeToolType,
  NODE_TOOL_TYPE,
} from '@/pages/workflows/utils/nodeToolTypes'
import cn from '@/utils/cn'
import useWorkflowStore from '../../../stores/useWorkflowStore'
import { getStepKind } from '../../../utils/stepIssues'
import useStepKindLabels from '../../nodes/useStepKindLabels'
import RouteReviewSwitches from '../manual-user/RouteReviewSwitches'
import AgentOutcomeRouting from './AgentOutcomeRouting'
import AgentRequestPageFields from './AgentRequestPageFields'
import DataIntegrationSection from './DataIntegrationSection'
import RequestPageVisibilitySetting from './RequestPageVisibilitySetting'
import {
  isOnOpenTab,
  ROUTING_TABS,
  SectionTabsContext,
} from './SectionTabsContext'
import SettingsSection from './SettingsSection'

/** Colors an action button can use on the request page (edge.data.buttonColor). */
export type ConnectionButtonColor = Extract<
  ButtonColor,
  'gray' | 'green' | 'orange' | 'primary' | 'red' | 'secondary'
>

interface ConnectionsRoutingProps {
  node: Node
  /** Draw the routes without their collapsible "Connections & Routing" header (a panel tab already titles them). */
  bare?: boolean
  defaultOpen?: boolean
  /**
   * Which sections to draw (all by default). The Agent panel draws them one at
   * a time so they sit in the legacy order.
   */
  parts?: {
    dataIntegration?: boolean
    requestPage?: boolean
    routing?: boolean
  }
}

const BUTTON_COLOR_OPTIONS: Array<{
  id: ConnectionButtonColor
  label: string
  swatchClass: string
}> = [
  { id: 'primary', label: 'Primary', swatchClass: 'bg-primary-9' },
  { id: 'green', label: 'Positive', swatchClass: 'bg-green-10' },
  { id: 'orange', label: 'Caution', swatchClass: 'bg-orange-10' },
  { id: 'red', label: 'Negative', swatchClass: 'bg-red-10' },
  { id: 'gray', label: 'Neutral', swatchClass: 'bg-gray-10' },
]

/** Older routes may still be saved with the Secondary color. */
const LEGACY_BUTTON_COLORS: Array<{
  id: ConnectionButtonColor
  swatchClass: string
}> = [{ id: 'secondary', swatchClass: 'bg-secondary-9' }]

/** What a Manual User action button can ask for when pressed (edge.data flags). */
type RouteFlag = 'confirm' | 'passwordAccess' | 'remarks' | 'signature'

const NO_ROUTE_FLAGS: Record<RouteFlag, boolean> = {
  confirm: false,
  passwordAccess: false,
  remarks: false,
  signature: false,
}

/** Target id for "send it to a step that doesn't exist yet". */
const NEW_STEP_TARGET = '__new_step__'

const ROUTE_FLAG_LABELS: Array<{ id: RouteFlag; label: string }> = [
  { id: 'remarks', label: 'Remarks' },
  { id: 'confirm', label: 'Confirmation' },
  { id: 'passwordAccess', label: 'Password' },
  { id: 'signature', label: 'Signature' },
]

const isConnectionButtonColor = (
  value: unknown,
): value is ConnectionButtonColor =>
  [...BUTTON_COLOR_OPTIONS, ...LEGACY_BUTTON_COLORS].some(
    (option) => option.id === value,
  )

/** "NOT MATCHED" → "Not matched", as the design writes a result. */
const formatOutcome = (action: string) => {
  const text = String(action || '')
    .replace(/[_]+/g, ' ')
    .trim()
    .toLowerCase()
  return text ? text[0].toUpperCase() + text.slice(1) : 'Result'
}

interface ConnectionWithData {
  action: string
  confirm: boolean
  edgeId: string
  passwordAccess: boolean
  remarks: boolean
  signature: boolean
  targetId: string
  /** Kind of the target step, e.g. "Human task". */
  targetKind: string
  targetLabel: string
  targetToolType: string
  /** Request-page button color; unset means Primary. */
  buttonColor?: ConnectionButtonColor
}

const routingActionOptions = [
  { id: 1, name: 'Submit' },
  { id: 2, name: 'Approve' },
  { id: 3, name: 'Reject' },
  { id: 4, name: 'Verify' },
]

const getRoutingAction = (data: Record<string, unknown> | undefined) =>
  String(data?.action || data?.proceedAction || '')

/**
 * In a tabbed panel (SectionTabsPanel) the request page, data sync and
 * routes each sit on their own tab; elsewhere this draws them all as before.
 */
export default function ConnectionsRouting(props: ConnectionsRoutingProps) {
  const activeTab = useContext(SectionTabsContext)
  if (activeTab === null) return <ConnectionsRoutingParts {...props} />

  // A part the caller turned off (`parts`) stays off on its tab too.
  const allowed = (key: keyof NonNullable<ConnectionsRoutingProps['parts']>) =>
    props.parts?.[key] ?? true
  const shown = {
    dataIntegration:
      allowed('dataIntegration') && isOnOpenTab(activeTab, ROUTING_TABS.data),
    requestPage:
      allowed('requestPage') && isOnOpenTab(activeTab, ROUTING_TABS.page),
    routing: allowed('routing') && isOnOpenTab(activeTab, ROUTING_TABS.routes),
  }
  const parts =
    shown.dataIntegration || shown.requestPage || shown.routing ? shown : null
  if (!parts) return null
  // Sections inside routing (data sync, request page) are not tabs themselves.
  return (
    <SectionTabsContext.Provider value={null}>
      <ConnectionsRoutingParts {...props} parts={parts} bare />
    </SectionTabsContext.Provider>
  )
}

/** Labelled style pills for the request-page action button color. */
function ButtonColorPicker({
  value,
  onChange,
}: {
  value: ConnectionButtonColor
  onChange: (color: ConnectionButtonColor) => void
}) {
  return (
    <div
      aria-label='Button style'
      className='flex flex-wrap gap-2'
      role='radiogroup'
    >
      {BUTTON_COLOR_OPTIONS.map((option) => {
        const selected = option.id === value
        return (
          <button
            aria-checked={selected}
            key={option.id}
            role='radio'
            type='button'
            className={cn(
              'inline-flex h-9 flex-auto cursor-pointer items-center justify-center gap-1.5 rounded-full border bg-surface px-2 text-13 text-gray-12 transition-colors hover:bg-gray-1 active:bg-gray-2',
              selected ? 'border-gray-12 ring-1 ring-gray-12' : 'border-gray-4',
            )}
            onClick={() => onChange(option.id)}
          >
            <span
              className={cn('size-3 shrink-0 rounded-full', option.swatchClass)}
            />
            <span className='whitespace-nowrap'>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

function ConnectionsRoutingParts({
  bare = false,
  defaultOpen = false,
  node,
  parts,
}: ConnectionsRoutingProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen)
  const [isAddingRoute, setIsAddingRoute] = useState(false)
  /** The route whose settings are open; the others show as a one-line summary. */
  const [editingId, setEditingId] = useState<null | string>(null)
  const kindLabels = useStepKindLabels()
  const [newAction, setNewAction] = useState('Submit')
  const [newTargetId, setNewTargetId] = useState('')
  const [newColor, setNewColor] = useState<ConnectionButtonColor>('primary')
  const [newFlags, setNewFlags] =
    useState<Record<RouteFlag, boolean>>(NO_ROUTE_FLAGS)

  const edges = useEdges()
  const nodes = useNodes()
  const { setEdges } = useReactFlow()
  const flowStore = useStoreApi()

  useEffect(() => {
    if (defaultOpen) {
      setIsOpen(true)
    }
  }, [node.id, defaultOpen])

  const computeHandlesForNodes = (sourceNode?: Node, targetNode?: Node) => {
    if (!sourceNode || !targetNode)
      return { sourceHandle: 's-bottom', targetHandle: 't-top' }
    const dx = targetNode.position.x - sourceNode.position.x
    const dy = targetNode.position.y - sourceNode.position.y
    const isHorizontal = Math.abs(dx) > Math.abs(dy) + 100
    if (isHorizontal) {
      return {
        sourceHandle: dx > 0 ? 's-right' : 's-left',
        targetHandle: dx > 0 ? 't-left' : 't-right',
      }
    }
    return {
      sourceHandle: dy > 0 ? 's-bottom' : 's-top',
      targetHandle: dy > 0 ? 't-top' : 't-bottom',
    }
  }

  // React Flow state is the source of truth (save reads getEdges()). Don't
  // mirror into the store's loadedEdges: that re-runs the canvas's load
  // effect, which resets nodes to the loaded snapshot and re-fits the view.
  const updateEdges = (updater: (eds: Edge[]) => Edge[]) => {
    setEdges(updater)
  }

  const onUpdateAction = (edgeId: string, action: string) => {
    updateEdges((eds) =>
      eds.map((e) =>
        e.id === edgeId
          ? { ...e, data: { ...e.data, action, proceedAction: action } }
          : e,
      ),
    )
  }

  const onUpdateTarget = (edgeId: string, targetId: string) => {
    const targetNode = nodes.find((n) => n.id === targetId)
    const handles = computeHandlesForNodes(node, targetNode)
    updateEdges((eds) =>
      eds.map((e) =>
        e.id === edgeId
          ? {
              ...e,
              sourceHandle: handles.sourceHandle,
              target: targetId,
              targetHandle: handles.targetHandle,
            }
          : e,
      ),
    )
  }

  const onDeleteEdge = (edgeId: string) => {
    updateEdges((eds) => eds.filter((e) => e.id !== edgeId))
  }

  const onUpdateFlag = (
    edgeId: string,
    key: 'remarks' | 'confirm' | 'passwordAccess' | 'signature',
    value: boolean,
  ) => {
    updateEdges((eds) =>
      eds.map((e) =>
        e.id === edgeId ? { ...e, data: { ...e.data, [key]: value } } : e,
      ),
    )
  }

  const onUpdateColor = (
    edgeId: string,
    buttonColor: ConnectionButtonColor,
  ) => {
    updateEdges((eds) =>
      eds.map((e) =>
        e.id === edgeId ? { ...e, data: { ...e.data, buttonColor } } : e,
      ),
    )
  }

  // Reorder this node's outgoing edges in place. Edge order is saved as rule
  // order, which is the order of the action buttons on the request page.
  //
  // Not through setEdges: the builder owns its edges (useEdgesState), so
  // React Flow turns setEdges into per-edge add / remove / replace changes,
  // and a reorder (same edge objects, new order) gives none: the cards
  // snapped back. A 'replace' change puts its item in the slot of the edge
  // it names, so one batch moves each edge into its new slot.
  const onReorder = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return
    const { edges: current, triggerEdgeChanges } = flowStore.getState()
    const own = current.filter((e) => e.source === node.id)
    const ids = own.map((e) => e.id)
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from === -1 || to === -1) return
    const reordered = arrayMove(own, from, to)
    const changes: EdgeReplaceChange[] = own
      .map((edge, index) => ({
        id: edge.id,
        item: reordered[index],
        type: 'replace' as const,
      }))
      .filter((change) => change.item.id !== change.id)
    triggerEdgeChanges(changes)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  // Find all edges coming out of this node
  const outgoingEdges = edges.filter((e) => e.source === node.id)

  const nodeToolType = getNodeToolType(node.data)
  const isQualifyAgent = nodeToolType === NODE_TOOL_TYPE.QUALIFY_AGENT
  const isClassificationAgent =
    nodeToolType === NODE_TOOL_TYPE.CLASSIFICATION_AGENT
  const isConditionNode =
    nodeToolType === NODE_TOOL_TYPE.CONDITION ||
    nodeToolType === 'condition' ||
    String((node.data as any)?.type || '').toUpperCase() === 'CONDITION'
  const isApAgent = nodeToolType === NODE_TOOL_TYPE.AP_AGENT
  const isFtpAgent = nodeToolType === NODE_TOOL_TYPE.FTP_AGENT

  const isManualUser =
    nodeToolType === NODE_TOOL_TYPE.MANUAL_USER ||
    nodeToolType === NODE_TOOL_TYPE.FORM_SUBMISSION ||
    nodeToolType === 'manual_user' ||
    nodeToolType === 'user_task' ||
    nodeToolType === 'manual' ||
    String((node.data as any)?.type || '').toUpperCase() === 'MANUAL_USER' ||
    String((node.data as any)?.type || '').toUpperCase() === 'USER_TASK'

  const qualifyActionOptions = [
    { id: 1, name: 'QUALIFY' },
    { id: 2, name: 'DISQUALIFY' },
    { id: 3, name: 'NEEDS REVIEW' },
  ]

  const conditionActionOptions = [
    { id: 1, name: 'SATISFIED' },
    { id: 2, name: 'NOT SATISFIED' },
  ]

  const apActionOptions = [
    { id: 1, name: 'MATCHED' },
    { id: 2, name: 'NOT MATCHED' },
    { id: 3, name: 'PARTIALLY MATCHED' },
    { id: 4, name: 'NON-INVOICE' },
    { id: 5, name: 'DUPLICATE' },
  ]

  const ftpActionOptions = [
    { id: 1, name: 'SUCCESS' },
    { id: 2, name: 'FAILED' },
  ]

  const classificationActionOptions = [
    { id: 1, name: 'Classified' },
    { id: 2, name: 'Unclassified' },
  ]

  // Dynamic options: Base defaults + any unique actions found across all workflow edges
  const dynamicActions = isQualifyAgent
    ? qualifyActionOptions
    : isConditionNode
      ? conditionActionOptions
      : isApAgent
        ? apActionOptions
        : isFtpAgent
          ? ftpActionOptions
          : isClassificationAgent
            ? Array.from(
                new Set([
                  ...classificationActionOptions.map((o) => o.name),
                  ...routingActionOptions.map((o) => o.name),
                  ...edges
                    .map((e) =>
                      getRoutingAction(e.data as Record<string, unknown>),
                    )
                    .filter(Boolean),
                ]),
              ).map((name, index) => ({ id: index + 1, name }))
            : Array.from(
                new Set([
                  ...routingActionOptions.map((o) => o.name),
                  ...edges
                    .map((e) =>
                      getRoutingAction(e.data as Record<string, unknown>),
                    )
                    .filter(Boolean),
                ]),
              ).map((name, index) => ({ id: index + 1, name }))

  const connections: ConnectionWithData[] = outgoingEdges
    .filter((edge) => nodes.some((n) => n.id === edge.target))
    .map((edge) => {
      const targetNode = nodes.find((n) => n.id === edge.target)
      const edgeData = (edge.data || {}) as Record<string, unknown>
      const rawAction = getRoutingAction(edgeData)
      let action = rawAction

      if (isQualifyAgent) {
        const norm = String(rawAction)
          .toUpperCase()
          .replace(/[\s_-]+/g, ' ')
          .trim()
        action =
          norm === 'DISQUALIFY'
            ? 'DISQUALIFY'
            : norm === 'NEEDS REVIEW' || norm === 'NEED REVIEW'
              ? 'NEEDS REVIEW'
              : 'QUALIFY'
      } else if (isConditionNode) {
        const norm = String(rawAction).toUpperCase().replace(/_/g, ' ')
        action = norm.includes('NOT') ? 'NOT SATISFIED' : 'SATISFIED'
      } else if (isApAgent) {
        const norm = String(rawAction)
          .toUpperCase()
          .replace(/[\s_-]+/g, ' ')
        if (norm.includes('DUPLICATE')) {
          action = 'DUPLICATE'
        } else if (norm.includes('PARTIAL')) {
          action = 'PARTIALLY MATCHED'
        } else if (norm.includes('NOT') || norm.includes('UNMATCH')) {
          action = 'NOT MATCHED'
        } else if (norm.includes('NON')) {
          action = 'NON-INVOICE'
        } else {
          action = 'MATCHED'
        }
      } else if (isFtpAgent) {
        const norm = String(rawAction).toUpperCase()
        action =
          norm.includes('FAIL') || norm.includes('ERROR') ? 'FAILED' : 'SUCCESS'
      }

      return {
        action,
        buttonColor: isConnectionButtonColor(edgeData.buttonColor)
          ? edgeData.buttonColor
          : undefined,
        confirm: !!edgeData.confirm,
        edgeId: edge.id,
        passwordAccess: !!edgeData.passwordAccess,
        remarks: !!edgeData.remarks,
        signature: !!edgeData.signature,
        targetId: edge.target,
        targetKind: (() => {
          const kind = getStepKind(targetNode?.data)
          return (kind && kindLabels[kind]) || ''
        })(),
        targetLabel: (targetNode?.data?.label as string) || 'Next Step',
        targetToolType: getNodeToolType(targetNode?.data),
      }
    })

  const getTargetDescription = (conn: ConnectionWithData) => {
    if (conn.targetToolType === NODE_TOOL_TYPE.END)
      return 'Complete the workflow on this pathway'
    if (conn.targetToolType === NODE_TOOL_TYPE.AP_AGENT)
      return 'Route to AP Agent for processing'
    if (conn.targetToolType === NODE_TOOL_TYPE.OCR_AGENT)
      return 'Route to OCR Agent for extraction'
    if (conn.targetToolType === NODE_TOOL_TYPE.FTP_AGENT)
      return 'Route to FTP Agent for file transfer'
    if (conn.targetToolType === NODE_TOOL_TYPE.KYC_AGENT)
      return 'Route to KYC Agent for identity verification'
    if (conn.targetToolType === NODE_TOOL_TYPE.PROCUREMENT_AGENT)
      return 'Route to Procurement Agent for requisition processing'
    if (conn.targetToolType === NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT)
      return 'Route to Document Generator for doc creation'
    if (conn.targetToolType === NODE_TOOL_TYPE.AGENT)
      return 'Route to an AI agent step'
    if (conn.targetToolType === NODE_TOOL_TYPE.QUALIFY_AGENT)
      return 'Route to Qualifier for lead evaluation'
    if (conn.targetToolType === NODE_TOOL_TYPE.QUOTE_AGENT)
      return 'Route to Quote Estimator for pricing & quote generation'
    if (conn.targetToolType === NODE_TOOL_TYPE.CLASSIFICATION_AGENT)
      return 'Route to Classification Agent for category classification'
    if (conn.targetToolType === NODE_TOOL_TYPE.MANUAL_USER)
      return 'Route for manual user intervention'
    return `Define behavior when routing to ${conn.targetLabel}`
  }

  const targetNodeOptions = [
    { id: NEW_STEP_TARGET, name: '+ New step (pick its type next)' },
    ...nodes
      .filter((n) => n.id !== node.id)
      .map((n) => ({
        id: String(n.id),
        name: String(n.data?.label || n.data?.name || `Step (${n.id})`),
      })),
  ]

  const isAgentNode = /agent/i.test(String(nodeToolType || ''))
  const isGenericAgent = nodeToolType === NODE_TOOL_TYPE.AGENT

  const head = (
    <>
      {isAgentNode && parts?.requestPage !== false ? (
        <RequestPageVisibilitySetting node={node}>
          {isGenericAgent ? <AgentRequestPageFields node={node} /> : null}
        </RequestPageVisibilitySetting>
      ) : null}
      {/* Every block type can sync its data (configured per block). */}
      {parts?.dataIntegration !== false ? (
        <DataIntegrationSection node={node} />
      ) : null}
    </>
  )
  if (parts?.routing === false) return head

  const routing = (
    <div className='flex flex-col gap-2.5 py-1'>
      {/* Generic Agent: which route each outcome (and a failure) follows. */}
      {isGenericAgent ? <AgentOutcomeRouting node={node} /> : null}
      {/*
        Other agent steps (AP agent and the older agents) have no buttons
        either: as in the design, one row per result, with the step it goes to.
      */}
      {isAgentNode && !isGenericAgent ? (
        connections.length > 0 ? (
          <div className='flex flex-col gap-2'>
            {connections.map((conn) => (
              <div
                className='grid grid-cols-[140px_minmax(0,1fr)] items-center gap-2'
                key={conn.edgeId}
              >
                <span
                  className='truncate text-13 text-wf-ink'
                  title={conn.action}
                >
                  {formatOutcome(conn.action)}
                </span>
                <InputSelect
                  aria-label={`${formatOutcome(conn.action)}: next step`}
                  className='bg-surface'
                  options={targetNodeOptions}
                  placeholder='Select next step...'
                  rightSectionIcon='lucide:chevrons-up-down'
                  searchable
                  value={
                    targetNodeOptions.find(
                      (o) => String(o.id) === String(conn.targetId),
                    ) || null
                  }
                  onChange={(val) => {
                    if (val) onUpdateTarget(conn.edgeId, String(val.id))
                  }}
                />
              </div>
            ))}
          </div>
        ) : (
          <p className='rounded-lg border border-dashed border-gray-4 p-3 text-12 text-gray-10'>
            This step has no outgoing routes yet. Connect it to the next step on
            the canvas.
          </p>
        )
      ) : null}
      {/* An agent step has no buttons: its routes follow its outcomes, so only the outcome routes above show. */}
      {!isAgentNode && (
        <>
          {connections.length > 0 ? (
            <DndContext
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis, restrictToParentElement]}
              sensors={sensors}
              onDragEnd={onReorder}
            >
              <SortableContext
                items={connections.map((conn) => conn.edgeId)}
                strategy={verticalListSortingStrategy}
              >
                <div className='flex flex-col gap-2.5'>
                  {connections.map((conn) => (
                    <SortableConnectionCard
                      disabled={connections.length < 2}
                      id={conn.edgeId}
                      key={conn.edgeId}
                    >
                      {(dragHandle) => (
                        <>
                          <div className='flex items-center gap-2.5'>
                            {dragHandle}
                            <span
                              className={cn(
                                'max-w-[45%] shrink-0 truncate rounded-lg px-3 py-1.5 text-13 font-semibold text-white',
                                [
                                  ...BUTTON_COLOR_OPTIONS,
                                  ...LEGACY_BUTTON_COLORS,
                                ].find(
                                  (o) =>
                                    o.id === (conn.buttonColor || 'primary'),
                                )?.swatchClass,
                              )}
                            >
                              {conn.action || 'Action'}
                            </span>
                            <Icon
                              className='size-4 shrink-0 text-gray-8'
                              name='lucide:arrow-right'
                            />
                            <div className='flex min-w-0 flex-1 flex-col'>
                              <span className='truncate text-13 font-semibold text-gray-13'>
                                {conn.targetLabel}
                              </span>
                              <span className='truncate text-11 text-gray-9'>
                                {conn.targetKind || getTargetDescription(conn)}
                              </span>
                            </div>
                            <IconButton
                              ariaLabel='Edit action button'
                              color='gray'
                              size='xs'
                              type='button'
                              variant='ghost'
                              icon={
                                editingId === conn.edgeId
                                  ? 'lucide:chevron-up'
                                  : 'lucide:pencil'
                              }
                              tooltip={
                                editingId === conn.edgeId ? 'Close' : 'Edit'
                              }
                              onClick={() =>
                                setEditingId(
                                  editingId === conn.edgeId
                                    ? null
                                    : conn.edgeId,
                                )
                              }
                            />
                            <IconButton
                              ariaLabel='Delete connection route'
                              className='text-red-9'
                              color='red'
                              icon='lucide:trash-2'
                              size='xs'
                              tooltip='Remove this action button'
                              type='button'
                              variant='ghost'
                              onClick={() => onDeleteEdge(conn.edgeId)}
                            />
                          </div>

                          {(conn.remarks ||
                            conn.confirm ||
                            conn.passwordAccess ||
                            conn.signature) &&
                          editingId !== conn.edgeId ? (
                            <div className='flex flex-wrap gap-1.5'>
                              {conn.confirm && (
                                <RouteTag label='Asks to confirm' />
                              )}
                              {conn.remarks && (
                                <RouteTag label='Asks for remarks' />
                              )}
                              {conn.passwordAccess && (
                                <RouteTag label='Asks for password' />
                              )}
                              {conn.signature && (
                                <RouteTag label='Asks for signature' />
                              )}
                            </div>
                          ) : null}

                          {editingId === conn.edgeId && (
                            // Each group of controls is its own section, split by a line.
                            <div className='animate-in fade-in slide-in-from-top-1 divide-y divide-gray-3 border-t border-gray-3 duration-300 *:py-4 *:last:pb-1'>
                              <div className='grid grid-cols-2 gap-4'>
                                <div className='space-y-2'>
                                  <div className='text-12 font-medium text-gray-12'>
                                    Action Button Label
                                  </div>
                                  <InputSelect
                                    className='bg-surface'
                                    options={dynamicActions}
                                    placeholder='Select or type action...'
                                    rightSectionIcon='lucide:chevrons-up-down'
                                    searchable
                                    creatable={
                                      !isQualifyAgent &&
                                      !isConditionNode &&
                                      !isApAgent &&
                                      !isFtpAgent
                                    }
                                    value={
                                      dynamicActions.find(
                                        (o) => o.name === conn.action,
                                      ) ||
                                      (conn.action
                                        ? { id: -1, name: conn.action }
                                        : null)
                                    }
                                    onChange={(val) => {
                                      if (val) {
                                        onUpdateAction(conn.edgeId, val.name)
                                      }
                                    }}
                                  />
                                </div>

                                <div className='space-y-2'>
                                  <div className='text-12 font-medium text-gray-12'>
                                    Target Destination Step
                                  </div>
                                  <InputSelect
                                    className='bg-surface'
                                    options={targetNodeOptions}
                                    placeholder='Select target step...'
                                    rightSectionIcon='lucide:chevrons-up-down'
                                    searchable
                                    value={
                                      targetNodeOptions.find(
                                        (o) =>
                                          String(o.id) ===
                                          String(conn.targetId),
                                      ) || null
                                    }
                                    onChange={(val) => {
                                      if (val) {
                                        onUpdateTarget(
                                          conn.edgeId,
                                          String(val.id),
                                        )
                                      }
                                    }}
                                  />
                                </div>
                              </div>

                              <EditorSection title='Button Style'>
                                <ButtonColorPicker
                                  value={conn.buttonColor || 'primary'}
                                  onChange={(color) =>
                                    onUpdateColor(conn.edgeId, color)
                                  }
                                />
                              </EditorSection>

                              {isManualUser && (
                                <EditorSection title='When Pressed, Ask For'>
                                  <FlagTiles
                                    values={conn}
                                    onChange={(flag, checked) =>
                                      onUpdateFlag(conn.edgeId, flag, checked)
                                    }
                                  />
                                </EditorSection>
                              )}

                              {isManualUser && (
                                <RouteReviewSwitches
                                  buttonId={conn.edgeId}
                                  node={node}
                                />
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </SortableConnectionCard>
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          ) : (
            <div className='py-4 text-center'>
              <p className='text-12 text-gray-8 italic'>
                No outgoing connections from this node.
              </p>
            </div>
          )}

          <div>
            {!isAddingRoute ? (
              <button
                className='flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-gray-5 text-13 font-medium text-primary-10 transition-colors hover:border-primary-6 hover:bg-primary-1 active:bg-primary-2'
                type='button'
                onClick={() => setIsAddingRoute(true)}
              >
                <Icon className='size-4' name='lucide:plus' />
                Add action button
              </button>
            ) : (
              <div className='animate-in fade-in space-y-3 rounded-xl border border-gray-4 bg-surface p-4 shadow-sm duration-200'>
                <div className='flex items-center justify-between text-14 font-semibold text-gray-13'>
                  <span>New action button</span>
                  <IconButton
                    ariaLabel='Cancel'
                    color='gray'
                    icon='lucide:x'
                    size='xs'
                    type='button'
                    variant='ghost'
                    onClick={() => setIsAddingRoute(false)}
                  />
                </div>

                <div className='space-y-1.5'>
                  <div className='text-12 font-medium text-gray-12'>
                    1. Button text
                  </div>
                  <InputSelect
                    className='bg-surface'
                    options={dynamicActions}
                    placeholder='Select or type action (e.g. Approve, Reject)...'
                    rightSectionIcon='lucide:chevrons-up-down'
                    creatable
                    searchable
                    value={
                      dynamicActions.find((o) => o.name === newAction) ||
                      (newAction ? { id: -1, name: newAction } : null)
                    }
                    onChange={(val) => {
                      if (val) setNewAction(val.name)
                    }}
                  />
                </div>

                <div className='space-y-1.5'>
                  <div className='text-12 font-medium text-gray-12'>
                    2. Button style
                  </div>
                  <ButtonColorPicker value={newColor} onChange={setNewColor} />
                </div>

                <div className='space-y-1.5'>
                  <div className='text-12 font-medium text-gray-12'>
                    3. Send the request to
                  </div>
                  <InputSelect
                    className='bg-surface'
                    options={targetNodeOptions}
                    placeholder='Select target step...'
                    rightSectionIcon='lucide:chevrons-up-down'
                    searchable
                    value={
                      targetNodeOptions.find(
                        (o) => String(o.id) === String(newTargetId),
                      ) || null
                    }
                    onChange={(val) => {
                      if (val) setNewTargetId(String(val.id))
                    }}
                  />
                </div>

                {isManualUser && (
                  <div className='space-y-1.5'>
                    <div className='text-12 font-medium text-gray-12'>
                      4. When they press it, ask for
                    </div>
                    <FlagTiles
                      values={newFlags}
                      onChange={(flag, checked) =>
                        setNewFlags((prev) => ({ ...prev, [flag]: checked }))
                      }
                    />
                  </div>
                )}

                {
                  <div className='animate-in fade-in flex items-center gap-2.5 rounded-xl bg-gray-1 px-3 py-2.5 text-13 duration-200'>
                    <span className='text-gray-10'>Preview:</span>
                    <span
                      className={cn(
                        'max-w-[40%] truncate rounded-lg px-3 py-1 font-semibold text-white',
                        BUTTON_COLOR_OPTIONS.find((o) => o.id === newColor)
                          ?.swatchClass,
                      )}
                    >
                      {newAction || 'Action'}
                    </span>
                    <Icon
                      className='size-4 shrink-0 text-gray-8'
                      name='lucide:arrow-right'
                    />
                    <span className='min-w-0 truncate font-semibold text-gray-13'>
                      {(() => {
                        if (newTargetId === NEW_STEP_TARGET) return 'A new step'
                        const target = nodes.find((n) => n.id === newTargetId)
                        const kind = getStepKind(target?.data)
                        const name = String(target?.data?.label || '')
                        if (!name) return 'Choose a step'
                        return kind && kindLabels[kind]
                          ? `${name} (${kindLabels[kind]})`
                          : name
                      })()}
                    </span>
                  </div>
                }

                <div className='flex items-center justify-end gap-2 pt-1'>
                  <Button
                    color='gray'
                    size='md'
                    variant='outline'
                    onClick={() => setIsAddingRoute(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    color='primary'
                    disabled={!newTargetId || !newAction}
                    size='md'
                    variant='solid'
                    onClick={() => {
                      if (!newTargetId || !newAction) return
                      const routeData = {
                        action: newAction,
                        proceedAction: newAction,
                        // Same keys the route card edits; unset color means Primary.
                        ...(newColor !== 'primary' && {
                          buttonColor: newColor,
                        }),
                        ...(isManualUser &&
                          Object.fromEntries(
                            Object.entries(newFlags).filter(([, on]) => on),
                          )),
                      }
                      const reset = () => {
                        setIsAddingRoute(false)
                        setNewAction('Submit')
                        setNewTargetId('')
                        setNewColor('primary')
                        setNewFlags(NO_ROUTE_FLAGS)
                      }
                      if (newTargetId === NEW_STEP_TARGET) {
                        // A new branch: pick the step type, then it is added
                        // beside this step's other next steps.
                        const width = node.measured?.width ?? 240
                        const height = node.measured?.height ?? 64
                        useWorkflowStore.getState().openBranchMenu(
                          {
                            x: node.position.x + width / 2,
                            y: node.position.y + height + 40,
                          },
                          node.id,
                          routeData,
                        )
                        reset()
                        return
                      }
                      const targetNode = nodes.find((n) => n.id === newTargetId)
                      const handles = computeHandlesForNodes(node, targetNode)
                      const edgeId = `e-${node.id}-${newTargetId}-${Date.now()}`
                      updateEdges((eds) => [
                        ...eds,
                        {
                          data: routeData,
                          id: edgeId,
                          source: node.id,
                          sourceHandle: handles.sourceHandle,
                          target: newTargetId,
                          targetHandle: handles.targetHandle,
                          type: 'custom',
                        },
                      ])
                      reset()
                    }}
                  >
                    Add button
                  </Button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )

  return (
    <>
      {head}
      {bare ? (
        routing
      ) : (
        <SettingsSection
          icon='lucide:git-branch'
          isOpen={isOpen}
          title='Connections & Routing'
          variant='premium'
          onToggle={() => setIsOpen(!isOpen)}
        >
          {routing}
        </SettingsSection>
      )}
    </>
  )
}

/** A titled group inside an open action button. */
function EditorSection({
  children,
  title,
}: {
  children: ReactNode
  title: string
}) {
  return (
    <div className='space-y-2'>
      <div className='text-12 font-medium text-gray-12'>{title}</div>
      {children}
    </div>
  )
}

/** Checkbox tiles for what a button asks for when pressed. */
function FlagTiles({
  values,
  onChange,
}: {
  values: Record<RouteFlag, boolean>
  onChange: (flag: RouteFlag, checked: boolean) => void
}) {
  return (
    <div className='flex flex-wrap gap-2'>
      {ROUTE_FLAG_LABELS.map((flag) => {
        const checked = values[flag.id]
        return (
          <button
            aria-checked={checked}
            key={flag.id}
            role='checkbox'
            type='button'
            className={cn(
              'flex h-10 flex-auto cursor-pointer items-center justify-center gap-2 rounded-xl border px-2.5 text-13 text-gray-12 transition-colors active:scale-[0.99]',
              checked
                ? 'border-primary-5 bg-primary-1'
                : 'border-gray-4 bg-surface hover:bg-gray-1',
            )}
            onClick={() => onChange(flag.id, !checked)}
          >
            <span
              className={cn(
                'flex size-4 shrink-0 items-center justify-center rounded border',
                checked
                  ? 'border-primary-9 bg-primary-9 text-white'
                  : 'border-gray-7 bg-surface',
              )}
            >
              {checked && (
                <Icon className='size-3 stroke-[3]' name='lucide:check' />
              )}
            </span>
            <span className='whitespace-nowrap'>{flag.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** A grey pill saying what the button asks for, e.g. "Asks to confirm". */
function RouteTag({ label }: { label: string }) {
  return (
    <span className='rounded-full bg-gray-2 px-2 py-0.5 text-11 font-medium text-gray-11'>
      {label}
    </span>
  )
}

/** A connection card that can be dragged by its grip to reorder routes. */
function SortableConnectionCard({
  children,
  disabled,
  id,
}: {
  disabled?: boolean
  id: string
  children: (dragHandle: ReactNode) => ReactNode
}) {
  const {
    attributes,
    isDragging,
    listeners,
    transform,
    transition,
    setActivatorNodeRef,
    setNodeRef,
  } = useSortable({ disabled, id })

  const dragHandle = disabled ? null : (
    <Tooltip content='Drag to reorder' position='left'>
      <button
        aria-label='Drag to reorder connection'
        ref={setActivatorNodeRef}
        type='button'
        className={cn(
          '-ml-1 inline-flex size-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-gray-8 transition-colors hover:bg-gray-3 hover:text-gray-11 active:cursor-grabbing',
          isDragging && 'bg-gray-3 text-gray-12',
        )}
        {...attributes}
        {...listeners}
      >
        <Icon className='size-4' name='lucide:grip-vertical' />
      </button>
    </Tooltip>
  )

  return (
    <div
      ref={setNodeRef}
      // dnd-kit drives the drag position through a transform.
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        'space-y-3 rounded-xl border border-gray-4 bg-surface p-3.5 transition-shadow',
        isDragging && 'relative z-10 shadow-lg ring-2 ring-primary-6',
      )}
    >
      {children(dragHandle)}
    </div>
  )
}

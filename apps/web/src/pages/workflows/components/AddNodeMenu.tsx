import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useReactFlow } from '@xyflow/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import Input from '@/components/base/inputs/InputText'
import {
  useAgentNodeAvailable,
  usePublishedAgents,
} from '../hooks/useAgentBuilder'
import useNewStepStore from '../stores/useNewStepStore'
import useWorkflowStore from '../stores/useWorkflowStore'
import { createAgentNode } from '../utils/agentNode'
import { generateId } from '../utils/generateId'
import { NODE_TOOL_TYPE, type NodeToolType } from '../utils/nodeToolTypes'
import { getStepKind } from '../utils/stepIssues'
import { WORKFLOW_CONNECTOR_NODE } from '../utils/workflowConnector'

interface IntegrationItem {
  bgColor: string
  category: TabType | 'utility'
  description: string
  icon: string
  iconColor: string
  label: string
  toolType: NodeToolType
  type: 'popular' | 'highlight'
  actions?: string[]
  nodeType?: 'action' | 'end' | 'trigger'
}

type TabType = 'explore' | 'apps' | 'agents' | 'triggers'

const AddNodeMenu = () => {
  const { addMenu, closeAddMenu, selectedNode, selectNode } = useWorkflowStore(
    (state) => state,
  )
  const { position } = addMenu
  const { getEdge, getEdges, getNodes, getViewport, setEdges, setNodes } =
    useReactFlow()
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const [search, setSearch] = useState('')
  const [activeTab, setActiveTab] = useState<TabType>('explore')
  const [pickingAgent, setPickingAgent] = useState(false)
  const agentAvailable = useAgentNodeAvailable()
  const publishedAgents = usePublishedAgents(agentAvailable && pickingAgent)

  const { branch, edgeId, nodeId } = addMenu
  const { t } = useLingui()

  // Reset scroll on open/tab change
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = 0
    }
  }, [addMenu.isOpen, activeTab, search])

  // Close on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(event.target as globalThis.Node)
      ) {
        closeAddMenu()
      }
    }
    window.addEventListener('mousedown', handleClickOutside, { capture: true })
    return () =>
      window.removeEventListener('mousedown', handleClickOutside, {
        capture: true,
      })
  }, [closeAddMenu])

  const handleItemSelect = (
    rawItem: IntegrationItem,
    extra: Record<string, unknown> = {},
  ) => {
    // The generic Agent node first asks which published agent to run.
    if (rawItem.toolType === NODE_TOOL_TYPE.AGENT && !extra.agentNode) {
      setPickingAgent(true)
      return
    }
    const item = rawItem
    // A new Workflow Connector has no target yet, so flag it until one is set.
    const initialData: Record<string, unknown> =
      item.toolType === NODE_TOOL_TYPE.WORKFLOW_CONNECTOR
        ? { subWorkflowId: '', subWorkflowName: '', warning: true }
        : { ...extra }
    if (nodeId) {
      // Change existing node
      const nodes = getNodes()
      const updatedNodes = nodes.map((node) => {
        if (node.id === nodeId) {
          return {
            ...node,
            data: {
              ...node.data,
              ...initialData,
              icon: item.icon,
              iconColor: item.iconColor,
              label: item.label,
              subLabel: item.description,
              toolType: item.toolType,
              type:
                item.nodeType ??
                (item.category === 'triggers' ? 'trigger' : 'action'),
            },
          }
        }
        return node
      })

      setNodes(updatedNodes)

      // Update selected node in store if it matches
      const updatedNode = updatedNodes.find((n) => n.id === nodeId)
      if (updatedNode && selectedNode?.id === nodeId) {
        selectNode(updatedNode)
      }
    } else if (branch) {
      // New branch: a new step beside the source's other next steps, joined by
      // the route the person set up; no existing route changes.
      const allNodes = getNodes()
      const sourceNode = allNodes.find((n) => n.id === branch.sourceId)
      if (sourceNode) {
        const siblings = getEdges()
          .filter((e) => e.source === sourceNode.id)
          .map((e) => allNodes.find((n) => n.id === e.target))
          .filter((n): n is NonNullable<typeof n> => !!n)
        const rightMost = siblings.reduce(
          (x, n) => Math.max(x, n.position.x),
          sourceNode.position.x,
        )
        const newNodeId = generateId()
        const newNode: Node = {
          data: {
            ...initialData,
            icon: item.icon,
            iconColor: item.iconColor,
            label: item.label,
            subLabel: item.description,
            toolType: item.toolType,
            type:
              item.nodeType ??
              (item.category === 'triggers' ? 'trigger' : 'action'),
          },
          id: newNodeId,
          position: {
            x: siblings.length ? rightMost + 320 : sourceNode.position.x,
            y: sourceNode.position.y + 250,
          },
          type: 'custom',
        }
        setNodes(allNodes.concat(newNode))
        setEdges((eds) =>
          eds.concat({
            data: branch.edgeData,
            id: generateId(),
            source: sourceNode.id,
            sourceHandle: siblings.length ? 's-right' : 's-bottom',
            target: newNodeId,
            targetHandle: siblings.length ? 't-left' : 't-top',
            type: 'custom',
          }),
        )
        useNewStepStore.getState().add(newNodeId)
        selectNode(newNode)
      }
    } else if (edgeId && position) {
      // Add new node on edge with Auto-Layout
      const edge = getEdge(edgeId)
      const allNodes = getNodes()
      const allEdges = getEdges() // Ensure we have latest edges for traversal

      if (edge) {
        const sourceNode = allNodes.find((n) => n.id === edge.source)
        const targetNode = allNodes.find((n) => n.id === edge.target)

        if (sourceNode && targetNode) {
          const GAP = 250 // Vertical spacing matches initial nodes (50 -> 300)

          const newNodeId = generateId()
          const newNode = {
            data: {
              ...initialData,
              icon: item.icon,
              iconColor: item.iconColor,
              label: item.label,
              subLabel: item.description,
              toolType: item.toolType,
              type:
                item.nodeType ??
                (item.category === 'triggers' ? 'trigger' : 'action'),
            },
            id: newNodeId,
            // Align X with source, Place Y at source Y + GAP
            position: {
              x: sourceNode.position.x,
              y: sourceNode.position.y + GAP,
            },
            type: 'custom',
          }

          // 1. Identify all downstream nodes starting from the current target
          // We need to shift these down to make room for the new node
          const downstreamNodeIds = new Set<string>()
          const queue = [edge.target]

          while (queue.length > 0) {
            const currentId = queue.shift()!
            if (!downstreamNodeIds.has(currentId)) {
              downstreamNodeIds.add(currentId)
              // Find all nodes connected to outgoing edges of currentId
              const outgoingEdges = allEdges.filter(
                (e) => e.source === currentId,
              )
              outgoingEdges.forEach((e) => {
                if (!downstreamNodeIds.has(e.target)) {
                  queue.push(e.target)
                }
              })
            }
          }

          // 2. Create updated nodes arrays
          const shiftedNodes = allNodes.map((n) => {
            if (downstreamNodeIds.has(n.id)) {
              return {
                ...n,
                position: {
                  ...n.position,
                  y: n.position.y + GAP, // Shift down by one gap unit
                },
              }
            }
            return n
          })

          const sourceHandle = 's-bottom'
          const targetHandle = 't-top'

          // The source keeps its route: same id (agent outcomes and rules
          // point at it) and the same button label, color and flags.
          const newEdges = [
            {
              ...edge,
              source: edge.source,
              sourceHandle: edge.sourceHandle ?? sourceHandle,
              target: newNodeId,
              targetHandle: targetHandle,
              type: 'custom',
            },
            {
              id: generateId(),
              source: newNodeId,
              sourceHandle: sourceHandle,
              target: edge.target,
              targetHandle: targetHandle,
              type: 'custom',
            },
          ]

          // Add new node to the shifted nodes
          setNodes(shiftedNodes.concat(newNode))
          setEdges((eds) => eds.filter((e) => e.id !== edgeId).concat(newEdges))

          // Select the new node; its panel opens with the "New step" card.
          useNewStepStore.getState().add(newNodeId)
          selectNode(newNode as any)
        }
      }
    }
    closeAddMenu()
  }

  // Measure once the menu is on screen, so it can be kept inside the canvas.
  const [, setMeasured] = useState(0)
  useLayoutEffect(() => {
    if (addMenu.isOpen) setMeasured((n) => n + 1)
  }, [addMenu.isOpen, position])

  if (!addMenu.isOpen || !position) return null

  const { x: flowX, y: flowY } = position
  const { x: viewX, y: viewY, zoom } = getViewport()

  const screenX = flowX * zoom + viewX
  const screenY = flowY * zoom + viewY

  // Smart Positioning: Best Fit Logic
  const PADDING = 20
  const DEFAULT_HEIGHT = 450
  const actualHeight = menuRef.current?.offsetHeight || DEFAULT_HEIGHT

  // The menu sits inside the canvas, so measure that box, not the window.
  const area = menuRef.current?.offsetParent as HTMLElement | null
  const areaWidth = area?.clientWidth ?? window.innerWidth
  const areaHeight = area?.clientHeight ?? window.innerHeight
  const MENU_WIDTH = 420
  const ASK_BAR_SPACE = 96 // keep clear of the Ask AI bar at the bottom
  const minLeft = PADDING + MENU_WIDTH / 2
  const maxLeft = Math.max(minLeft, areaWidth - PADDING - MENU_WIDTH / 2)
  const left = Math.min(Math.max(screenX, minLeft), maxLeft)

  // Calculate available space
  const spaceBelow = areaHeight - ASK_BAR_SPACE - screenY - PADDING
  const spaceAbove = screenY - PADDING

  let top: number
  let maxHeight: number
  let transformOrigin: string

  // Prefer placing below if it fits, or if there's more space below than above
  if (spaceBelow >= actualHeight || spaceBelow >= spaceAbove) {
    maxHeight = Math.min(
      Math.max(spaceBelow, 320),
      450,
      areaHeight - ASK_BAR_SPACE - PADDING * 2,
    )
    // Too little room below: slide the menu up so all of it stays visible.
    top = Math.max(
      PADDING,
      Math.min(screenY + PADDING, areaHeight - ASK_BAR_SPACE - maxHeight),
    )
    transformOrigin = 'top center'
  } else {
    maxHeight = Math.min(spaceAbove - PADDING, 450)
    top = Math.max(PADDING, screenY - PADDING - maxHeight)
    transformOrigin = 'bottom center'
  }

  const integrations: IntegrationItem[] = [
    // Apps
    {
      actions: ['New Email', 'New Label'],
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Send or receive emails',
      icon: 'logos:google-gmail',
      iconColor: '',
      label: 'Gmail',
      toolType: NODE_TOOL_TYPE.GMAIL,
      type: 'popular',
    },
    {
      actions: ['New Email'],
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Microsoft Outlook integration',
      icon: 'vscode-icons:file-type-outlook',
      iconColor: '',
      label: 'Outlook',
      toolType: NODE_TOOL_TYPE.OUTLOOK,
      type: 'popular',
    },
    {
      bgColor: 'bg-purple-2',
      category: 'apps',
      description: 'Save data in a table, SAP or QuickBooks',
      icon: 'lucide:database-zap',
      iconColor: '#8300e6',
      label: 'Data sync',
      toolType: NODE_TOOL_TYPE.DATA_SYNC,
      type: 'popular',
    },
    {
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Send channel messages',
      icon: 'logos:slack-icon',
      iconColor: '',
      label: 'Slack',
      toolType: NODE_TOOL_TYPE.SLACK,
      type: 'popular',
    },
    {
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Microsoft Teams integration',
      icon: 'logos:microsoft-teams',
      iconColor: '',
      label: 'Teams',
      toolType: NODE_TOOL_TYPE.TEAMS,
      type: 'popular',
    },

    // Agents
    {
      bgColor: 'bg-blue-2',
      category: 'agents',
      description: 'Extract text from images/PDFs',
      icon: 'lucide:scan-text',
      iconColor: '#2563eb',
      label: 'OCR Agent',
      toolType: NODE_TOOL_TYPE.OCR_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-green-2',
      category: 'agents',
      // Also called "AP Invoice" in the design: both names find it.
      description: 'AP Invoice · Accounts Payable automation',
      icon: 'lucide:receipt-text',
      iconColor: '#059669',
      label: 'AP Agent',
      toolType: NODE_TOOL_TYPE.AP_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-purple-2',
      category: 'agents',
      description: 'Classify & route documents or requests',
      icon: 'lucide:tags',
      iconColor: '#8b5cf6',
      label: 'Classification Agent',
      toolType: NODE_TOOL_TYPE.CLASSIFICATION_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-violet-2',
      category: 'agents',
      description: 'File Transfer Protocol',
      icon: 'lucide:server',
      iconColor: '#7c3aed',
      label: 'FTP Agent',
      toolType: NODE_TOOL_TYPE.FTP_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-yellow-2',
      category: 'agents',
      description: 'Verify identity & compliance documents',
      icon: 'lucide:shield-check',
      iconColor: '#d97706',
      label: 'KYC Agent',
      toolType: NODE_TOOL_TYPE.KYC_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-teal-50',
      category: 'agents',
      description: 'Automate requisitions & vendor POs',
      icon: 'lucide:shopping-bag',
      iconColor: '#0d9488',
      label: 'Procurement Agent',
      toolType: NODE_TOOL_TYPE.PROCUREMENT_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-indigo-2',
      category: 'agents',
      description: 'Generate PDF documents from a template',
      icon: 'lucide:file-text',
      iconColor: '#4f46e5',
      label: 'Document Generator',
      toolType: NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT,
      type: 'popular',
    },
    ...(agentAvailable
      ? [
          {
            bgColor: 'bg-violet-2',
            category: 'agents' as const,
            description: 'Run a published AI agent',
            icon: 'lucide:bot',
            iconColor: '#7c3aed',
            label: 'Agent',
            toolType: NODE_TOOL_TYPE.AGENT,
            type: 'popular' as const,
          },
        ]
      : []),
    {
      bgColor: 'bg-blue-2',
      category: 'agents',
      description: 'Qualify leads & prospect data',
      icon: 'lucide:user-check',
      iconColor: '#0284c7',
      label: 'Qualifier',
      toolType: NODE_TOOL_TYPE.QUALIFY_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-green-2',
      category: 'agents',
      description: 'Generate pricing & sales quotes',
      icon: 'lucide:calculator',
      iconColor: '#16a34a',
      label: 'Quote Estimator',
      toolType: NODE_TOOL_TYPE.QUOTE_AGENT,
      type: 'popular',
    },
    {
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Store or collect files from Google Drive',
      icon: 'logos:google-drive',
      iconColor: '',
      label: 'Google Drive',
      toolType: NODE_TOOL_TYPE.GOOGLE_DRIVE,
      type: 'popular',
    },
    {
      bgColor: 'bg-transparent',
      category: 'apps',
      description: 'Microsoft OneDrive integration',
      icon: 'logos:microsoft-onedrive',
      iconColor: '',
      label: 'OneDrive',
      toolType: NODE_TOOL_TYPE.ONEDRIVE,
      type: 'popular',
    },

    // Triggers
    {
      bgColor: 'bg-pink-2',
      category: 'triggers',
      description: 'Trigger manually by user',
      icon: 'lucide:user',
      iconColor: '#ec4899',
      label: 'Manual User',
      toolType: NODE_TOOL_TYPE.MANUAL_USER,
      type: 'highlight',
    },
    {
      bgColor: 'bg-orange-2',
      category: 'triggers',
      description: 'Check logic conditions',
      icon: 'lucide:split',
      iconColor: '#f97316',
      label: 'Condition',
      toolType: NODE_TOOL_TYPE.CONDITION,
      type: 'highlight',
    },
    {
      bgColor: 'bg-pink-2',
      category: 'triggers' as const,
      description: WORKFLOW_CONNECTOR_NODE.subLabel,
      icon: WORKFLOW_CONNECTOR_NODE.icon,
      iconColor: WORKFLOW_CONNECTOR_NODE.iconColor,
      label: 'Workflow Connector',
      nodeType: 'action' as const,
      toolType: NODE_TOOL_TYPE.WORKFLOW_CONNECTOR,
      type: 'highlight' as const,
    },
    {
      bgColor: 'bg-secondary-3',
      category: 'triggers',
      description: 'Mark this branch as complete',
      icon: 'lucide:party-popper',
      iconColor: 'var(--color-secondary-9)',
      label: 'End',
      nodeType: 'end',
      toolType: NODE_TOOL_TYPE.END,
      type: 'highlight',
    },
  ]

  // A step that usually comes next, by the kind of step it's added after.
  const afterNode = edgeId
    ? getNodes().find((n) => n.id === getEdge(edgeId)?.source)
    : branch
      ? getNodes().find((n) => n.id === branch.sourceId)
      : undefined
  const afterName = afterNode
    ? String(afterNode.data?.label || afterNode.data?.name || '')
    : ''
  const afterKind = afterNode
    ? getStepKind((afterNode.data || {}) as Record<string, unknown>)
    : null
  const suggestion: { toolType: NodeToolType; why: string } =
    (afterKind === 'start' || afterKind === 'email') && agentAvailable
      ? {
          toolType: NODE_TOOL_TYPE.AGENT,
          why: t`Let an AI agent read the request and its files first.`,
        }
      : afterKind === 'agent'
        ? {
            toolType: NODE_TOOL_TYPE.CONDITION,
            why: t`Send the request one way or another by the agent's answer.`,
          }
        : afterKind === 'human'
          ? {
              toolType: NODE_TOOL_TYPE.CONDITION,
              why: t`Send large amounts to a second approver.`,
            }
          : {
              toolType: NODE_TOOL_TYPE.MANUAL_USER,
              why: t`Have a person review the request and pick an action.`,
            }
  const suggestedItem = edgeId
    ? integrations.find((i) => i.toolType === suggestion.toolType)
    : undefined
  const suggestedLabel = suggestedItem?.label ?? ''

  const filteredIntegrations = integrations.filter((item) => {
    const query = search.toLowerCase()
    const matchesSearch =
      item.label.toLowerCase().includes(query) ||
      (item.toolType === NODE_TOOL_TYPE.AP_AGENT &&
        'ap invoice'.includes(query))
    const matchesTab = activeTab === 'explore' || item.category === activeTab
    return matchesSearch && matchesTab
  })

  const appsAndAgents = filteredIntegrations.filter(
    (i) =>
      (i.category === 'apps' || i.category === 'agents') &&
      activeTab === 'explore',
  )
  const triggerItems = filteredIntegrations.filter(
    (i) => i.category === 'triggers' && activeTab === 'explore',
  )

  return (
    <div
      className='animate-in fade-in zoom-in-95 flex w-[420px] flex-col overflow-hidden rounded-xl bg-surface font-sans shadow-2xl ring-1 ring-black/5 duration-200'
      ref={menuRef}
      style={{
        left,
        maxHeight,
        position: 'absolute',
        top: top,
        transform: 'translateX(-50%)',
        transformOrigin: transformOrigin,
        zIndex: 1000,
      }}
    >
      {pickingAgent ? (
        <div
          className='flex min-h-0 flex-col gap-2 p-4'
          data-testid='agent-picker'
        >
          <div className='flex items-center gap-2'>
            <button
              aria-label='Back'
              className='rounded-lg p-1 text-gray-10 hover:bg-gray-3'
              type='button'
              onClick={() => setPickingAgent(false)}
            >
              <Icon className='h-4 w-4' name='lucide:arrow-left' />
            </button>
            <span className='text-sm font-semibold text-gray-12'>
              Choose an agent
            </span>
          </div>
          <div className='min-h-0 flex-1 space-y-1 overflow-y-auto'>
            {publishedAgents.isLoading ? (
              <p className='p-2 text-sm text-gray-9'>Loading agents...</p>
            ) : null}
            {publishedAgents.isError ? (
              <p className='p-2 text-sm text-red-10'>
                Could not load the published agents.
              </p>
            ) : null}
            {!publishedAgents.isLoading &&
            !publishedAgents.isError &&
            (publishedAgents.data || []).length === 0 ? (
              <p className='p-2 text-sm text-gray-9'>
                No published agents yet.
              </p>
            ) : null}
            {(publishedAgents.data || []).map((agent) => (
              <button
                className='flex w-full flex-col items-start gap-0.5 rounded-xl p-2.5 text-left transition-all duration-200 hover:bg-primary-1 active:scale-[0.98]'
                key={agent.slug}
                type='button'
                onClick={() =>
                  handleItemSelect(
                    {
                      bgColor: 'bg-violet-2',
                      category: 'agents',
                      description:
                        agent.description || 'Run a published AI agent',
                      icon: 'lucide:bot',
                      iconColor: '#7c3aed',
                      label: agent.name,
                      toolType: NODE_TOOL_TYPE.AGENT,
                      type: 'popular',
                    },
                    {
                      agentNode: createAgentNode(
                        agent.slug,
                        agent.tabTitle
                          ? { tabTitle: agent.tabTitle }
                          : undefined,
                      ),
                    },
                  )
                }
              >
                <span className='text-sm font-medium text-gray-12'>
                  {agent.name}
                </span>
                {agent.description ? (
                  <span className='line-clamp-2 text-xs text-gray-9'>
                    {agent.description}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {afterName ? (
            <div className='shrink-0 px-4 pt-4'>
              <p className='text-13 font-semibold text-gray-13'>
                {t`Add a step after ${afterName}`}
              </p>
              <p className='text-12 text-gray-10'>
                {t`Rest the pointer on a type to see what it does.`}
              </p>
            </div>
          ) : null}
          {suggestedItem && !search ? (
            <div className='shrink-0 px-4 pt-3'>
              <button
                className='flex w-full items-start gap-2.5 rounded-xl border border-primary-4 bg-primary-1 p-2.5 text-left transition-colors duration-150 hover:border-primary-7 active:scale-[0.99]'
                type='button'
                onClick={() => handleItemSelect(suggestedItem)}
              >
                <Icon
                  className='mt-0.5 size-4 shrink-0 text-primary-9'
                  name='lucide:lightbulb'
                />
                <span className='flex flex-col gap-0.5'>
                  <span className='text-12 font-semibold text-primary-11'>
                    {t`Suggested: ${suggestedLabel}`}
                  </span>
                  <span className='text-12 text-gray-10'>{suggestion.why}</span>
                </span>
              </button>
            </div>
          ) : null}
          {/* Search Header */}
          <div className='shrink-0 p-4 pb-2'>
            <div className='relative'>
              <Input
                className='w-full'
                placeholder='Search apps, tools, or logic...'
                value={search}
                leftSection={
                  <Icon
                    className='h-4.5 w-4.5 text-gray-8'
                    name='lucide:search'
                  />
                }
                onChange={(val) => setSearch(val)}
              />
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className='no-scrollbar flex shrink-0 items-center gap-2 overflow-x-auto px-4 py-2'>
            {[
              { icon: 'lucide:layout-grid', id: 'explore', label: 'All' },
              { icon: 'lucide:puzzle', id: 'apps', label: 'Apps' },
              { icon: 'lucide:bot', id: 'agents', label: 'Agents' },
              { icon: 'lucide:zap', id: 'triggers', label: 'Triggers' },
            ].map((tab) => (
              <button
                key={tab.id}
                className={`group flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium transition-all duration-200 ${
                  activeTab === tab.id
                    ? 'bg-primary-3 text-primary-9'
                    : 'text-gray-10 hover:bg-primary-1 hover:text-primary-9'
                }`}
                onClick={() => setActiveTab(tab.id as TabType)}
              >
                {/* Icon - keeping it as requested "Mainly icon with text" */}
                <Icon
                  name={tab.icon}
                  className={`h-4 w-4 transition-colors ${
                    activeTab === tab.id
                      ? 'text-primary-9'
                      : 'text-gray-9 group-hover:text-primary-9'
                  }`}
                />
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {/* Content View */}
          <div className='min-h-0 flex-1 overflow-y-auto p-4' ref={listRef}>
            {activeTab === 'explore' && !search ? (
              <div className='grid grid-cols-2 gap-8'>
                {/* Integrations Column */}
                <div className='flex flex-col gap-2'>
                  <h3 className='mb-2 flex items-center gap-1.5 pl-2 text-xs font-semibold tracking-wider text-gray-8 uppercase'>
                    <Icon
                      className='text-gray-8/70'
                      height={12}
                      name='lucide:layout-grid'
                      width={12}
                    />
                    Integrations
                  </h3>
                  {appsAndAgents.map((item, i) => (
                    <button
                      className='group flex items-center gap-3 rounded-xl p-2.5 text-left transition-all duration-200 hover:bg-primary-1 active:scale-[0.98]'
                      key={i}
                      title={item.description}
                      onClick={() => handleItemSelect(item)}
                    >
                      <div
                        className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${item.bgColor === 'bg-transparent' ? '' : item.bgColor}`}
                      >
                        <Icon
                          name={item.icon}
                          style={{ color: item.iconColor }}
                          className={
                            item.bgColor === 'bg-transparent'
                              ? 'h-5 w-5'
                              : 'h-4 w-4'
                          }
                        />
                      </div>
                      <span className='text-sm font-medium break-words whitespace-normal text-gray-11 group-hover:text-primary-9'>
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>

                {/* Triggers Column */}
                <div className='flex flex-col gap-2'>
                  <h3 className='mb-2 flex items-center gap-1.5 pl-2 text-xs font-semibold tracking-wider text-gray-8 uppercase'>
                    <Icon
                      className='text-gray-8/70'
                      height={12}
                      name='lucide:zap'
                      width={12}
                    />
                    Triggers
                  </h3>
                  {triggerItems.map((item, i) => (
                    <button
                      className='group flex items-center gap-3 rounded-xl p-2.5 text-left transition-all duration-200 hover:bg-primary-1 active:scale-[0.98]'
                      key={i}
                      title={item.description}
                      onClick={() => handleItemSelect(item)}
                    >
                      <div
                        className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${item.bgColor}`}
                      >
                        <Icon
                          className='h-4 w-4'
                          name={item.icon}
                          style={{ color: item.iconColor }}
                        />
                      </div>
                      <span className='text-sm font-medium break-words whitespace-normal text-gray-11 group-hover:text-primary-9'>
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              // 2-Column Grid View for Search or Specific Tabs (Matching All tab list style)
              <div className='grid grid-cols-2 gap-x-6 gap-y-2'>
                {filteredIntegrations.map((item, i) => (
                  <button
                    className='group flex items-center gap-3 rounded-xl p-2.5 text-left transition-all duration-200 hover:bg-primary-1 active:scale-[0.98]'
                    key={i}
                    title={item.description}
                    onClick={() => handleItemSelect(item)}
                  >
                    <div
                      className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${item.bgColor === 'bg-transparent' ? '' : item.bgColor}`}
                    >
                      <Icon
                        name={item.icon}
                        style={{ color: item.iconColor }}
                        className={
                          item.bgColor === 'bg-transparent'
                            ? 'h-5 w-5'
                            : 'h-4 w-4'
                        }
                      />
                    </div>
                    <span className='text-sm font-medium break-words whitespace-normal text-gray-11 group-hover:text-primary-9'>
                      {item.label}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export default AddNodeMenu

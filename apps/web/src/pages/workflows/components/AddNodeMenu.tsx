import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useReactFlow } from '@xyflow/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/base/icon/Icon'
import Input from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import {
  useAgentNodeAvailable,
  usePublishedAgents,
} from '../hooks/useAgentBuilder'
import useAskAiStore from '../stores/useAskAiStore'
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
  /** A published Agent Builder agent: picking it adds an Agent step that runs it. */
  agent?: { slug: string; tabTitle?: string }
  nodeType?: 'action' | 'end' | 'trigger'
}

type TabType = 'explore' | 'apps' | 'agents' | 'triggers'

/** The suggestion card's "AI agent": opens the published-agent picker. */
const GENERIC_AGENT_ITEM: IntegrationItem = {
  bgColor: 'bg-violet-2',
  category: 'agents',
  description: 'Run a published AI agent',
  icon: 'lucide:bot',
  iconColor: '#7c3aed',
  label: 'Agent',
  toolType: NODE_TOOL_TYPE.AGENT,
  type: 'popular',
}

const AddNodeMenu = () => {
  const { addMenu, closeAddMenu, selectedNode, selectNode } = useWorkflowStore(
    (state) => state,
  )
  const { position } = addMenu
  const { getEdge, getEdges, getNodes, getViewport, setEdges, setNodes } =
    useReactFlow()
  const menuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Stays inside the canvas; the menu is placed from this anchor's canvas box.
  const anchorRef = useRef<HTMLSpanElement>(null)
  const MENU_WIDTH = 420
  // The Ask AI bar collapses when this menu opens: place again once it has.
  const askBarView = useAskAiStore((s) => s.view)
  // Drawn next to the Ask AI bar (same layer box) and under it: the bar stays on top.
  const [layer, setLayer] = useState<HTMLElement | null>(null)

  const [search, setSearch] = useState('')
  // Search starts as an icon beside the suggestion; clicking it opens the box.
  const [searchOpen, setSearchOpen] = useState(false)
  useEffect(() => {
    if (!addMenu.isOpen) setSearchOpen(false)
  }, [addMenu.isOpen])
  const [activeTab, setActiveTab] = useState<TabType>('explore')
  const [pickingAgent, setPickingAgent] = useState(false)
  const agentAvailable = useAgentNodeAvailable()
  // The Agents tab lists the tenant's published agents, so load them while the menu is open.
  const publishedAgents = usePublishedAgents(agentAvailable && addMenu.isOpen)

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
    given: Record<string, unknown> = {},
  ) => {
    // A published agent from the Agents tab runs that agent.
    const extra: Record<string, unknown> =
      rawItem.agent && !given.agentNode
        ? {
            ...given,
            agentNode: createAgentNode(
              rawItem.agent.slug,
              rawItem.agent.tabTitle
                ? { tabTitle: rawItem.agent.tabTitle }
                : undefined,
            ),
          }
        : given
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

          // 2. Shift the next steps down so the target ends a full gap below the
          // new step, even when it sat close under (or beside) the source.
          const shift = Math.max(
            GAP,
            newNode.position.y + GAP - targetNode.position.y,
          )
          // A return route (e.g. "send back") loops to earlier steps: those, and
          // the source itself, stay where they are; only steps below it move.
          const shiftedNodes = allNodes.map((n) => {
            if (
              downstreamNodeIds.has(n.id) &&
              n.id !== sourceNode.id &&
              n.position.y > sourceNode.position.y
            ) {
              return {
                ...n,
                position: { ...n.position, y: n.position.y + shift },
              }
            }
            return n
          })
          // 3. Never on top of another step: move right until the spot is free.
          const box = (n: Node) => ({
            h: n.measured?.height ?? n.height ?? 100,
            w: n.measured?.width ?? n.width ?? 300,
            x: n.position.x,
            y: n.position.y,
          })
          const overlaps = (x: number, y: number) =>
            shiftedNodes.some((n) => {
              const b = box(n)
              return (
                x < b.x + b.w + 40 &&
                x + 300 + 40 > b.x &&
                y < b.y + b.h + 40 &&
                y + 100 + 40 > b.y
              )
            })
          for (
            let i = 0;
            i < 20 && overlaps(newNode.position.x, newNode.position.y);
            i++
          ) {
            newNode.position.x += 340
          }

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
    setLayer(
      (anchorRef.current?.offsetParent?.parentElement as HTMLElement) ??
        document.body,
    )
  }, [addMenu.isOpen, position, askBarView])

  if (!addMenu.isOpen || !position)
    return (
      <span
        className='pointer-events-none absolute top-0 left-0 size-0'
        ref={anchorRef}
      />
    )

  const { x: flowX, y: flowY } = position
  const { x: viewX, y: viewY, zoom } = getViewport()

  const screenX = flowX * zoom + viewX
  const screenY = flowY * zoom + viewY

  // Smart Positioning: Best Fit Logic
  const PADDING = 20
  const DEFAULT_HEIGHT = 450
  const actualHeight = menuRef.current?.offsetHeight || DEFAULT_HEIGHT

  // Placed within the canvas box (the anchor's), not the window.
  const area = anchorRef.current?.offsetParent as HTMLElement | null
  const areaRect = area?.getBoundingClientRect()
  const areaWidth = area?.clientWidth ?? window.innerWidth
  const areaHeight = area?.clientHeight ?? window.innerHeight
  // Keep clear of the Ask AI bar: its real height (it grows with answers).
  const askBar =
    area?.parentElement?.querySelector<HTMLElement>('[data-ask-ai-bar]')
  const askBarTop =
    askBar && areaRect
      ? askBar.getBoundingClientRect().top - areaRect.top
      : areaHeight
  const ASK_BAR_SPACE = Math.max(PADDING, areaHeight - askBarTop + 8)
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
    // FTP uploads to an SFTP connection, so it sits with the other apps.
    {
      bgColor: 'bg-violet-2',
      category: 'apps',
      description: 'Upload files to an SFTP server',
      icon: 'lucide:server',
      iconColor: '#7c3aed',
      label: 'FTP',
      toolType: NODE_TOOL_TYPE.FTP_AGENT,
      type: 'popular',
    },

    // Agents: only the tenant's published Agent Builder agents. Steps that
    // already use a built-in agent type keep working; they just can't be added.
    ...(agentAvailable ? publishedAgents.data || [] : []).map(
      (agent): IntegrationItem => ({
        agent: { slug: agent.slug, tabTitle: agent.tabTitle },
        bgColor: 'bg-violet-2',
        category: 'agents',
        description: agent.description || 'Run a published AI agent',
        icon: 'lucide:bot',
        iconColor: '#7c3aed',
        label: agent.name,
        toolType: NODE_TOOL_TYPE.AGENT,
        type: 'popular',
      }),
    ),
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
  // "An AI agent" is suggested as a choice of agent (the picker), not one agent.
  const suggestedItem = !edgeId
    ? undefined
    : suggestion.toolType === NODE_TOOL_TYPE.AGENT
      ? (publishedAgents.data || []).length
        ? GENERIC_AGENT_ITEM
        : undefined
      : integrations.find((i) => i.toolType === suggestion.toolType)
  const suggestedLabel = suggestedItem?.label ?? ''

  const filteredIntegrations = integrations.filter((item) => {
    const query = search.toLowerCase()
    const matchesSearch = item.label.toLowerCase().includes(query)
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
    <>
      <span
        className='pointer-events-none absolute top-0 left-0 size-0'
        ref={anchorRef}
      />
      {createPortal(
        <div
          className='animate-in fade-in zoom-in-95 flex flex-col overflow-hidden rounded-xl bg-surface font-sans shadow-2xl ring-1 ring-black/5 duration-200'
          ref={menuRef}
          style={{
            left: (areaRect?.left ?? 0) + left - MENU_WIDTH / 2,
            maxHeight,
            position: 'fixed',
            top: (areaRect?.top ?? 0) + top,
            transformOrigin: transformOrigin,
            width: MENU_WIDTH,
            zIndex: 15,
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
              {/* Title and close */}
              <div className='flex shrink-0 items-center gap-2 pt-3 pr-2 pl-4'>
                <p className='min-w-0 flex-1 truncate text-13 font-semibold text-gray-13'>
                  {afterName ? t`Add a step after ${afterName}` : t`Add a step`}
                </p>
                <button
                  aria-label={t`Close`}
                  className='flex size-7 shrink-0 items-center justify-center rounded-lg text-gray-9 transition-colors duration-150 hover:bg-gray-3 hover:text-gray-12 active:scale-95'
                  title={t`Close`}
                  type='button'
                  onClick={closeAddMenu}
                >
                  <Icon className='size-4' name='lucide:x' />
                </button>
              </div>
              {/* Suggestion in full with search as an icon; opening search shrinks the suggestion to its icon. */}
              <div className='flex shrink-0 items-center gap-2 px-4 pt-2 pb-1'>
                {suggestedItem && !search ? (
                  <button
                    aria-label={t`Suggested: ${suggestedLabel}`}
                    type='button'
                    className={cn(
                      'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-primary-4 bg-primary-1 text-12 text-primary-11 transition-all duration-200 hover:border-primary-7 hover:bg-primary-2 active:scale-[0.98]',
                      searchOpen
                        ? 'w-9 justify-center'
                        : 'min-w-0 flex-1 px-2.5',
                    )}
                    title={
                      searchOpen
                        ? t`Suggested: ${suggestedLabel}. ${suggestion.why}`
                        : suggestion.why
                    }
                    onClick={() => handleItemSelect(suggestedItem)}
                  >
                    <Icon
                      className='size-3.5 shrink-0 text-primary-9'
                      name='lucide:lightbulb'
                    />
                    {!searchOpen && (
                      <span className='animate-in fade-in flex min-w-0 items-baseline gap-1.5 duration-200'>
                        <span className='shrink-0 font-semibold'>
                          {t`Suggested: ${suggestedLabel}`}
                        </span>
                        <span className='truncate text-gray-10'>
                          {suggestion.why}
                        </span>
                      </span>
                    )}
                  </button>
                ) : null}
                {searchOpen || !suggestedItem || search ? (
                  <div className='animate-in fade-in slide-in-from-right-2 min-w-0 flex-1 duration-200'>
                    <Input
                      autoFocus={searchOpen}
                      className='w-full'
                      placeholder={t`Search apps, tools, or logic...`}
                      value={search}
                      leftSection={
                        <Icon
                          className='h-4.5 w-4.5 text-gray-8'
                          name='lucide:search'
                        />
                      }
                      onBlur={() => {
                        if (!search) setSearchOpen(false)
                      }}
                      onChange={(val) => setSearch(val)}
                    />
                  </div>
                ) : (
                  <button
                    aria-label={t`Search`}
                    className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-gray-4 bg-surface text-gray-10 transition-colors duration-150 hover:border-primary-7 hover:text-primary-9 active:scale-95'
                    title={t`Search apps, tools, or logic`}
                    type='button'
                    onClick={() => setSearchOpen(true)}
                  >
                    <Icon className='size-4' name='lucide:search' />
                  </button>
                )}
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
                    {activeTab === 'agents' &&
                    !filteredIntegrations.length &&
                    !search ? (
                      <p
                        className='col-span-2 p-2 text-sm text-gray-9'
                        data-testid='agents-tab-empty'
                      >
                        {!agentAvailable
                          ? t`The Agent Builder is not turned on for this company.`
                          : publishedAgents.isLoading
                            ? t`Loading agents...`
                            : publishedAgents.isError
                              ? t`Could not load the published agents.`
                              : t`No published agents yet. Publish one in the Agent Builder to add it here.`}
                      </p>
                    ) : null}
                  </div>
                )}
              </div>
            </>
          )}
        </div>,
        layer ?? document.body,
      )}
    </>
  )
}

export default AddNodeMenu

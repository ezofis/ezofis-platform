import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useParams } from '@tanstack/react-router'
import {
  addEdge,
  Background,
  BackgroundVariant,
  type Connection,
  Controls,
  type Edge,
  type Node,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getWorkflowQueryOptions } from '@/api/workflow/queries'
import LargerScreenNotice from '@/components/common/LargerScreenNotice'
import {
  clearMailIntakeDone,
  consumeMailIntakeCallback,
  consumeWatchFoxReturn,
  MAIL_INTAKE_DONE_EVENT,
  type MailIntakeDone,
  peekAnyMailIntakeDone,
} from '@/lib/mailIntakeReturn'
import useBuildWithCodeStore from '../stores/useBuildWithCodeStore'
import useWorkflowStore from '../stores/useWorkflowStore'
import { ASK_AI_ENABLED } from '../utils/askAi'
import { BUILD_WITH_CODE_ENABLED } from '../utils/buildWithCode'
import { generateId } from '../utils/generateId'
import { getNodeToolType, NODE_TOOL_TYPE } from '../utils/nodeToolTypes'
import { workflowSnapshot } from '../utils/workflowSnapshot'
import AddNodeMenu from './AddNodeMenu'
import AskAiBar from './ask-ai/AskAiBar'
import BuildWithCodePanel from './build-with-code/BuildWithCodePanel'
import CustomEdge from './edges/CustomEdge'
import BuilderHeader from './header/BuilderHeader'
import CustomNode from './nodes/CustomNode'
import PropertiesPanel from './PropertiesPanel'
import MailIntakeReturnFlow from './settings/MailIntakeReturnFlow'
import { WorkflowSettings } from './WorkflowSettings'

const computeEdgeHandles = (
  edges: Edge[],
  nodes: Node[],
): { changed: boolean; edges: Edge[] } => {
  let changed = false
  const updatedEdges = edges.map((edge) => {
    const sourceNode = nodes.find((n) => n.id === edge.source)
    const targetNode = nodes.find((n) => n.id === edge.target)

    if (!sourceNode || !targetNode) return edge

    const dx = targetNode.position.x - sourceNode.position.x
    const dy = targetNode.position.y - sourceNode.position.y

    const isHorizontal = Math.abs(dx) > Math.abs(dy) + 100
    let sourceHandle = ''
    let targetHandle = ''

    if (isHorizontal) {
      sourceHandle = dx > 0 ? 's-right' : 's-left'
      targetHandle = dx > 0 ? 't-left' : 't-right'
    } else {
      sourceHandle = dy > 0 ? 's-bottom' : 's-top'
      targetHandle = dy > 0 ? 't-top' : 't-bottom'
    }

    if (
      sourceHandle !== edge.sourceHandle ||
      targetHandle !== edge.targetHandle
    ) {
      changed = true
      return { ...edge, sourceHandle, targetHandle }
    }
    return edge
  })

  return { changed, edges: updatedEdges }
}

const nodeTypes = {
  custom: CustomNode,
}

const edgeTypes = {
  custom: CustomEdge,
}

// Stable reference: an inline object is re-sent to React Flow's store on every
// render and clobbers the options of a fitView() call still in flight.
const fitViewOptions = { padding: 0.2 }

const initialTriggerId = generateId()
const initialEndId = generateId()

const initialNodes: Node[] = [
  {
    data: {
      icon: 'lucide:user',
      iconColor: '#ec4899',
      label: 'Start',
      subLabel: 'Trigger manually by user',
      toolType: 'manual_user',
      type: 'trigger',
      warning: true,
    },
    id: initialTriggerId,
    position: { x: 400, y: 50 },
    type: 'custom',
  },
  {
    data: {
      icon: 'lucide:party-popper',
      iconColor: 'var(--color-secondary-9)',
      label: 'Workflow Success',
      subLabel: 'Automated Process End',
      toolType: 'end',
      type: 'end',
      warning: true,
    },
    id: initialEndId,
    position: { x: 400, y: 300 },
    type: 'custom',
  },
]
const initialEdges: Edge[] = [
  {
    id: generateId(),
    source: initialTriggerId,
    target: initialEndId,
    type: 'custom',
  },
]

const WorkflowBuilderCanvas = ({ workflowId }: { workflowId: string }) => {
  const isNew = workflowId === 'new'
  const preloaded = isNew ? useWorkflowStore.getState() : null
  const hasPreloadedGraph = Boolean(
    preloaded?.loadedNodes?.length && preloaded.loadedEdges,
  )

  const { data } = useQuery({
    ...getWorkflowQueryOptions(workflowId),
    enabled: !isNew,
  })

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(
    hasPreloadedGraph ? preloaded!.loadedNodes! : isNew ? initialNodes : [],
  )
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    hasPreloadedGraph ? preloaded!.loadedEdges! : isNew ? initialEdges : [],
  )
  const [contextMenu, setContextMenu] = useState<{
    id: string
    left: number
    top: number
    type: 'node' | 'edge'
  } | null>(null)

  const {
    closePanel,
    isPanelOpen,
    loadedEdges,
    loadedNodes,
    loadLegacyWorkflow,
    resetWorkflow,
    selectedEdge,
    selectEdge,
    selectedNode,
    selectNode,
  } = useWorkflowStore((state) => state)
  const isBuildWithCodeOpen = useBuildWithCodeStore((s) => s.isOpen)
  const isSettingsOpen = useWorkflowStore((s) => s.isSettingsOpen)

  // Existing workflows reset then load from the API. New workflows keep
  // whatever the AI / manual create flow already put in the store — resetting
  // here was wiping the generated name and description.
  useEffect(() => {
    if (isNew) {
      const { loadedEdges, loadedNodes } = useWorkflowStore.getState()
      if (loadedNodes?.length && loadedEdges) {
        setNodes(loadedNodes)
        setEdges(loadedEdges)
      } else {
        setNodes(initialNodes)
        setEdges(initialEdges)
      }
      return
    }

    resetWorkflow()
    return () => {
      resetWorkflow()
    }
  }, [isNew, resetWorkflow, setNodes, setEdges])

  // Load from database
  useEffect(() => {
    const flowJsonStr = data?.workflowJson || data?.flowJson
    if (flowJsonStr && !isNew) {
      try {
        const json =
          typeof flowJsonStr === 'string'
            ? JSON.parse(flowJsonStr)
            : flowJsonStr
        loadLegacyWorkflow(json, data)
      } catch (e) {
        console.error('Failed to parse workflow json', e)
      }
    }
  }, [data, loadLegacyWorkflow, isNew])

  const { fitView, getEdges, getNodes } = useReactFlow()

  useEffect(() => {
    if (loadedNodes && loadedEdges) {
      setNodes(loadedNodes)
      setEdges(loadedEdges)
      // Wait for nodes to render before fitting the viewport to show all nodes
      const timer = setTimeout(() => {
        fitView({ duration: 400, maxZoom: 1.0, padding: 0.2 })
      }, 100)
      return () => clearTimeout(timer)
    }
  }, [loadedNodes, loadedEdges, setNodes, setEdges, fitView])

  // What the workflow was when opened: back asks to save only when it changed since then (or since the last save).
  const baselineTaken = useRef(false)
  useEffect(() => {
    baselineTaken.current = false
    useWorkflowStore.getState().setSavedSnapshot(null)
  }, [workflowId])
  const graphLoaded = isNew || Boolean(loadedNodes && loadedEdges)
  useEffect(() => {
    if (baselineTaken.current || !graphLoaded || nodes.length === 0) return
    // Wait until the canvas settles (edge handles, fit view) so its own adjustments do not count as edits.
    const timer = window.setTimeout(() => {
      if (baselineTaken.current) return
      baselineTaken.current = true
      // A new workflow that arrived filled in (AI / create flow) is not saved anywhere yet: it counts as changed from the start.
      useWorkflowStore
        .getState()
        .setSavedSnapshot(
          isNew && hasPreloadedGraph
            ? ''
            : workflowSnapshot(getNodes(), getEdges()),
        )
    }, 600)
    return () => window.clearTimeout(timer)
  }, [getEdges, getNodes, graphLoaded, hasPreloadedGraph, isNew, nodes])

  // Back from a Gmail / Outlook sign-in (Email watch): the popup shows at once (read before anything
  // loads); when it has finished connecting, open that trigger node's settings behind it.
  const [mailIntakeReturn, setMailIntakeReturn] = useState(() => {
    consumeMailIntakeCallback()
    const done = peekAnyMailIntakeDone()
    // Already shown before this refresh: forget it rather than show the popup again.
    if (done?.shown) {
      clearMailIntakeDone()
      return null
    }
    return done
  })
  // The same popup for a sign-in that finished in its own window while the builder stayed open.
  useEffect(() => {
    const onDone = () => setMailIntakeReturn(peekAnyMailIntakeDone())
    window.addEventListener(MAIL_INTAKE_DONE_EVENT, onDone)
    return () => window.removeEventListener(MAIL_INTAKE_DONE_EVENT, onDone)
  }, [])
  const [mailIntakeFinished, setMailIntakeFinished] =
    useState<MailIntakeDone | null>(null)
  // Back from the WatchFox sign-in (its own tab): open the trigger node's settings as well.
  const [watchFoxReturn] = useState(() => consumeWatchFoxReturn())
  const reopenedAfterSignIn = useRef(false)
  useEffect(() => {
    if (reopenedAfterSignIn.current || !loadedNodes?.length) return
    const done = mailIntakeFinished
    if (!done && !watchFoxReturn) return
    const isMailTrigger = (node: Node) => {
      const toolType = getNodeToolType(node.data)
      return (
        toolType === NODE_TOOL_TYPE.GMAIL || toolType === NODE_TOOL_TYPE.OUTLOOK
      )
    }
    const node =
      loadedNodes.find((item) => item.id === done?.nodeId) ??
      loadedNodes.find(isMailTrigger)
    if (!node) return
    reopenedAfterSignIn.current = true
    selectNode(node)
  }, [loadedNodes, mailIntakeFinished, selectNode, watchFoxReturn])

  useEffect(() => {
    setNodes((nds) =>
      nds.map((node) => ({
        ...node,
        selected: node.id === selectedNode?.id,
      })),
    )
  }, [selectedNode, setNodes])

  // The block whose settings are open was deleted (its own trash button, the Delete key, the menu, ...):
  // close the panel instead of leaving the settings of a block that no longer exists.
  const seenSelectedId = useRef<null | string>(null)
  useEffect(() => {
    if (!selectedNode) {
      seenSelectedId.current = null
      return
    }
    if (nodes.some((node) => node.id === selectedNode.id)) {
      seenSelectedId.current = selectedNode.id
      return
    }
    if (seenSelectedId.current === selectedNode.id) {
      seenSelectedId.current = null
      selectNode(null)
    }
  }, [nodes, selectedNode, selectNode])

  // Dynamic Edge Handle Logic: Snap to best face based on relative position
  useEffect(() => {
    setEdges((eds) => {
      const { changed, edges: newEdges } = computeEdgeHandles(eds, nodes)
      return changed ? newEdges : eds
    })
  }, [nodes, edges, setEdges])

  const { isRunningTest, stopTestRun, setActiveEdge, setActiveNode } =
    useWorkflowStore((state) => state)

  useEffect(() => {
    if (!isRunningTest) return

    let mounted = true
    const sequence = async () => {
      const startNode = nodes.find((n) => n.data.type === 'trigger') ?? nodes[0]
      if (!startNode) return

      let currentNodeId = startNode.id

      while (mounted && currentNodeId) {
        setActiveNode(currentNodeId)
        await new Promise((r) => setTimeout(r, 800))
        if (!mounted) break

        const outgoingEdge = edges.find((e) => e.source === currentNodeId)

        if (outgoingEdge) {
          setActiveNode(null)
          setActiveEdge(outgoingEdge.id)
          await new Promise((r) => setTimeout(r, 1000))
          if (!mounted) break
          setActiveEdge(null)
          currentNodeId = outgoingEdge.target
        } else {
          setActiveNode(currentNodeId)
          await new Promise((r) => setTimeout(r, 800))
          setActiveNode(null)
          currentNodeId = ''
        }

        if (!outgoingEdge) {
          setActiveNode(null)
          break
        }
      }

      if (mounted) stopTestRun()
    }

    sequence()

    return () => {
      mounted = false
      stopTestRun()
    }
  }, [isRunningTest, nodes, edges, stopTestRun, setActiveEdge, setActiveNode])

  const onConnect = useCallback(
    (params: Connection) =>
      setEdges((eds) =>
        addEdge({ ...params, id: generateId(), type: 'custom' }, eds),
      ),
    [setEdges],
  )

  const onNodeClick = (_: React.MouseEvent, node: Node) => {
    selectNode(node)
    setContextMenu(null)
  }

  const onEdgeClick = (_: React.MouseEvent, edge: Edge) => {
    selectEdge(edge)
    setContextMenu(null)
  }

  const onPaneClick = () => {
    selectNode(null)
    setContextMenu(null)
  }

  const onEdgeContextMenu = useCallback(
    (event: React.MouseEvent, edge: Edge) => {
      event.preventDefault()
      setContextMenu({
        id: edge.id,
        left: event.clientX,
        top: event.clientY,
        type: 'edge',
      })
    },
    [],
  )

  const onNodeContextMenu = useCallback(
    (event: React.MouseEvent, node: Node) => {
      event.preventDefault()
      setContextMenu({
        id: node.id,
        left: event.clientX,
        top: event.clientY,
        type: 'node',
      })
    },
    [],
  )

  const deleteItem = useCallback(() => {
    if (contextMenu) {
      if (contextMenu.type === 'edge') {
        setEdges((edges) => edges.filter((edge) => edge.id !== contextMenu.id))
      } else if (contextMenu.type === 'node') {
        const nodeToDelete = nodes.find((n) => n.id === contextMenu.id)
        if (
          nodeToDelete &&
          (nodeToDelete.data.type === 'trigger' ||
            nodeToDelete.data.label === 'Workflow Success')
        ) {
          setContextMenu(null)
          return
        }
        setNodes((nodes) => nodes.filter((node) => node.id !== contextMenu.id))
        if (selectedNode?.id === contextMenu.id) {
          selectNode(null)
        }
      }
      setContextMenu(null)
    }
  }, [contextMenu, setEdges, setNodes, selectedNode, selectNode, nodes])

  // The builder's spec colours apply to everything on the page, popovers too.
  useEffect(() => {
    document.body.classList.add('wf-theme')
    return () => document.body.classList.remove('wf-theme')
  }, [])

  // Opening a step (or workflow settings) takes the right-hand panel back.
  useEffect(() => {
    if (isPanelOpen || isSettingsOpen) useBuildWithCodeStore.getState().close()
  }, [isPanelOpen, isSettingsOpen])

  // The step whose settings are open (a step just added included) is moved
  // into view: the panel narrows the canvas and can leave it off-screen.
  const canvasRef = useRef<HTMLDivElement>(null)
  const { getInternalNode, getViewport, setCenter } = useReactFlow()
  const openNodeId = isPanelOpen ? selectedNode?.id : undefined
  useEffect(() => {
    if (!openNodeId) return
    // After the panel has taken its width and the new step has its place.
    const timer = window.setTimeout(() => {
      const canvas = canvasRef.current
      const node = getInternalNode(openNodeId)
      if (!canvas || !node) return
      const { x: vx, y: vy, zoom } = getViewport()
      const { x, y } = node.internals.positionAbsolute
      const w = node.measured.width ?? 0
      const h = node.measured.height ?? 0
      const MARGIN = 40
      // The Ask AI bar covers the bottom of the canvas.
      const askBar =
        canvas.parentElement?.querySelector<HTMLElement>('[data-ask-ai-bar]')
      const canvasTop = canvas.getBoundingClientRect().top
      const bottom = askBar
        ? askBar.getBoundingClientRect().top - canvasTop
        : canvas.clientHeight
      const left = x * zoom + vx
      const top = y * zoom + vy
      const inView =
        left >= MARGIN &&
        top >= MARGIN &&
        left + w * zoom <= canvas.clientWidth - MARGIN &&
        top + h * zoom <= bottom - MARGIN
      if (inView) return
      // Centred in the part of the canvas the Ask AI bar leaves free.
      const shift = (canvas.clientHeight - bottom) / 2 / zoom
      setCenter(x + w / 2, y + h / 2 + shift, { duration: 400, zoom })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [openNodeId, getInternalNode, getViewport, setCenter])

  return (
    <div className='flex h-screen w-full flex-col overflow-hidden bg-wf-canvas'>
      <BuilderHeader />
      <div className='flex flex-1 overflow-hidden'>
        <div className='relative h-full min-w-0 flex-1' ref={canvasRef}>
          {!isPanelOpen && <CanvasHint />}
          <ReactFlow
            className='bg-transparent'
            deleteKeyCode={['Backspace', 'Delete']}
            edges={edges}
            edgeTypes={edgeTypes}
            fitViewOptions={fitViewOptions}
            maxZoom={0.75}
            minZoom={0.25}
            nodes={nodes}
            nodeTypes={nodeTypes}
            panOnScroll={true}
            proOptions={{ hideAttribution: true }}
            zoomOnScroll={false}
            fitView
            defaultEdgeOptions={{
              type: 'custom',
            }}
            onConnect={onConnect}
            onEdgeClick={onEdgeClick}
            onEdgeContextMenu={onEdgeContextMenu}
            onEdgesChange={onEdgesChange}
            onNodeClick={onNodeClick}
            onNodeContextMenu={onNodeContextMenu}
            onNodesChange={onNodesChange}
            onPaneClick={onPaneClick}
          >
            <Background
              color='var(--color-wf-input)'
              gap={20}
              size={1.6}
              variant={BackgroundVariant.Dots}
            />
            <Controls
              className='overflow-hidden !rounded-xl !border !border-gray-3 !bg-surface !shadow-xs'
              position='bottom-left'
            />
            <AddNodeMenu />
            {contextMenu && (
              <div
                className='fixed z-[1000] min-w-[150px] overflow-hidden rounded-lg border border-gray-4 bg-surface p-1 shadow-lg'
                style={{
                  left: contextMenu.left,
                  top: contextMenu.top,
                }}
              >
                {(contextMenu.type !== 'node' ||
                  (nodes.find((n) => n.id === contextMenu.id)?.data.type !==
                    'trigger' &&
                    nodes.find((n) => n.id === contextMenu.id)?.data.label !==
                      'Workflow Success')) && (
                  <button
                    className='flex w-full items-center gap-2 rounded px-2 py-1.5 text-sm text-red-10 hover:bg-red-2'
                    onClick={deleteItem}
                  >
                    {contextMenu.type === 'node'
                      ? 'Delete Node'
                      : 'Delete Connection'}
                  </button>
                )}
              </div>
            )}
          </ReactFlow>
          {ASK_AI_ENABLED && <AskAiBar />}
        </div>

        {isPanelOpen && (
          <div className='animate-in slide-in-from-right h-full duration-300'>
            <PropertiesPanel
              edge={selectedEdge}
              node={selectedNode}
              onClose={closePanel}
            />
          </div>
        )}

        {BUILD_WITH_CODE_ENABLED && isBuildWithCodeOpen && !isPanelOpen && (
          <BuildWithCodePanel />
        )}

        <WorkflowSettings nodes={nodes} />
      </div>

      {mailIntakeReturn ? (
        <MailIntakeReturnFlow
          initial={mailIntakeReturn}
          key={mailIntakeReturn.at}
          onFinished={setMailIntakeFinished}
        />
      ) : null}
    </div>
  )
}

const WorkflowBuilder = () => {
  const { workflowId } = useParams({ from: '/workflow-builder/$workflowId' })

  return (
    <ReactFlowProvider>
      <LargerScreenNotice />
      <WorkflowBuilderCanvas key={workflowId} workflowId={workflowId} />
    </ReactFlowProvider>
  )
}

WorkflowBuilder.displayName = 'WorkflowBuilder'
export default WorkflowBuilder

/** A one-line hint in the canvas corner while no step is open. */
function CanvasHint() {
  const { t } = useLingui()
  return (
    <div className='animate-in fade-in pointer-events-none absolute top-5 left-5 z-10 flex items-center gap-2 rounded-full border border-gray-3 bg-surface py-1.5 pr-3 pl-2 text-12 text-gray-11 shadow-xs duration-300'>
      <span className='size-2 rounded-full bg-primary-9' />
      {t`Click any step to open its settings on the right`}
    </div>
  )
}

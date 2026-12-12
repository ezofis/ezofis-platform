import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  useReactFlow,
  useStore,
} from '@xyflow/react'
import { useRef, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import useWorkflowStore from '../../stores/useWorkflowStore'
import AddStepTip from './AddStepTip'

type Point = { x: number; y: number }
const HANDLE_DIR: Record<string, Point> = {
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
}
/** Gap between a route and the one coming back the other way. */
const SPREAD = 64
const at = (p: Point[], t: number): Point => {
  const u = 1 - t
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return {
    x: w.reduce((sum, k, i) => sum + k * p[i].x, 0),
    y: w.reduce((sum, k, i) => sum + k * p[i].y, 0),
  }
}
/**
 * A curve like the usual one, pushed sideways by `offset` at its middle, so
 * a route and its "send back" each get their own line instead of lying on top
 * of each other.
 */
function spreadPath(
  source: Point,
  target: Point,
  sourceDir: Point,
  targetDir: Point,
  perp: Point,
  offset: number,
) {
  const dist = Math.hypot(target.x - source.x, target.y - source.y)
  const reach = Math.min(150, Math.max(40, dist * 0.35))
  // Moving both control points by O moves the middle by 0.75 O.
  const push = offset / 0.75
  const p = [
    source,
    {
      x: source.x + sourceDir.x * reach + perp.x * push,
      y: source.y + sourceDir.y * reach + perp.y * push,
    },
    {
      x: target.x + targetDir.x * reach + perp.x * push,
      y: target.y + targetDir.y * reach + perp.y * push,
    },
    target,
  ]
  const path = `M ${p[0].x},${p[0].y} C ${p[1].x},${p[1].y} ${p[2].x},${p[2].y} ${p[3].x},${p[3].y}`
  return { mid: at(p, 0.5), path }
}

const CustomEdge = ({
  id,
  markerEnd,
  source,
  sourcePosition,
  sourceX,
  sourceY,
  style = {},
  target,
  targetPosition,
  targetX,
  targetY,
}: EdgeProps) => {
  const { activeEdgeId, openAddMenu, workflowStatus } = useWorkflowStore(
    (state) => state,
  )
  const { setEdges } = useReactFlow()
  const [isHovered, setIsHovered] = useState(false)
  // The first line on the canvas carries the one-time "add a step" tip.
  const isFirstEdge = useStore((s) => s.edges[0]?.id === id)
  const hoverTimerRef = useRef<NodeJS.Timeout | null>(null)
  // Routes from the same step to the same step (e.g. Approve and Reject both
  // into End) are drawn once: the first of them draws the line.
  const isFirstSameWay = useStore(
    (s) =>
      s.edges
        .filter((e) => e.source === source && e.target === target)
        .map((e) => e.id)
        .sort()[0] === id,
  )
  // A route the other way round (a "send back") gets its own curve beside it.
  const hasOtherWay = useStore((s) =>
    s.edges.some((e) => e.source === target && e.target === source),
  )
  const [plainPath, plainX, plainY] = getBezierPath({
    sourcePosition,
    sourceX,
    sourceY,
    targetPosition,
    targetX,
    targetY,
  })
  let edgePath = plainPath
  let labelX = plainX
  let labelY = plainY
  if (hasOtherWay) {
    // Sideways is measured one fixed way for the pair, so opposite routes split.
    const flip = source > target ? -1 : 1
    const dx = (targetX - sourceX) * flip
    const dy = (targetY - sourceY) * flip
    const len = Math.hypot(dx, dy) || 1
    const offset = (-flip * SPREAD) / 2
    const spread = spreadPath(
      { x: sourceX, y: sourceY },
      { x: targetX, y: targetY },
      HANDLE_DIR[sourcePosition] ?? { x: 0, y: 1 },
      HANDLE_DIR[targetPosition] ?? { x: 0, y: -1 },
      { x: -dy / len, y: dx / len },
      offset,
    )
    edgePath = spread.path
    labelX = spread.mid.x
    labelY = spread.mid.y
  }
  const strokeColor = id === activeEdgeId ? '#22c55e' : '#94a3b8'
  const arrowSize = 14
  const arrowId = `edge-arrow-${id}`

  const onAddClick = (event: React.MouseEvent) => {
    event.stopPropagation()
    openAddMenu({ x: labelX, y: labelY }, id)
  }

  const onDeleteClick = (event: React.MouseEvent) => {
    event.stopPropagation()
    setEdges((edges) => edges.filter((edge) => edge.id !== id))
  }

  const handleMouseEnter = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setIsHovered(true)
  }

  const handleMouseLeave = () => {
    hoverTimerRef.current = setTimeout(() => {
      setIsHovered(false)
    }, 300)
  }

  if (!isFirstSameWay) return null

  // New logic: In Draft, Add button is always visible. In Published, hover only.
  const isAddButtonVisible = workflowStatus === 'draft' || isHovered

  return (
    <>
      {/* Interaction Path (Invisible but wide) */}
      <BaseEdge
        markerEnd={markerEnd}
        path={edgePath}
        style={{
          cursor: 'pointer',
          stroke: 'transparent',
          strokeWidth: 30,
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      />

      {/* Arrowhead showing the flow direction (source -> target) */}
      <defs>
        <marker
          id={arrowId}
          markerHeight={arrowSize}
          markerUnits='userSpaceOnUse'
          markerWidth={arrowSize}
          orient='auto-start-reverse'
          refX={arrowSize - 1}
          refY={arrowSize / 2}
          viewBox={`0 0 ${arrowSize} ${arrowSize}`}
        >
          <path
            d={`M 1 1 L ${arrowSize - 1} ${arrowSize / 2} L 1 ${arrowSize - 1} Z`}
            fill={strokeColor}
          />
        </marker>
      </defs>

      {/* Visible Path */}
      <BaseEdge
        markerEnd={`url(#${arrowId})`}
        path={edgePath}
        style={{
          ...style,
          animation:
            id === activeEdgeId ? 'dashdraw 0.5s linear infinite' : undefined,
          stroke: strokeColor,
          strokeDasharray: id === activeEdgeId ? 5 : undefined,
          strokeWidth: 3,
        }}
      />
      <style>
        {`
                    @keyframes dashdraw {
                        from { stroke-dashoffset: 10; }
                        to { stroke-dashoffset: 0; }
                    }
                `}
      </style>

      <EdgeLabelRenderer>
        {/* Add Button - Center */}
        <div
          className='nodrag nopan group'
          style={{
            opacity: isAddButtonVisible ? 1 : 0,
            pointerEvents: 'all',
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            transition: 'opacity 0.2s ease-in-out',
            zIndex: isFirstEdge ? 10 : undefined,
          }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <button
            className='flex h-9 w-9 items-center justify-center rounded-full border-2 border-primary-3 bg-surface text-primary-9 shadow-md transition-all hover:scale-125 hover:rotate-90 hover:border-primary-9 hover:bg-primary-1'
            title='Add step'
            onClick={onAddClick}
          >
            <Icon className='h-5 w-5 stroke-[3px]' name='lucide:plus' />
          </button>
          {isFirstEdge && workflowStatus === 'draft' && <AddStepTip />}
        </div>

        {/* Delete Button - End (Near Target) */}
        <div
          className='nodrag nopan'
          style={{
            opacity: isHovered ? 1 : 0,
            pointerEvents: 'all',
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${targetX}px,${targetY - 24}px)`,
            transition: 'opacity 0.2s ease-in-out',
          }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <button
            className='flex h-6 w-6 items-center justify-center rounded-full border border-gray-3 bg-surface text-gray-9 shadow-sm transition-all hover:scale-110 hover:border-red-9 hover:bg-red-1 hover:text-red-9'
            title='Delete connection'
            onClick={onDeleteClick}
          >
            <Icon className='h-3.5 w-3.5' name='lucide:x' />
          </button>
        </div>
      </EdgeLabelRenderer>
    </>
  )
}

export default CustomEdge

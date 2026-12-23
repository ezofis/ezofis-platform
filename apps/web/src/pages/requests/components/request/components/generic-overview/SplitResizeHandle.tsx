import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from 'react'
import cn from '@/utils/cn'

export const RIGHT_PANE_MIN = 30
export const RIGHT_PANE_MAX = 100
/** Default split: 50 % document viewer, 50 % right side. */
export const RIGHT_PANE_DEFAULT = 50
/** Default when the left side is an email: it needs less room than the result beside it. */
export const RIGHT_PANE_DEFAULT_EMAIL = 65
const STORAGE_KEY = 'request-overview:right-pane-pct'
const STEP = 5

export const clampRightPane = (value: number) =>
  Math.min(RIGHT_PANE_MAX, Math.max(RIGHT_PANE_MIN, Math.round(value)))

const readStored = () => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) ? clampRightPane(value) : null
  } catch {
    return null
  }
}

/**
 * Width of the request page's right pane in percent (30-100). A width the user chose is remembered per browser; until then
 * `defaultPct` applies.
 */
export const useRightPaneWidth = (defaultPct = RIGHT_PANE_DEFAULT) => {
  const [chosen, setChosen] = useState(readStored)
  const setRightPct = useCallback((value: number) => {
    const next = clampRightPane(value)
    setChosen(next)
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next))
    } catch {
      // Storage off (private window): the width still works for this page.
    }
  }, [])
  return { rightPct: chosen ?? defaultPct, setRightPct }
}

interface Props {
  /** The row holding both panes: the width is measured against it. */
  containerRef: RefObject<HTMLDivElement | null>
  rightPct: number
  /** Where a double-click and "Show the document" put the slider back to. */
  defaultPct?: number
  onChange: (rightPct: number) => void
}

/**
 * The slider between the document (left) and the agent / form view (right): drag the grip to give the right side 30 to 100 % of the
 * width. Arrow keys move it by 5 %, Home / End jump to the smallest / full width, a double-click puts it back to the default. The arrow
 * button under the grip widens the right side to 100 %, and when it is full brings the document back (default split). Used only on workflows
 * started with a document and a form (DOCUMENT_FORM), where the document is shown on the left.
 */
const SplitResizeHandle = ({
  containerRef,
  defaultPct = RIGHT_PANE_DEFAULT,
  rightPct,
  onChange,
}: Props) => {
  const { t } = useLingui()
  const [dragging, setDragging] = useState(false)
  const frame = useRef(0)

  const widthAt = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return rightPct
    return ((rect.right - clientX) / rect.width) * 100
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    // Capture keeps the drag going over the PDF viewer's iframe.
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const clientX = event.clientX
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => onChange(widthAt(clientX)))
  }

  const stopDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    setDragging(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: rightPct + STEP,
      ArrowRight: rightPct - STEP,
      End: RIGHT_PANE_MIN,
      Home: RIGHT_PANE_MAX,
    }
    if (!(event.key in moves)) return
    event.preventDefault()
    onChange(moves[event.key])
  }

  const expanded = rightPct >= RIGHT_PANE_MAX

  return (
    <div
      className={cn(
        'group/split relative z-20 shrink-0 bg-gray-1 transition-[width] duration-200 max-md:hidden',
        // As wide as the arrow button, so neither it nor the grip covers the document's scrollbar. At 100 % it
        // also sits on the page edge, and needs a little more so nothing is cut off.
        expanded ? 'w-6' : 'w-5',
      )}
    >
      <div
        aria-label={t`Resize the right panel`}
        aria-orientation='vertical'
        aria-valuemax={RIGHT_PANE_MAX}
        aria-valuemin={RIGHT_PANE_MIN}
        aria-valuenow={rightPct}
        aria-valuetext={t`Right panel ${rightPct}% wide`}
        data-testid='split-resize-handle'
        role='separator'
        tabIndex={0}
        title={t`Drag to resize. Double-click to reset.`}
        className={cn(
          // Hovering the slider (grip, line or arrow) looks the same as dragging it.
          'absolute inset-0 flex cursor-col-resize touch-none items-center justify-center transition-colors select-none group-hover/split:bg-primary-2 focus-visible:bg-primary-2 focus-visible:outline-none',
          dragging && 'bg-primary-2',
        )}
        onDoubleClick={() => onChange(defaultPct)}
        onKeyDown={onKeyDown}
        onLostPointerCapture={() => setDragging(false)}
        onPointerCancel={stopDrag}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDrag}
      >
        {/* The line between the panes: highlighted on hover and while dragging. */}
        <span
          data-testid='split-resize-line'
          aria-hidden
          className={cn(
            'absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-gray-4 transition-all duration-150 group-hover/split:w-[3px] group-hover/split:bg-primary-9',
            dragging && 'w-[3px] bg-primary-9',
          )}
        />
        {/* The grip: shows the panel can be dragged. */}
        <span
          aria-hidden
          className={cn(
            'animate-in fade-in relative flex h-10 w-4 items-center justify-center rounded-md border border-gray-4 bg-surface text-gray-9 shadow-xs transition-all duration-200 group-hover/split:border-primary-9 group-hover/split:text-primary-11 active:scale-95',
            dragging && 'border-primary-9 text-primary-11',
          )}
        >
          <Icon className='size-3.5' icon='lucide:grip-vertical' />
        </span>
      </div>
      {/* Under the grip: widen the right side to the full width, or (when full) back to the 50 / 50 split. */}
      <button
        aria-label={expanded ? t`Show the document` : t`Expand the right panel`}
        title={expanded ? t`Show the document` : t`Expand the right panel`}
        type='button'
        className={cn(
          'animate-in fade-in absolute top-1/2 left-1/2 z-10 flex size-5 -translate-x-1/2 translate-y-6 items-center justify-center rounded-full border border-gray-4 bg-surface text-gray-10 shadow-xs transition-all duration-200 group-hover/split:border-primary-9 group-hover/split:text-primary-11 hover:bg-primary-2 focus-visible:border-primary-9 focus-visible:outline-none active:scale-90',
        )}
        onClick={() => onChange(expanded ? defaultPct : RIGHT_PANE_MAX)}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Icon
          className='size-3.5'
          icon={expanded ? 'lucide:chevrons-right' : 'lucide:chevrons-left'}
        />
      </button>
    </div>
  )
}

export default SplitResizeHandle

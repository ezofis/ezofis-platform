import { type KeyboardEvent, type PointerEvent, useState } from 'react'
import cn from '@/utils/cn'

/** The narrowest the panel can be dragged to. */
export const PANEL_MIN_WIDTH = 560
/** The panel opens at 40% of the window, so it grows and shrinks with the screen. */
const DEFAULT_SHARE = 0.4
const DEFAULT_CSS = `max(${PANEL_MIN_WIDTH}px, ${DEFAULT_SHARE * 100}vw)`
const CSS_VARIABLE = '--workflow-panel-width'
const STORAGE_KEY = 'workflow-panel-width'
const KEY_STEP = 40

/** Keeps the canvas visible: matches the panel's max-w-[85vw]. */
const maxWidth = () =>
  Math.max(PANEL_MIN_WIDTH, Math.floor(window.innerWidth * 0.85))

export const clampPanelWidth = (width: number) =>
  Math.min(maxWidth(), Math.max(PANEL_MIN_WIDTH, Math.round(width)))

const defaultWidth = () => clampPanelWidth(window.innerWidth * DEFAULT_SHARE)

const readSaved = () => {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY))
    return Number.isFinite(saved) && saved > 0 ? clampPanelWidth(saved) : null
  } catch {
    return null
  }
}

const save = (width: number) => {
  try {
    localStorage.setItem(STORAGE_KEY, String(width))
  } catch {
    // The width just is not remembered.
  }
}

/** A width the person dragged to, in pixels; null while the panel follows the window. */
let draggedWidth: number | null = null
const currentWidth = () => draggedWidth ?? defaultWidth()

const applyWidth = (width: number) => {
  draggedWidth = clampPanelWidth(width)
  document.documentElement.style.setProperty(CSS_VARIABLE, `${draggedWidth}px`)
  return draggedWidth
}

/** Back to 40% of the window, and forget any dragged width. */
const resetWidth = () => {
  draggedWidth = null
  document.documentElement.style.setProperty(CSS_VARIABLE, DEFAULT_CSS)
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing was saved.
  }
}

// Every panel reads the same width, so it stays when moving between blocks.
const saved = readSaved()
if (saved === null) resetWidth()
else applyWidth(saved)

/** Sits on a side panel's left edge. Drag left to widen; double-click to reset. */
export default function PanelResizeHandle() {
  const [dragging, setDragging] = useState(false)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const handle = event.currentTarget
    const startX = event.clientX
    const startWidth =
      handle.parentElement?.getBoundingClientRect().width || currentWidth()
    const pointerId = event.pointerId
    handle.setPointerCapture?.(pointerId)
    document.body.style.userSelect = 'none'
    setDragging(true)

    const onMove = (move: globalThis.PointerEvent) =>
      applyWidth(startWidth + startX - move.clientX)
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onEnd)
      handle.removeEventListener('pointercancel', onEnd)
      handle.releasePointerCapture?.(pointerId)
      document.body.style.userSelect = ''
      setDragging(false)
      save(currentWidth())
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onEnd)
    handle.addEventListener('pointercancel', onEnd)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    save(
      applyWidth(
        currentWidth() + (event.key === 'ArrowLeft' ? KEY_STEP : -KEY_STEP),
      ),
    )
  }

  return (
    <div
      aria-label='Resize panel'
      aria-orientation='vertical'
      role='separator'
      tabIndex={0}
      title='Drag to resize. Double-click to reset.'
      className={cn(
        'group/rz absolute inset-y-0 -left-1.25 z-20 flex w-2.5 cursor-col-resize touch-none items-center justify-center outline-none',
      )}
      onDoubleClick={resetWidth}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
    >
      {/* The line along the panel edge, shown on hover or while dragging */}
      <span
        aria-hidden='true'
        className={cn(
          'absolute inset-y-0 left-1 w-0.5 transition-colors duration-150 group-hover/rz:bg-wf-brand group-focus-visible/rz:bg-wf-brand',
          dragging ? 'bg-wf-brand' : 'bg-transparent',
        )}
      />
      {/* The grip in the middle of the edge */}
      <span
        aria-hidden='true'
        className={cn(
          'relative h-9 w-1.5 rounded-full border shadow-sm transition-colors duration-150 group-hover/rz:border-wf-brand group-hover/rz:bg-wf-selected',
          dragging
            ? 'border-wf-brand bg-wf-selected'
            : 'border-wf-input bg-white',
        )}
      />
    </div>
  )
}

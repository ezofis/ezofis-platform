import { useLingui } from '@lingui/react/macro'
import { type KeyboardEvent, type PointerEvent, useState } from 'react'
import cn from '@/utils/cn'

const STORAGE_KEY = 'table-chat-width'
const DEFAULT_WIDTH = 400
const MIN_WIDTH = 320
const MAX_WIDTH = 760
const KEY_STEP = 40

/** At most half the window, so the table stays in view. */
const clamp = (width: number) =>
  Math.round(
    Math.max(MIN_WIDTH, Math.min(width, window.innerWidth / 2, MAX_WIDTH)),
  )

export const readChatWidth = () => {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY))
    return clamp(saved > 0 ? saved : DEFAULT_WIDTH)
  } catch {
    return DEFAULT_WIDTH
  }
}

const save = (width: number) => {
  try {
    localStorage.setItem(STORAGE_KEY, String(width))
  } catch {
    // The width just is not remembered.
  }
}

/** The line between the chat and the table: drag it, or use the arrow keys; double-click for the usual width. */
export default function TableChatResizer({
  width,
  onChange,
}: {
  width: number
  onChange: (width: number) => void
}) {
  const { t } = useLingui()
  const [isDragging, setIsDragging] = useState(false)

  const set = (next: number) => {
    const clamped = clamp(next)
    onChange(clamped)
    return clamped
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const handle = event.currentTarget
    const startX = event.clientX
    let last = width
    handle.setPointerCapture(event.pointerId)
    setIsDragging(true)
    const onMove = (move: globalThis.PointerEvent) => {
      last = set(width + move.clientX - startX)
    }
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onEnd)
      handle.removeEventListener('pointercancel', onEnd)
      setIsDragging(false)
      save(last)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onEnd)
    handle.addEventListener('pointercancel', onEnd)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    save(set(width + (event.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP)))
  }

  return (
    <div
      aria-label={t`Resize chat`}
      aria-orientation='vertical'
      aria-valuemax={MAX_WIDTH}
      aria-valuemin={MIN_WIDTH}
      aria-valuenow={width}
      className='group/rz absolute inset-y-0 -right-1.25 z-20 hidden w-2.5 cursor-col-resize touch-none items-center justify-center outline-none select-none lg:flex'
      role='separator'
      tabIndex={0}
      title={t`Drag to resize. Double-click to reset.`}
      onDoubleClick={() => save(set(DEFAULT_WIDTH))}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
    >
      <span
        aria-hidden='true'
        className={cn(
          'absolute inset-y-0 left-1 w-0.5 transition-colors group-hover/rz:bg-primary-9 group-focus-visible/rz:bg-primary-9',
          isDragging ? 'bg-primary-9' : 'bg-transparent',
        )}
      />
      <span
        aria-hidden='true'
        className={cn(
          'relative h-9 w-1.5 rounded-full border shadow-sm transition-colors group-hover/rz:border-primary-9 group-hover/rz:bg-primary-3',
          isDragging
            ? 'border-primary-9 bg-primary-3'
            : 'border-gray-6 bg-surface',
        )}
      />
    </div>
  )
}

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'

const GAP = 4
const EDGE = 8

/**
 * A dropdown that opens next to its field, placed against the task pane itself (the UI guide keeps every overlay
 * inside the pane, and the pane is the whole window): under the field, or above it when there is more room there,
 * kept inside the pane's edges, and following the field when anything scrolls. A sheet or a scrolling form never
 * cuts it off. Closes on a click outside `root`.
 *
 * `width`: the popup's width; by default the field's.
 */
export function usePopover(open: boolean, close: () => void, width?: number) {
  const root = useRef<HTMLDivElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  // Fixed and hidden until placed, so measuring it never pushes the form or sheet around.
  const hidden: CSSProperties = { position: 'fixed', top: 0, left: 0, width: width ?? 'auto', visibility: 'hidden' }
  const [style, setStyle] = useState<CSSProperties>(hidden)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) close()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, close])

  useLayoutEffect(() => {
    if (!open) {
      setStyle(hidden)
      return
    }
    const place = () => {
      if (!root.current || !pop.current) return
      const field = root.current.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight
      const w = Math.min(width ?? field.width, vw - 2 * EDGE)
      // Its natural height: once placed it is height-limited, and its parts shrink to fit.
      const limit = pop.current.style.maxHeight
      pop.current.style.maxHeight = 'none'
      const h = pop.current.scrollHeight
      pop.current.style.maxHeight = limit
      const below = vh - field.bottom - GAP - EDGE
      const above = field.top - GAP - EDGE
      const down = below >= h || below >= above
      const room = Math.max(120, down ? below : above)
      const height = Math.min(h, room)
      setStyle({
        position: 'fixed',
        left: Math.max(EDGE, Math.min(field.left, vw - w - EDGE)),
        top: down ? field.bottom + GAP : field.top - GAP - height,
        width: w,
        maxHeight: room,
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open, width])

  return { root, pop, style }
}

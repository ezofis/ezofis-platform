import { useLingui } from '@lingui/react/macro'
import {
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import cn from '@/utils/cn'
import DesignerElementView from './DesignerElementView'
import {
  activeDrag,
  computeLayout,
  cssFontFamily,
  displayHeight,
  fieldElementKind,
  findBoundField,
  flowsFrom,
  type Layout,
  placeAt,
  PT_TO_MM,
  snap,
  splitFontName,
  type TemplateElement,
  type WorkflowField,
} from './designerModel'
import DesignerTable from './DesignerTable'
import { type Box, dropTargetBox } from './fieldDrop'

export const DRAG_MIME = 'application/x-ezofis-doc-designer'

type Handle = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w'
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const HANDLE_POS: Record<Handle, string> = {
  e: 'top-1/2 -right-1 -translate-y-1/2 cursor-ew-resize',
  n: 'left-1/2 -top-1 -translate-x-1/2 cursor-ns-resize',
  ne: '-right-1 -top-1 cursor-nesw-resize',
  nw: '-left-1 -top-1 cursor-nwse-resize',
  s: 'left-1/2 -bottom-1 -translate-x-1/2 cursor-ns-resize',
  se: '-right-1 -bottom-1 cursor-nwse-resize',
  sw: '-left-1 -bottom-1 cursor-nesw-resize',
  w: 'top-1/2 -left-1 -translate-y-1/2 cursor-ew-resize',
}
const SNAP_DISTANCE_MM = 1.2
const MIN_SIZE_MM = 1

interface DragState {
  changed: boolean
  layout: Layout
  origin: Map<string, { h: number; w: number; x: number; y: number }>
  startX: number
  startY: number
  handle?: Handle
}

interface Guide {
  at: number
  axis: 'x' | 'y'
}

interface Props {
  elements: TemplateElement[]
  fields: WorkflowField[]
  page: { height: number; width: number }
  preview: boolean
  scale: number
  selected: string[]
  showGrid: boolean
  snapStep: number
  /** Elements that just appeared (document upload): shown with a shimmer. */
  appearing?: Set<string>
  /** Name of the text element being typed into on the page, if any. */
  editing?: string | null
  /** A scan line runs over the page while a document is analysed. */
  scanning?: boolean
  onBeginChange: () => void
  /** `target`: the element a workflow field was dropped onto, to fill it. */
  onDropItem: (
    payload: string,
    at: { x: number; y: number },
    target?: string,
  ) => void
  onEditCommit?: (name: string, value: null | string) => void
  onEditStart?: (name: string) => void
  onEndChange: (changed: boolean) => void
  onLiveChange: (update: (page: TemplateElement[]) => TemplateElement[]) => void
  onSelect: (names: string[]) => void
}

const Ruler = ({
  length,
  orientation,
  scale,
}: {
  length: number
  orientation: 'horizontal' | 'vertical'
  scale: number
}) => {
  const ticks = Math.floor(length / 5)
  const horizontal = orientation === 'horizontal'
  return (
    <div
      className={cn(
        'pointer-events-none absolute bg-gray-2 select-none',
        horizontal
          ? '-top-5 left-0 h-5 border-b border-gray-5'
          : 'top-0 -left-5 w-5 border-r border-gray-5',
      )}
      style={
        horizontal ? { width: length * scale } : { height: length * scale }
      }
    >
      {Array.from({ length: ticks + 1 }, (_, i) => {
        const mm = i * 5
        const major = mm % 10 === 0
        const pos = mm * scale
        return (
          <div
            className='absolute'
            key={mm}
            style={horizontal ? { left: pos, top: 0 } : { left: 0, top: pos }}
          >
            <div
              className='bg-gray-8'
              style={
                horizontal
                  ? {
                      height: major ? 8 : 4,
                      marginTop: major ? 12 : 16,
                      width: 1,
                    }
                  : {
                      height: 1,
                      marginLeft: major ? 12 : 16,
                      width: major ? 8 : 4,
                    }
              }
            />
            {major && mm % 20 === 0 && (
              <span
                className={cn(
                  'absolute text-[8px] leading-none text-gray-10',
                  horizontal ? 'top-0.5 left-0.5' : 'top-0.5 left-0.5',
                )}
              >
                {mm}
              </span>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default function DesignerCanvas({
  appearing,
  editing,
  elements,
  fields,
  page,
  preview,
  scale,
  scanning,
  selected,
  showGrid,
  snapStep,
  onBeginChange,
  onDropItem,
  onEditCommit,
  onEditStart,
  onEndChange,
  onLiveChange,
  onSelect,
}: Props) {
  const { t } = useLingui()
  const pageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const [dropActive, setDropActive] = useState(false)
  // Element a dragged workflow field would fill in place.
  const [dropTarget, setDropTarget] = useState<null | {
    box: Box
    name: string
    table: boolean
  }>(null)
  // Drawn positions: flowing elements sit below their anchor.
  const layout = useMemo(() => computeLayout(elements), [elements])
  const at = (el: TemplateElement) => layout.get(el.name) ?? el.position

  /** Keep a box on the page when it fits; a larger box keeps its top-left. */
  const clampBox = (x: number, y: number, w: number, h: number) => ({
    x: w <= page.width ? Math.min(Math.max(0, x), page.width - w) : x,
    y: h <= page.height ? Math.min(Math.max(0, y), page.height - h) : y,
  })

  const toMm = (clientX: number, clientY: number) => {
    const rect = pageRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale }
  }

  /** Snap a moving box to page edges/centre and to other elements' edges. */
  const smartSnap = (
    box: { h: number; w: number; x: number; y: number },
    ignore: string[],
    free: boolean,
  ) => {
    const found: Guide[] = []
    let { x, y } = box
    if (!free) {
      x = snap(x, snapStep)
      y = snap(y, snapStep)
    }
    const xs = [0, page.width / 2, page.width]
    const ys = [0, page.height / 2, page.height]
    for (const el of elements) {
      if (ignore.includes(el.name)) continue
      const w = Number(el.width) || 0
      const h = displayHeight(el)
      const p = at(el)
      xs.push(p.x, p.x + w / 2, p.x + w)
      ys.push(p.y, p.y + h / 2, p.y + h)
    }
    if (!free) {
      const fit = (
        start: number,
        size: number,
        lines: number[],
        axis: 'x' | 'y',
      ) => {
        let best: { delta: number; line: number } | null = null
        for (const offset of [0, size / 2, size]) {
          for (const line of lines) {
            const delta = line - (box[axis] + offset)
            if (
              Math.abs(delta) <= SNAP_DISTANCE_MM &&
              (!best || Math.abs(delta) < Math.abs(best.delta))
            ) {
              best = { delta, line }
            }
          }
        }
        if (!best) return start
        found.push({ at: best.line, axis })
        return Number((box[axis] + best.delta).toFixed(2))
      }
      x = fit(x, box.w, xs, 'x')
      y = fit(y, box.h, ys, 'y')
    }
    return { guides: found, x, y }
  }

  const startDrag = (
    event: ReactPointerEvent,
    name: string,
    handle?: Handle,
  ) => {
    if (preview || event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    let names = selected
    if (additive) {
      names = selected.includes(name)
        ? selected.filter((n) => n !== name)
        : [...selected, name]
      onSelect(names)
      return
    }
    if (!selected.includes(name) || handle) {
      names = [name]
      onSelect(names)
    }
    const origin = new Map<
      string,
      { h: number; w: number; x: number; y: number }
    >()
    for (const el of elements) {
      if (names.includes(el.name)) {
        const p = at(el)
        origin.set(el.name, {
          h: displayHeight(el),
          w: Number(el.width) || 0,
          x: p.x,
          y: p.y,
        })
      }
    }
    dragRef.current = {
      changed: false,
      handle,
      layout,
      origin,
      startX: event.clientX,
      startY: event.clientY,
    }
    onBeginChange()
    try {
      ;(event.target as Element).setPointerCapture?.(event.pointerId)
    } catch {
      // No capture for this pointer: moves still reach the page.
    }
  }

  const onPointerMove = (event: ReactPointerEvent) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = (event.clientX - drag.startX) / scale
    const dy = (event.clientY - drag.startY) / scale
    if (!drag.changed && Math.abs(dx) < 0.4 && Math.abs(dy) < 0.4) return
    drag.changed = true
    const free = event.altKey
    const names = [...drag.origin.keys()]

    if (drag.handle) {
      const [name] = names
      const o = drag.origin.get(name)!
      const h = drag.handle
      let { x, y } = o
      let w = o.w
      let ht = o.h
      if (h.includes('e')) w = o.w + dx
      if (h.includes('s')) ht = o.h + dy
      if (h.includes('w')) {
        w = o.w - dx
        x = o.x + dx
      }
      if (h.includes('n')) {
        ht = o.h - dy
        y = o.y + dy
      }
      if (!free) {
        const right = snap(x + w, snapStep)
        const bottom = snap(y + ht, snapStep)
        x = snap(x, snapStep)
        y = snap(y, snapStep)
        w = right - x
        ht = bottom - y
      }
      // Stay on the page: trim the size at the edges.
      if (x < 0) {
        w += x
        x = 0
      }
      if (y < 0) {
        ht += y
        y = 0
      }
      w = Math.max(MIN_SIZE_MM, Math.min(w, page.width - x))
      ht = Math.max(MIN_SIZE_MM, Math.min(ht, page.height - y))
      setGuides([])
      onLiveChange((pageEls) =>
        pageEls.map((el) => {
          if (el.name !== name) return el
          const next: TemplateElement = {
            ...placeAt(el, x, y, drag.layout, pageEls),
            width: Number(w.toFixed(2)),
          }
          // Tables grow with their rows, so only their width is resized.
          if (el.type !== 'table' || el.height)
            next.height = Number(ht.toFixed(2))
          return next
        }),
      )
      return
    }

    // Move: snap the selection's bounding box, then shift every element by it.
    const boxes = [...drag.origin.values()]
    const left = Math.min(...boxes.map((b) => b.x))
    const top = Math.min(...boxes.map((b) => b.y))
    const right = Math.max(...boxes.map((b) => b.x + b.w))
    const bottom = Math.max(...boxes.map((b) => b.y + b.h))
    const snapped = smartSnap(
      { h: bottom - top, w: right - left, x: left + dx, y: top + dy },
      names,
      free,
    )
    const kept = clampBox(snapped.x, snapped.y, right - left, bottom - top)
    setGuides(
      snapped.guides.filter((g) =>
        g.axis === 'x' ? kept.x === snapped.x : kept.y === snapped.y,
      ),
    )
    const sx = kept.x - left
    const sy = kept.y - top
    const moving = new Set(names)
    onLiveChange((pageEls) =>
      pageEls.map((el) => {
        const o = drag.origin.get(el.name)
        if (!o) return el
        // Its anchor moves too, so it follows on its own: only shift x.
        if (flowsFrom(el, moving, pageEls)) {
          return {
            ...el,
            position: { ...el.position, x: Number((o.x + sx).toFixed(2)) },
          }
        }
        return placeAt(el, o.x + sx, o.y + sy, drag.layout, pageEls)
      }),
    )
  }

  const endDrag = () => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    setGuides([])
    onEndChange(drag.changed)
  }

  const draggedField = (payload: string) => {
    const [kind, id] = payload.split(':')
    return kind === 'field' ? fields.find((f) => f.id === id) : undefined
  }

  /** Topmost element under the pointer that the dragged field can fill. */
  /**
   * Topmost element under the pointer that the dragged field can fill. Texts
   * are a little forgiving (1.5 mm around them), as values are often small.
   */
  const fillTargetAt = (payload: string, clientX: number, clientY: number) => {
    const field = draggedField(payload)
    if (!field) return null
    const p = toMm(clientX, clientY)
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i]
      const box = at(el)
      const w = Number(el.width) || 0
      const h = displayHeight(el)
      const pad = el.type === 'text' ? 1.5 : 0
      if (
        p.x < box.x - pad ||
        p.x > box.x + w + pad ||
        p.y < box.y - pad ||
        p.y > box.y + h + pad
      )
        continue
      const target = dropTargetBox(elements, el, field)
      if (target)
        return {
          box: target,
          name: el.name,
          table: fieldElementKind(field) === 'table',
        }
    }
    return null
  }

  const onDrop = (event: DragEvent) => {
    setDropActive(false)
    setDropTarget(null)
    const payload = event.dataTransfer.getData(DRAG_MIME)
    activeDrag.payload = ''
    if (!payload) return
    event.preventDefault()
    const at = toMm(event.clientX, event.clientY)
    onDropItem(
      payload,
      {
        x: Math.max(0, snap(at.x, snapStep)),
        y: Math.max(0, snap(at.y, snapStep)),
      },
      fillTargetAt(payload, event.clientX, event.clientY)?.name,
    )
  }
  const targetField = dropTarget ? draggedField(activeDrag.payload) : undefined
  const fieldLabel = targetField?.label ?? ''

  const gridSize = 10 * scale

  return (
    <div
      className='relative'
      style={{ height: page.height * scale, width: page.width * scale }}
    >
      {!preview && (
        <>
          <Ruler length={page.width} orientation='horizontal' scale={scale} />
          <Ruler length={page.height} orientation='vertical' scale={scale} />
        </>
      )}
      <div
        aria-label={t`Template page`}
        ref={pageRef}
        role='application'
        className={cn(
          'relative h-full w-full overflow-hidden bg-white shadow-lg ring-1 ring-gray-5 transition-shadow',
          dropActive && 'ring-2 ring-primary-8',
        )}
        style={
          showGrid && !preview
            ? {
                backgroundImage:
                  'linear-gradient(to right, rgba(148,163,184,.18) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,.18) 1px, transparent 1px)',
                backgroundSize: `${gridSize}px ${gridSize}px`,
              }
            : undefined
        }
        onDragLeave={(e) => {
          // Moving over a child element also fires a leave on the page.
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
          setDropActive(false)
          setDropTarget(null)
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DRAG_MIME)) {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'copy'
            setDropActive(true)
            setDropTarget(
              fillTargetAt(activeDrag.payload, e.clientX, e.clientY),
            )
          }
        }}
        onDrop={onDrop}
        onPointerCancel={endDrag}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) onSelect([])
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
      >
        {scanning && <span className='doc-ai-scan' aria-hidden />}
        {elements.map((el) => {
          const isSelected = selected.includes(el.name)
          const height = displayHeight(el)
          const bound = findBoundField(el, fields)
          const single = isSelected && selected.length === 1
          return (
            <div
              data-element={el.name}
              key={el.name}
              className={cn(
                'group absolute',
                appearing?.has(el.name) && 'doc-ai-appear',
                !preview && 'cursor-move',
                !preview &&
                  !isSelected &&
                  'outline outline-1 outline-transparent hover:outline-primary-7/60',
                !preview &&
                  el.dataKey &&
                  !isSelected &&
                  'outline-primary-6/50 outline-dashed',
                isSelected &&
                  !preview &&
                  'z-10 outline outline-2 outline-primary-9',
              )}
              style={{
                // A table without a height sizes itself to its (wrapped) rows.
                ...(el.type === 'table' && !el.height
                  ? { minHeight: height * scale }
                  : { height: height * scale }),
                left: at(el).x * scale,
                opacity: el.opacity != null ? Number(el.opacity) : undefined,
                top: at(el).y * scale,
                transform: el.rotate
                  ? `rotate(${Number(el.rotate)}deg)`
                  : undefined,
                transformOrigin: 'top left',
                width: (Number(el.width) || 0) * scale,
              }}
              onDoubleClick={(e) => {
                if (preview) return
                e.stopPropagation()
                onEditStart?.(el.name)
              }}
              onPointerDown={(e) => {
                if (editing === el.name) return
                startDrag(e, el.name)
              }}
            >
              {editing === el.name ? (
                <InlineTextEditor
                  el={el}
                  scale={scale}
                  onDone={(value) => onEditCommit?.(el.name, value)}
                />
              ) : el.type === 'table' && single && !preview ? (
                <DesignerTable
                  boundColumns={bound?.columns}
                  boundLabel={bound?.label}
                  el={el}
                  scale={scale}
                  edit={{
                    begin: onBeginChange,
                    end: onEndChange,
                    live: (update) =>
                      onLiveChange((pageEls) =>
                        pageEls.map((x) =>
                          x.name === el.name ? update(x) : x,
                        ),
                      ),
                  }}
                />
              ) : (
                <DesignerElementView
                  boundColumns={bound?.columns}
                  boundLabel={bound?.label}
                  el={el}
                  preview={preview}
                  scale={scale}
                />
              )}
              {appearing?.has(el.name) && (
                <span className='doc-ai-shimmer' aria-hidden />
              )}
              {!preview && el.flowAfter && (
                <span
                  className={cn(
                    'absolute -top-4 left-0 z-30 rounded-sm bg-orange-3 px-1 text-[9px] whitespace-nowrap text-orange-11',
                    !isSelected && 'hidden group-hover:block',
                  )}
                >
                  {t`Flows after`} {el.flowAfter}
                </span>
              )}
              {!preview && el.keepOnEveryPage && (
                <span
                  className='absolute -top-2 -right-2 flex size-4 items-center justify-center rounded-full bg-secondary-9 text-[9px] text-white'
                  title={t`Kept on every page`}
                >
                  ∞
                </span>
              )}
              {single &&
                !preview &&
                HANDLES.filter((h) =>
                  el.type === 'table' && !el.height ? h === 'e' : true,
                ).map((h) => (
                  <span
                    key={h}
                    className={cn(
                      'absolute z-20 size-2 rounded-full border border-primary-9 bg-white',
                      HANDLE_POS[h],
                    )}
                    onPointerDown={(e) => startDrag(e, el.name, h)}
                  />
                ))}
            </div>
          )
        })}
        {dropTarget && targetField && (
          <div
            className='animate-in fade-in pointer-events-none absolute z-40 rounded-[2px] bg-primary-3/40 outline-2 outline-primary-9 duration-100 outline-solid'
            style={{
              height: dropTarget.box.h * scale,
              left: dropTarget.box.x * scale,
              top: dropTarget.box.y * scale,
              width: dropTarget.box.w * scale,
            }}
          >
            <span className='absolute -top-5 left-0 rounded-sm bg-primary-9 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-white shadow-sm'>
              {dropTarget.table
                ? t`Map “${fieldLabel}” columns to this table's headers`
                : t`Fill with “${fieldLabel}”`}
            </span>
          </div>
        )}
        {guides.map((g, i) => (
          <div
            className='pointer-events-none absolute z-30 bg-pink-9'
            key={`${g.axis}-${g.at}-${i}`}
            style={
              g.axis === 'x'
                ? { height: '100%', left: g.at * scale, top: 0, width: 1 }
                : { height: 1, left: 0, top: g.at * scale, width: '100%' }
            }
          />
        ))}
        {!elements.length && !preview && (
          <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-13 text-gray-9'>
            <span>{t`Drag components or workflow fields here`}</span>
            <span className='text-12'>{t`or click one in the left panel to add it`}</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** Type straight into a text element. Enter (Ctrl+Enter when multi-line) or
 *  clicking away saves; Escape cancels. */
function InlineTextEditor({
  el,
  scale,
  onDone,
}: {
  el: TemplateElement
  scale: number
  onDone: (value: null | string) => void
}) {
  const { t } = useLingui()
  const ref = useRef<HTMLTextAreaElement>(null)
  const doneRef = useRef(false)
  const valueRef = useRef(String(el.content ?? ''))
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  const multiLine = (Number(el.height) || 0) > 8
  const finish = (value: null | string) => {
    if (doneRef.current) return
    doneRef.current = true
    onDoneRef.current(value)
  }
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    const node = ref.current
    if (node) {
      node.focus()
      node.select()
    }
    // Removed without a blur (another element picked): keep the typing.
    // Dev StrictMode remounts once on purpose; the microtask lets that
    // remount cancel this.
    return () => {
      mountedRef.current = false
      queueMicrotask(() => {
        if (mountedRef.current || doneRef.current) return
        doneRef.current = true
        onDoneRef.current(valueRef.current)
      })
    }
  }, [])
  const { bold, italic } = splitFontName(el.fontName)
  return (
    <textarea
      aria-label={t`Text`}
      className='h-full w-full resize-none overflow-hidden bg-white/95 p-0 ring-2 ring-primary-8 outline-none'
      defaultValue={String(el.content ?? '')}
      placeholder={t`Type here`}
      ref={ref}
      style={{
        color: el.fontColor || '#000000',
        fontFamily: cssFontFamily(el.fontName),
        fontSize: (Number(el.fontSize) || 9) * PT_TO_MM * scale,
        fontStyle: italic ? 'italic' : 'normal',
        fontWeight: bold ? 700 : 400,
        lineHeight: Number(el.lineHeight) || 1,
        textAlign: el.alignment || 'left',
      }}
      onBlur={() => finish(valueRef.current)}
      onChange={(e) => {
        valueRef.current = e.currentTarget.value
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          finish(null)
        }
        if (e.key === 'Enter' && (!multiLine || e.ctrlKey || e.metaKey)) {
          e.preventDefault()
          finish(valueRef.current)
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  )
}

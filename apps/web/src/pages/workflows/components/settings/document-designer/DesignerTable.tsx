import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import {
  addTableColumn,
  addTableRow,
  cssFontFamily,
  evenWidths,
  getTableRows,
  isDataBound,
  lineHeightForRow,
  PT_TO_MM,
  removeTableColumn,
  removeTableRow,
  resizeTableColumn,
  setTableCell,
  splitFontName,
  TABLE_CELL_PAD_PT,
  tableColumnCount,
  tableLayout,
  tableRowHeights,
  type TemplateElement,
} from './designerModel'

/** Hooks into the canvas undo/live-drag flow. */
export interface TableEditHandlers {
  begin: () => void
  end: (changed: boolean) => void
  live: (update: Update) => void
}

interface Cell {
  col: number
  /** -1 = header row. */
  row: number
}

interface Props {
  el: TemplateElement
  scale: number
  /** Columns of the bound workflow table field, to name the sample cells. */
  boundColumns?: { id: string; label: string }[]
  boundLabel?: string
  edit?: TableEditHandlers
  preview?: boolean
}

type Update = (el: TemplateElement) => TemplateElement

const fontCss = (
  style: Record<string, unknown> | undefined,
  scale: number,
  fallbackName: string,
): CSSProperties => {
  const name = style?.fontName || fallbackName
  const { bold, italic } = splitFontName(name)
  return {
    fontFamily: cssFontFamily(name),
    fontSize: (Number(style?.fontSize) || 9) * PT_TO_MM * scale,
    fontStyle: italic ? 'italic' : 'normal',
    fontWeight: bold ? 700 : 400,
    lineHeight: Number(style?.lineHeight) || 1.15,
  }
}

/**
 * One cell being typed into. The typed value is saved however editing ends:
 * Enter/Tab, clicking elsewhere, or the editor being removed (another cell
 * opened, the table deselected). Escape is the only way to drop it.
 */
function CellEditor({
  initial,
  label,
  style,
  onCancel,
  onCommit,
  onDone,
  onNext,
}: {
  initial: string
  label: string
  style: CSSProperties
  onCancel: () => void
  onCommit: (value: string) => void
  onDone: () => void
  onNext: (back: boolean) => void
}) {
  const valueRef = useRef(initial)
  const doneRef = useRef(false)
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit

  const finish = (value: null | string) => {
    if (doneRef.current) return
    doneRef.current = true
    if (value != null) commitRef.current(value)
  }

  // Save when removed without a blur (the page's drag handler keeps focus
  // from moving). React's dev StrictMode unmounts and remounts once on
  // purpose; waiting a microtask lets that remount cancel the save.
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      queueMicrotask(() => {
        if (mountedRef.current || doneRef.current) return
        doneRef.current = true
        commitRef.current(valueRef.current)
      })
    }
  }, [])

  return (
    <textarea
      aria-label={label}
      className='relative z-10 block w-full resize-none overflow-hidden bg-white p-0 break-words text-gray-12 ring-2 ring-primary-8 outline-none'
      defaultValue={initial}
      rows={1}
      autoFocus
      style={
        {
          // Grows with the text, the way the PDF row grows.
          fieldSizing: 'content',
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontStyle: style.fontStyle,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          minHeight: '1em',
        } as CSSProperties
      }
      onBlur={() => {
        finish(valueRef.current)
        onDone()
      }}
      onChange={(e) => {
        valueRef.current = e.currentTarget.value
      }}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          finish(null)
          onCancel()
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault()
          finish(valueRef.current)
          onNext(e.shiftKey)
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  )
}

/** Large tables: the renderer picks its own sizes, so row height is fixed. */
const RENDERER_AUTO_SIZE_COLUMNS = 6

export default function DesignerTable({
  boundColumns,
  boundLabel,
  edit,
  el,
  preview,
  scale,
}: Props) {
  const { t } = useLingui()
  const [cell, setCell] = useState<Cell | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const interactive = !!edit && !preview
  const bound = isDataBound(el)

  const head: string[] = Array.isArray(el.head) ? el.head : []
  const columns: string[] = Array.isArray(el.columns) ? el.columns : head
  const count = tableColumnCount(el)
  const widths: number[] =
    Array.isArray(el.headWidthPercentages) &&
    el.headWidthPercentages.length === count
      ? el.headWidthPercentages.map((w: unknown) => Number(w) || 0)
      : evenWidths(count)
  const rows = getTableRows(el)
  const heights = tableRowHeights(el)
  const layout = tableLayout(el)
  const padTop = TABLE_CELL_PAD_PT * PT_TO_MM * scale
  const headStyles = el.headStyles || {}
  const bodyStyles = el.bodyStyles || {}
  const border =
    el.tableStyles?.borderColor || bodyStyles.borderColor || '#CBD5E1'
  const borderPx = Math.max(
    1,
    (Number(el.tableStyles?.borderWidth) || 0.3) * scale * 0.5,
  )
  const padX = 4 * PT_TO_MM * scale
  const canResizeRows = count < RENDERER_AUTO_SIZE_COLUMNS
  const showHead = el.showHead !== false

  const apply = (update: Update) => {
    if (!edit) return
    edit.begin()
    edit.live(update)
    edit.end(true)
  }

  /** First sample row of a bound table: the workflow column each cell shows. */
  const sampleCell = (col: number) => {
    const id = String(columns[col] ?? '')
    const header = String(head[col] ?? '').trim()
    // The renderer numbers "#" / "No." columns that have no workflow column.
    if (!id && ['#', 'no', 'no.'].includes(header.toLowerCase())) return '01'
    const label = boundColumns?.find((c) => c.id === id)?.label
    // A raw id (e.g. a GUID) means nothing to people: show the header then.
    const readable = id && !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(id)
    return `{${label || (readable ? id : header) || id}}`
  }

  const cellText = (row: number, col: number) => {
    if (row < 0) return head[col] ?? ''
    if (bound) return row === 0 ? sampleCell(col) : ''
    return rows[row]?.[col] ?? ''
  }

  // --- drags -------------------------------------------------------------

  const drag = (
    event: ReactPointerEvent,
    onMove: (dxPx: number, dyPx: number) => void,
  ) => {
    event.stopPropagation()
    event.preventDefault()
    const target = event.currentTarget as HTMLElement
    try {
      target.setPointerCapture?.(event.pointerId)
    } catch {
      // No capture for this pointer: moves still reach the handle.
    }
    const startX = event.clientX
    const startY = event.clientY
    let changed = false
    edit?.begin()
    const move = (e: PointerEvent) => {
      const dx = e.clientX - startX
      const dy = e.clientY - startY
      if (!changed && Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      changed = true
      onMove(dx, dy)
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      target.removeEventListener('pointercancel', up)
      edit?.end(changed)
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
    target.addEventListener('pointercancel', up)
  }

  const startColumnResize = (event: ReactPointerEvent, index: number) => {
    const start = [...widths]
    const tablePx = (Number(el.width) || 1) * scale
    drag(event, (dx) => {
      const next = resizeTableColumn(start, index, (dx / tablePx) * 100)
      edit?.live((cur) => ({ ...cur, headWidthPercentages: next }))
    })
  }

  const startRowResize = (
    event: ReactPointerEvent,
    group: 'bodyStyles' | 'headStyles',
  ) => {
    const startMm = group === 'headStyles' ? heights.head : heights.body
    const fontSize = Number(el[group]?.fontSize) || 9
    drag(event, (_, dy) => {
      const lineHeight = lineHeightForRow(startMm + dy / scale, fontSize)
      edit?.live((cur) => ({
        ...cur,
        [group]: { ...(cur[group] || {}), lineHeight },
      }))
    })
  }

  // --- cell editing ------------------------------------------------------

  const canEditCell = (row: number) => interactive && (row < 0 || !bound)

  const commitCell = (row: number, col: number, value: string) => {
    if (cellText(row, col) !== value) {
      apply((cur) => setTableCell(cur, row, col, value))
    }
  }

  const moveToNext = (row: number, col: number, back: boolean) => {
    const lastRow = bound ? -1 : rows.length - 1
    let r = row
    let c = col + (back ? -1 : 1)
    if (c >= count) {
      c = 0
      r += 1
    }
    if (c < 0) {
      c = count - 1
      r -= 1
    }
    if (r < (showHead ? -1 : 0) || r > lastRow) return setCell(null)
    setCell({ col: c, row: r })
  }

  const renderCell = (row: number, col: number, style: CSSProperties) => {
    const editing = cell?.row === row && cell?.col === col
    const text = cellText(row, col)
    const align =
      (row < 0 ? headStyles.alignment : bodyStyles.alignment) || 'left'
    return (
      <div
        key={col}
        className={cn(
          'group/cell relative flex min-w-0 items-start',
          canEditCell(row) && !editing && 'hover:bg-primary-9/10',
        )}
        style={{
          ...style,
          justifyContent:
            align === 'center'
              ? 'center'
              : align === 'right'
                ? 'flex-end'
                : 'flex-start',
          paddingLeft: padX,
          paddingRight: padX,
          paddingTop: padTop,
          width: `${widths[col] ?? 0}%`,
        }}
        onDoubleClick={(e) => {
          if (!canEditCell(row)) return
          e.stopPropagation()
          setCell({ col, row })
        }}
      >
        {editing ? (
          <CellEditor
            initial={text}
            label={row < 0 ? t`Column header` : t`Cell`}
            style={style}
            onCancel={() => setCell(null)}
            onCommit={(value) => commitCell(row, col, value)}
            onDone={() =>
              setCell((c) => (c?.row === row && c?.col === col ? null : c))
            }
            onNext={(back) => moveToNext(row, col, back)}
          />
        ) : (
          <span
            className={cn(
              'min-w-0 break-words whitespace-pre-wrap',
              row >= 0 &&
                bound &&
                !preview &&
                'rounded-sm bg-primary-3/60 text-primary-11',
            )}
          >
            {text ||
              (interactive && row >= 0 ? (
                <span className='text-gray-8 italic'>…</span>
              ) : (
                ''
              ))}
          </span>
        )}
        {interactive && row < 0 && count > 1 && !editing && (
          <button
            aria-label={t`Remove column`}
            className='absolute top-0.5 right-0.5 hidden size-4 items-center justify-center rounded bg-white/90 text-red-10 shadow group-hover/cell:flex hover:bg-red-3'
            title={t`Remove column`}
            type='button'
            onClick={(e) => {
              e.stopPropagation()
              apply((cur) => removeTableColumn(cur, col))
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Icon className='size-3' name='lucide:x' />
          </button>
        )}
      </div>
    )
  }

  // Column borders, as % of the table width.
  const borders = widths
    .slice(0, -1)
    .reduce<number[]>((acc, w) => [...acc, (acc[acc.length - 1] ?? 0) + w], [])

  return (
    <div
      className='relative h-full w-full'
      ref={rootRef}
      style={{ outline: `${borderPx}px solid ${border}` }}
      onPointerDownCapture={(e) => {
        if (!cell) return
        if ((e.target as HTMLElement).tagName === 'TEXTAREA') return
        setCell(null)
      }}
    >
      {showHead && (
        <div
          className='flex'
          style={{
            backgroundColor: headStyles.backgroundColor || '#102C47',
            color: headStyles.fontColor || headStyles.textColor || '#FFFFFF',
            minHeight: layout.head * scale,
            ...fontCss(headStyles, scale, 'Helvetica-Bold'),
          }}
        >
          {head.map((_, col) =>
            renderCell(-1, col, fontCss(headStyles, scale, 'Helvetica-Bold')),
          )}
        </div>
      )}
      {layout.rows.map((rowMm, row) => (
        <div
          className='group/row relative flex'
          key={row}
          style={{
            backgroundColor:
              row % 2 === 1 && bodyStyles.alternateBackgroundColor
                ? bodyStyles.alternateBackgroundColor
                : bodyStyles.backgroundColor || '#FFFFFF',
            borderTop: `${borderPx}px solid ${border}`,
            color: bodyStyles.fontColor || bodyStyles.textColor || '#26384A',
            minHeight: rowMm * scale,
          }}
        >
          {head.map((_, col) =>
            renderCell(row, col, fontCss(bodyStyles, scale, 'Helvetica')),
          )}
          {interactive && !bound && rows.length > 1 && (
            // Strip joined to the row's left edge: the row stays hovered on
            // the way to the button, so it never hides before the click.
            <div
              className='absolute top-0 -left-7 z-30 flex h-full w-7 items-center justify-center'
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                aria-label={t`Remove row`}
                className='hidden size-5 items-center justify-center rounded-full border border-red-6 bg-white text-red-10 shadow-sm group-hover/row:flex hover:bg-red-3 active:scale-95'
                title={t`Remove row`}
                type='button'
                onClick={(e) => {
                  e.stopPropagation()
                  apply((cur) => removeTableRow(cur, row))
                }}
              >
                <Icon className='size-3' name='lucide:minus' />
              </button>
            </div>
          )}
        </div>
      ))}

      {bound && !preview && (
        <span className='pointer-events-none absolute right-1 bottom-0.5 rounded-sm bg-primary-3 px-1 text-[10px] text-primary-11'>
          {boundLabel || el.dataKey} · {t`rows at runtime`}
        </span>
      )}

      {interactive && (
        <>
          {/* Column borders: drag to resize, + to insert a column there. */}
          {borders.map((at, i) => (
            <div
              className='group/border absolute top-0 z-20 h-full w-2 -translate-x-1/2 cursor-col-resize'
              key={`b-${i}`}
              style={{ left: `${at}%` }}
              title={t`Drag to resize columns`}
              onPointerDown={(e) => startColumnResize(e, i)}
            >
              <div className='mx-auto h-full w-0.5 bg-primary-8 opacity-0 transition-opacity group-hover/border:opacity-100' />
              <button
                aria-label={t`Insert column`}
                className='absolute -top-6 left-1/2 hidden size-5 -translate-x-1/2 items-center justify-center rounded-full border border-primary-7 bg-white text-primary-11 shadow-sm group-hover/border:flex hover:bg-primary-3'
                title={t`Insert column here`}
                type='button'
                onClick={(e) => {
                  e.stopPropagation()
                  apply((cur) => addTableColumn(cur, t`Column`, i + 1))
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <Icon className='size-3' name='lucide:plus' />
              </button>
            </div>
          ))}

          {/* Row height: header row and body rows. */}
          {canResizeRows &&
            (showHead
              ? (['headStyles', 'bodyStyles'] as const)
              : (['bodyStyles'] as const)
            ).map((group) => {
              const top =
                group === 'headStyles'
                  ? layout.head
                  : layout.head + (layout.rows[0] ?? heights.body)
              return (
                <div
                  className='group/rowh absolute left-0 z-20 h-2 w-full -translate-y-1/2 cursor-row-resize'
                  key={group}
                  style={{ top: top * scale }}
                  title={
                    group === 'headStyles'
                      ? t`Drag to change the header row height`
                      : t`Drag to change the row height (all rows)`
                  }
                  onPointerDown={(e) => startRowResize(e, group)}
                >
                  <div className='my-auto h-0.5 w-full translate-y-[3px] bg-primary-8 opacity-0 transition-opacity group-hover/rowh:opacity-100' />
                </div>
              )
            })}

          {/* Add column at the end. */}
          <button
            aria-label={t`Add column`}
            className='absolute top-0 -right-7 z-20 flex w-5 items-center justify-center rounded-md border border-dashed border-primary-7 bg-white text-primary-11 shadow-sm transition-colors hover:bg-primary-3 active:scale-95'
            style={{ height: Math.max(layout.head, heights.body) * scale }}
            title={t`Add column`}
            type='button'
            onClick={(e) => {
              e.stopPropagation()
              apply((cur) => addTableColumn(cur, t`Column`))
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Icon className='size-3.5' name='lucide:plus' />
          </button>

          {/* Add row at the end (typed tables only). */}
          {!bound && (
            <button
              aria-label={t`Add row`}
              className='absolute -bottom-7 left-1/2 z-20 flex h-5 -translate-x-1/2 items-center gap-1 rounded-md border border-dashed border-primary-7 bg-white px-2 text-11 font-medium text-primary-11 shadow-sm transition-colors hover:bg-primary-3 active:scale-95'
              title={t`Add row`}
              type='button'
              onClick={(e) => {
                e.stopPropagation()
                apply((cur) => addTableRow(cur))
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Icon className='size-3' name='lucide:plus' />
              {t`Row`}
            </button>
          )}
        </>
      )}
    </div>
  )
}

import type { ClipboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { ColumnType } from '@/api/v6/agentData'
import IconButton from '@/components/base/button/IconButton'
import cn from '@/utils/cn'
import {
  duplicateRow,
  emptyRow,
  parsePasted,
  type TextRow,
} from '../../../utils/agentDataModel'
import GridInsert, { GRID_CELL, GRID_TABLE, GRID_TICK } from './GridInsert'
import { RowDelete, RowTick, SelectionBar, useRowSelection } from './GridRows'

export interface ColumnTools {
  onInsert: (index: number) => void
  onRemove: (index: number) => void
  onRename: (index: number, name: string) => void
  onType: (index: number, type: ColumnType) => void
}

export interface GridColumn {
  name: string
  label?: string
  /** Choices for a drop-down cell (value, label). */
  options?: Array<{ id: string; name: string }>
  /** A longer text (several lines). */
  tall?: boolean
  type?: ColumnType
}

interface Props {
  columns: GridColumn[]
  /** Messages by "row:column" and "row" (row numbers start at 1). */
  issues: Map<string, string>
  keys: string[]
  rows: TextRow[]
  /** Text for the Add button. */
  addLabel?: string
  /** When given, the column names and types are edited in the header and columns can be added or removed there. */
  columnTools?: ColumnTools
  disabled?: boolean
  onChange: (rows: TextRow[]) => void
}

const inputClass =
  'block w-full min-w-24 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none focus:border-primary-8 focus:bg-surface disabled:opacity-60'

/** A table you edit like a sheet: type in cells, paste several cells at once, add, duplicate and delete rows. */
export default function AgentDataGrid({
  addLabel,
  columns,
  columnTools,
  disabled,
  issues,
  keys,
  rows,
  onChange,
}: Props) {
  const { t } = useLingui()
  const addRow = addLabel ?? t`Add row`
  const { clear, selected, toggle, setAll } = useRowSelection<number>(
    rows.length,
  )
  const typeNames: Record<ColumnType, string> = {
    money: t`Money`,
    number: t`Number`,
    text: t`Text`,
    yes_no: t`Yes / No`,
  }
  const insertRow = (at: number) =>
    onChange([...rows.slice(0, at), emptyRow(columns), ...rows.slice(at)])

  const setCell = (r: number, name: string, value: string) =>
    onChange(rows.map((row, i) => (i === r ? { ...row, [name]: value } : row)))

  const pasteAt = (e: ClipboardEvent, r: number, c: number) => {
    const text = e.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return // a single value: the browser pastes it
    e.preventDefault()
    const grid = parsePasted(text)
    const next = rows.map((row) => ({ ...row }))
    grid.forEach((cells, dr) => {
      while (next.length <= r + dr) next.push(emptyRow(columns))
      cells.forEach((value, dc) => {
        const col = columns[c + dc]
        if (!col) return
        if (col.options) {
          const v = value.trim().toLowerCase()
          const hit = col.options.find(
            (o) => o.id === v || o.name.toLowerCase() === v,
          )
          if (hit) next[r + dr][col.name] = hit.id
        } else next[r + dr][col.name] = value
      })
    })
    onChange(next)
  }

  return (
    <div className='space-y-2' data-testid='agent-data-grid'>
      <SelectionBar
        count={selected.size}
        onClear={clear}
        onDelete={() => onChange(rows.filter((_, i) => !selected.has(i)))}
      />
      <div className='max-h-96 overflow-auto px-2.5 pb-2.5'>
        <table className={GRID_TABLE}>
          <thead className='sticky top-0 z-[3]'>
            <tr className='group/row'>
              <th className={cn(GRID_TICK, 'group/col py-2')}>
                <input
                  aria-label={t`Select all rows`}
                  checked={rows.length > 0 && selected.size === rows.length}
                  className='mx-auto block size-4 accent-primary-9'
                  disabled={disabled || !rows.length}
                  type='checkbox'
                  onChange={(e) =>
                    setAll(
                      rows.map((_, i) => i),
                      e.target.checked,
                    )
                  }
                />
                <GridInsert
                  axis='row'
                  disabled={disabled}
                  label={addRow}
                  testId={rows.length ? undefined : 'grid-add-row'}
                  onClick={() => insertRow(0)}
                />
                {columnTools ? (
                  <GridInsert
                    axis='column'
                    disabled={disabled}
                    label={t`Add column`}
                    onClick={() => columnTools.onInsert(0)}
                  />
                ) : null}
              </th>
              {columns.map((c, i) => (
                <th
                  key={columnTools ? i : c.name}
                  className={cn(
                    GRID_CELL,
                    'group/col px-3 py-2 align-middle text-12 font-semibold whitespace-nowrap text-gray-11',
                    columnTools && 'px-1.5 py-1.5 align-top',
                  )}
                >
                  {columnTools ? (
                    <>
                      <div className='flex items-center gap-0.5'>
                        <input
                          aria-label={t`Column ${i + 1} name`}
                          className={cn(inputClass, 'font-medium')}
                          disabled={disabled}
                          value={c.name}
                          onChange={(e) =>
                            columnTools.onRename(i, e.target.value)
                          }
                        />
                        {columns.length > 1 && !keys.includes(c.name) ? (
                          <IconButton
                            ariaLabel={t`Remove column ${i + 1}`}
                            color='gray'
                            disabled={disabled}
                            icon='lucide:x'
                            size='xs'
                            tooltip={t`Remove column`}
                            variant='ghost'
                            onClick={() => columnTools.onRemove(i)}
                          />
                        ) : null}
                      </div>
                      <select
                        aria-label={t`Column ${i + 1} type`}
                        className='rounded-md border border-transparent bg-transparent px-0.5 text-11 font-normal text-gray-10'
                        disabled={disabled}
                        value={c.type}
                        onChange={(e) =>
                          columnTools.onType(i, e.target.value as ColumnType)
                        }
                      >
                        {(Object.keys(typeNames) as ColumnType[]).map((k) => (
                          <option key={k} value={k}>
                            {typeNames[k]}
                          </option>
                        ))}
                      </select>
                      <GridInsert
                        axis='column'
                        disabled={disabled}
                        label={t`Add column`}
                        testId={
                          i === columns.length - 1
                            ? 'grid-add-column'
                            : undefined
                        }
                        onClick={() => columnTools.onInsert(i + 1)}
                      />
                    </>
                  ) : (
                    (c.label ?? c.name)
                  )}
                  {keys.includes(c.name) ? (
                    <span className='ml-1 text-primary-9' title={t`Key`}>
                      {t`(key)`}
                    </span>
                  ) : null}
                </th>
              ))}
              <th className={cn(GRID_CELL, 'w-16')} />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + 2}
                  className={cn(
                    GRID_CELL,
                    'rounded-b-lg border-l px-3 py-3 text-11 text-gray-9',
                  )}
                >
                  {t`No rows yet. Point at the header and press +, or paste cells from a sheet.`}
                </td>
              </tr>
            ) : null}
            {rows.map((row, r) => {
              const rowIssue = issues.get(`${r + 1}`)
              return (
                <tr
                  className={cn('group/row', rowIssue && 'bg-red-2')}
                  data-testid={`grid-row-${r}`}
                  key={r}
                >
                  <td className={GRID_TICK}>
                    <RowTick
                      checked={selected.has(r)}
                      disabled={disabled}
                      label={t`Select row ${r + 1}`}
                      shown={selected.size > 0}
                      onChange={() => toggle(r)}
                    />
                    <GridInsert
                      axis='row'
                      disabled={disabled}
                      label={addRow}
                      testId={
                        r === rows.length - 1 ? 'grid-add-row' : undefined
                      }
                      onClick={() => insertRow(r + 1)}
                    />
                  </td>
                  {columns.map((c, ci) => {
                    const problem = issues.get(`${r + 1}:${c.name}`)
                    return (
                      <td
                        key={c.name}
                        title={problem}
                        className={cn(
                          GRID_CELL,
                          'px-1.5 py-1.5 align-middle',
                          problem && 'bg-red-3',
                        )}
                      >
                        {c.options ? (
                          <select
                            aria-label={`${c.label ?? c.name} ${r + 1}`}
                            className={inputClass}
                            data-testid={`cell-${r}-${c.name}`}
                            disabled={disabled}
                            value={row[c.name] ?? ''}
                            onChange={(e) => setCell(r, c.name, e.target.value)}
                          >
                            {c.options.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name}
                              </option>
                            ))}
                          </select>
                        ) : c.tall ? (
                          <textarea
                            aria-label={`${c.label ?? c.name} ${r + 1}`}
                            className={cn(inputClass, 'min-w-48 resize-y')}
                            data-testid={`cell-${r}-${c.name}`}
                            disabled={disabled}
                            rows={2}
                            value={row[c.name] ?? ''}
                            onChange={(e) => setCell(r, c.name, e.target.value)}
                            onPaste={(e) => pasteAt(e, r, ci)}
                          />
                        ) : (
                          <input
                            aria-label={`${c.label ?? c.name} ${r + 1}`}
                            data-testid={`cell-${r}-${c.name}`}
                            disabled={disabled}
                            value={row[c.name] ?? ''}
                            className={cn(
                              inputClass,
                              (c.type === 'number' || c.type === 'money') &&
                                'text-right tabular-nums',
                            )}
                            onChange={(e) => setCell(r, c.name, e.target.value)}
                            onPaste={(e) => pasteAt(e, r, ci)}
                          />
                        )}
                      </td>
                    )
                  })}
                  <td
                    className={cn(
                      GRID_CELL,
                      'px-1 py-1.5 text-center align-middle whitespace-nowrap',
                    )}
                  >
                    <IconButton
                      ariaLabel={t`Duplicate row ${r + 1}`}
                      className='opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
                      color='gray'
                      disabled={disabled}
                      icon='lucide:copy'
                      size='xs'
                      tooltip={t`Duplicate row`}
                      variant='ghost'
                      onClick={() => onChange(duplicateRow(rows, r, keys))}
                    />
                    <RowDelete
                      disabled={disabled}
                      label={t`Delete row ${r + 1}`}
                      onClick={() => onChange(rows.filter((_, i) => i !== r))}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

import { useLingui } from '@lingui/react/macro'
import { type ClipboardEvent, useState } from 'react'
import type { ColumnType } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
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
  /** A search text kept by the screen (its box sits in the toolbar). Without it the grid shows its own box. */
  search?: string
  onChange: (rows: TextRow[]) => void
}

const isNumeric = (type?: ColumnType) => type === 'number' || type === 'money'

const inputClass =
  'block w-full min-w-24 rounded-md border border-transparent bg-transparent px-2 py-1.5 text-13 text-gray-12 outline-none focus:border-primary-8 focus:bg-surface disabled:opacity-60'

/** A table you edit like a sheet: type in cells, paste several cells at once, add, duplicate and delete rows. */
export default function AgentDataGrid({
  addLabel,
  columns,
  columnTools,
  disabled,
  issues,
  keys,
  rows,
  search,
  onChange,
}: Props) {
  const { t } = useLingui()
  const [query, setQuery] = useState('')
  const needle = (search ?? query).trim().toLowerCase()
  const matches = (row: TextRow) =>
    !needle ||
    Object.values(row).some((v) =>
      String(v ?? '')
        .toLowerCase()
        .includes(needle),
    )
  const hidden = needle ? rows.filter((r) => !matches(r)).length : 0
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
  const keyBadge = (
    <span
      className='text-10 inline-flex shrink-0 items-center gap-0.5 rounded-full bg-primary-3 px-1.5 py-px font-medium text-primary-11'
      title={t`Key: the column that is different on every row`}
    >
      <Icon className='size-3' name='lucide:key-round' />
      {t`Key`}
    </span>
  )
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
      {rows.length > 8 && search === undefined ? (
        <div className='flex items-center gap-2 px-2.5'>
          <input
            aria-label={t`Search rows`}
            className='w-56 rounded-md border border-gray-4 bg-surface px-2 py-1 text-12 outline-none focus:border-primary-8'
            data-testid='grid-search'
            placeholder={t`Search rows`}
            type='search'
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {needle ? (
            <span className='text-11 text-gray-10'>
              {t`Showing ${rows.length - hidden} of ${rows.length} rows`}
            </span>
          ) : null}
        </div>
      ) : null}
      {needle && search !== undefined ? (
        <p className='px-2.5 text-11 text-gray-10'>
          {t`Showing ${rows.length - hidden} of ${rows.length} rows`}
        </p>
      ) : null}
      <div className='max-h-96 [scrollbar-width:thin] [scrollbar-color:var(--gray-6)_transparent] overflow-auto px-2.5 pb-2.5'>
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
                    'group/col bg-gray-2 px-3 py-2 align-middle text-12 font-semibold whitespace-nowrap text-gray-11',
                    columnTools && 'min-w-40 px-1 py-1 align-middle',
                    keys.includes(c.name) && 'min-w-56',
                    isNumeric(c.type) && 'text-right',
                  )}
                >
                  {columnTools ? (
                    <>
                      <div className='relative flex items-center'>
                        <input
                          aria-label={t`Column ${i + 1} name`}
                          disabled={disabled}
                          value={c.name}
                          className={cn(
                            inputClass,
                            'py-0 leading-5 font-semibold text-gray-12',
                            isNumeric(c.type) && 'text-right',
                          )}
                          onChange={(e) =>
                            columnTools.onRename(i, e.target.value)
                          }
                        />
                        {columns.length > 1 && !keys.includes(c.name) ? (
                          <IconButton
                            ariaLabel={t`Remove column ${i + 1}`}
                            className='absolute top-1/2 right-0.5 -translate-y-1/2 bg-gray-2 opacity-0 group-hover/col:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'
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
                      <div
                        className={cn(
                          'flex items-center gap-1.5 px-1',
                          isNumeric(c.type) && 'justify-end',
                        )}
                      >
                        <span className='relative inline-flex items-center'>
                          <select
                            aria-label={t`Column ${i + 1} type`}
                            className='[field-sizing:content] max-w-full cursor-pointer appearance-none rounded-md border border-transparent bg-transparent py-0 pr-4 pl-1 text-11 leading-4 font-normal text-gray-10 hover:bg-gray-3 focus-visible:border-primary-8'
                            disabled={disabled}
                            value={c.type}
                            onChange={(e) =>
                              columnTools.onType(
                                i,
                                e.target.value as ColumnType,
                              )
                            }
                          >
                            {(Object.keys(typeNames) as ColumnType[]).map(
                              (k) => (
                                <option key={k} value={k}>
                                  {typeNames[k]}
                                </option>
                              ),
                            )}
                          </select>
                          <Icon
                            className='pointer-events-none absolute right-1 size-3 text-gray-9'
                            name='lucide:chevron-down'
                          />
                        </span>
                        {keys.includes(c.name) ? keyBadge : null}
                      </div>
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
                  {!columnTools && keys.includes(c.name) ? (
                    <span className='ml-1.5 align-middle'>{keyBadge}</span>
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
            {needle && hidden === rows.length ? (
              <tr>
                <td
                  className={cn(GRID_CELL, 'px-3 py-3 text-12 text-gray-10')}
                  colSpan={columns.length + 2}
                >
                  {t`No row matches “${search ?? query}”.`}
                </td>
              </tr>
            ) : null}
            {rows.map((row, r) => {
              if (!matches(row)) return null
              const rowIssue = issues.get(`${r + 1}`)
              return (
                <tr
                  data-testid={`grid-row-${r}`}
                  key={r}
                  className={cn(
                    'group/row transition-colors',
                    rowIssue ? 'bg-red-2' : 'hover:bg-gray-2',
                  )}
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
                          'px-1 py-1 align-middle',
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
                              isNumeric(c.type) && 'text-right tabular-nums',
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
                      className='opacity-40 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100'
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
      {disabled || needle ? null : (
        <Button
          className='ml-2.5'
          color='gray'
          icon='lucide:plus'
          label={addRow}
          size='xs'
          variant='ghost'
          onClick={() => insertRow(rows.length)}
        />
      )}
    </div>
  )
}

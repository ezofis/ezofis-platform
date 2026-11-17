import type { ClipboardEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { ColumnType } from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import cn from '@/utils/cn'
import {
  duplicateRow,
  emptyRow,
  parsePasted,
  type TextRow,
} from '../../../utils/agentDataModel'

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
  disabled?: boolean
  onChange: (rows: TextRow[]) => void
}

const inputClass =
  'w-full min-w-24 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none focus:border-primary-8 focus:bg-surface disabled:opacity-60'

/** A table you edit like a sheet: type in cells, paste several cells at once, add, duplicate and delete rows. */
export default function AgentDataGrid({
  addLabel,
  columns,
  disabled,
  issues,
  keys,
  rows,
  onChange,
}: Props) {
  const { t } = useLingui()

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
      <div className='max-h-96 overflow-auto rounded-lg border border-gray-3'>
        <table className='w-full border-collapse text-left'>
          <thead className='sticky top-0 z-[1] bg-surface-muted'>
            <tr>
              <th className='w-8 px-1 py-1.5 text-11 font-medium text-gray-9'>
                #
              </th>
              {columns.map((c) => (
                <th
                  className='px-1.5 py-1.5 text-11 font-medium whitespace-nowrap text-gray-10'
                  key={c.name}
                >
                  {c.label ?? c.name}
                  {keys.includes(c.name) ? (
                    <span className='ml-1 text-primary-9' title={t`Key`}>
                      {t`(key)`}
                    </span>
                  ) : null}
                </th>
              ))}
              <th className='w-16' />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  className='px-2 py-3 text-11 text-gray-9'
                  colSpan={columns.length + 2}
                >
                  {t`No rows yet. Add a row or paste cells from a sheet.`}
                </td>
              </tr>
            ) : null}
            {rows.map((row, r) => {
              const rowIssue = issues.get(`${r + 1}`)
              return (
                <tr
                  data-testid={`grid-row-${r}`}
                  key={r}
                  className={cn(
                    'border-t border-gray-3 align-top',
                    rowIssue && 'bg-red-2',
                  )}
                >
                  <td className='px-1 py-1 text-11 text-gray-9'>{r + 1}</td>
                  {columns.map((c, ci) => {
                    const problem = issues.get(`${r + 1}:${c.name}`)
                    return (
                      <td
                        className={cn('px-0.5 py-0.5', problem && 'bg-red-3')}
                        key={c.name}
                        title={problem}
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
                  <td className='px-0.5 py-0.5 whitespace-nowrap'>
                    <IconButton
                      ariaLabel={t`Duplicate row ${r + 1}`}
                      color='gray'
                      disabled={disabled}
                      icon='lucide:copy'
                      size='xs'
                      tooltip={t`Duplicate`}
                      variant='ghost'
                      onClick={() => onChange(duplicateRow(rows, r, keys))}
                    />
                    <IconButton
                      ariaLabel={t`Delete row ${r + 1}`}
                      color='red'
                      disabled={disabled}
                      icon='lucide:trash-2'
                      size='xs'
                      tooltip={t`Delete`}
                      variant='ghost'
                      onClick={() => onChange(rows.filter((_, i) => i !== r))}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <Button
        color='gray'
        data-testid='grid-add-row'
        disabled={disabled}
        icon='lucide:plus'
        label={addLabel ?? t`Add row`}
        size='xs'
        variant='outline'
        onClick={() => onChange([...rows, emptyRow(columns)])}
      />
    </div>
  )
}

import { useLingui } from '@lingui/react/macro'
import { type ClipboardEvent } from 'react'
import {
  fieldName,
  OUTPUT_TYPES,
  type OutputFieldType,
} from '@/api/v6/agentOutputFields'
import cn from '@/utils/cn'
import { parsePasted } from '../../../utils/agentDataModel'
import GridInsert, { GRID_CELL, GRID_TABLE, GRID_TICK } from './GridInsert'
import { RowDelete, RowTick, SelectionBar, useRowSelection } from './GridRows'

export interface NewField {
  description: string
  name: string
  type: OutputFieldType
}

export const blankFields = (count: number): NewField[] =>
  Array.from({ length: count }, () => ({
    description: '',
    name: '',
    type: 'string',
  }))

const HEADINGS = ['field', 'field name', 'name']

const typeFrom = (text: string): OutputFieldType => {
  if (/whole|integer/i.test(text)) return 'integer'
  if (/number|money|amount|decimal/i.test(text)) return 'number'
  if (/yes|boolean|true/i.test(text)) return 'boolean'
  return 'string'
}

/** Cells from a spreadsheet (field name, type, agent guidance) as field rows. */
export const fieldsFrom = (grid: string[][]): NewField[] =>
  (HEADINGS.includes((grid[0]?.[0] ?? '').trim().toLowerCase())
    ? grid.slice(1)
    : grid
  ).map(([name = '', type = '', description = '']) => ({
    description: description.trim().slice(0, 500),
    name: name.trim(),
    type: typeFrom(type),
  }))

const INPUT =
  'block w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none hover:border-gray-4 focus:border-primary-8 focus:bg-surface'
const HEAD = `${GRID_CELL} px-3 py-2 text-left align-middle text-12 font-semibold text-gray-11`
const CELL = `${GRID_CELL} px-1.5 py-1.5 align-middle`

/** The fields of a new field table, typed or pasted like a sheet. */
export default function NewFieldGrid({
  rows,
  onChange,
}: {
  rows: NewField[]
  onChange: (rows: NewField[]) => void
}) {
  const { t } = useLingui()
  const { clear, selected, toggle, setAll } = useRowSelection<number>(
    rows.length,
  )
  const typeNames: Record<OutputFieldType, string> = {
    boolean: t`Yes or no`,
    integer: t`Whole number`,
    number: t`Number`,
    string: t`Text`,
  }

  const change = (at: number, patch: Partial<NewField>) =>
    onChange(rows.map((r, i) => (i === at ? { ...r, ...patch } : r)))
  const insert = (at: number) =>
    onChange([...rows.slice(0, at), ...blankFields(1), ...rows.slice(at)])

  /** A pasted block fills the rows from this one down. */
  const paste = (e: ClipboardEvent, at: number) => {
    const text = e.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return // a single value: the browser pastes it
    e.preventDefault()
    const pasted = fieldsFrom(parsePasted(text))
    onChange([
      ...rows.slice(0, at),
      ...pasted,
      ...rows.slice(at + pasted.length),
    ])
  }

  return (
    <>
      <SelectionBar
        count={selected.size}
        onClear={clear}
        onDelete={() => onChange(rows.filter((_, i) => !selected.has(i)))}
      />
      <div className='max-h-96 overflow-auto px-2.5 pb-2.5'>
        <table className={GRID_TABLE} data-testid='new-fields-table'>
          <thead className='sticky top-0 z-[3]'>
            <tr className='group/row'>
              <th className={GRID_TICK} scope='col'>
                <input
                  aria-label={t`Select all fields`}
                  checked={rows.length > 0 && selected.size === rows.length}
                  className='mx-auto block size-4 accent-primary-9'
                  disabled={!rows.length}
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
                  label={t`Add field`}
                  onClick={() => insert(0)}
                />
              </th>
              {[t`Field`, t`Type`, t`Agent guidance`].map((h) => (
                <th className={HEAD} key={h} scope='col'>
                  {h}
                </th>
              ))}
              <th className={cn(HEAD, 'w-10')} scope='col'>
                <span className='sr-only'>{t`Remove`}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr className='group/row' key={r}>
                <td className={GRID_TICK}>
                  <RowTick
                    checked={selected.has(r)}
                    label={t`Select row ${r + 1}`}
                    shown={selected.size > 0}
                    onChange={() => toggle(r)}
                  />
                  <GridInsert
                    axis='row'
                    label={t`Add field`}
                    testId={r === rows.length - 1 ? 'new-add-field' : undefined}
                    onClick={() => insert(r + 1)}
                  />
                </td>
                <td className={cn(CELL, 'w-56')}>
                  <input
                    aria-label={t`Name of field ${r + 1}`}
                    className={cn(INPUT, 'font-mono')}
                    data-testid={`new-field-name-${r}`}
                    value={row.name}
                    onBlur={() => change(r, { name: fieldName(row.name) })}
                    onChange={(e) => change(r, { name: e.target.value })}
                    onPaste={(e) => paste(e, r)}
                  />
                </td>
                <td className={cn(CELL, 'w-32')}>
                  <select
                    aria-label={t`Type of field ${r + 1}`}
                    className={INPUT}
                    data-testid={`new-field-type-${r}`}
                    value={row.type}
                    onChange={(e) =>
                      change(r, { type: e.target.value as OutputFieldType })
                    }
                  >
                    {OUTPUT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {typeNames[type]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className={CELL}>
                  <input
                    aria-label={t`Agent guidance for field ${r + 1}`}
                    className={cn(INPUT, 'min-w-64')}
                    data-testid={`new-field-note-${r}`}
                    maxLength={500}
                    placeholder={t`Describe what to look for`}
                    value={row.description}
                    onChange={(e) => change(r, { description: e.target.value })}
                  />
                </td>
                <td className={cn(CELL, 'w-10 text-center')}>
                  <RowDelete
                    label={t`Delete row ${r + 1}`}
                    onClick={() => onChange(rows.filter((_, i) => i !== r))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

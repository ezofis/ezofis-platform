import { useLingui } from '@lingui/react/macro'
import { type ChangeEvent, type ClipboardEvent, useRef, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type ColumnType,
} from '@/api/v6/agentData'
import { fieldName } from '@/api/v6/agentOutputFields'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import {
  columnNameProblem,
  guessType,
  parsePasted,
  tableNameFrom,
} from '../../../utils/agentDataModel'
import CopyAgentFields from './CopyAgentFields'
import DynamicTablePicker from './DynamicTablePicker'
import GridInsert, { GRID_CELL, GRID_TABLE, GRID_TICK } from './GridInsert'
import { RowDelete, RowTick, SelectionBar, useRowSelection } from './GridRows'
import NewFieldGrid, {
  blankFields,
  fieldsFrom,
  type NewField,
} from './NewFieldGrid'

interface Col {
  name: string
  type: ColumnType
}

/** Rows shown while building; every row is saved. */
const SHOWN = 100
const BLANK_ROWS = 3

const blankRows = (width: number, count = BLANK_ROWS) =>
  Array.from({ length: count }, () => Array<string>(width).fill(''))

const inputClass =
  'w-full min-w-28 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none focus:border-primary-8 focus:bg-surface'

/** A new table, built on one screen: type in it like a sheet, paste a block of cells, or upload a file. */
export default function NewAgentTable({
  dynamic,
  fields,
  initialName = '',
  slug,
  onCancel,
  onCreated,
}: {
  /** Offers the Dynamic type: a table of Settings the agent reads. */
  dynamic?: {
    linked: string[]
    onAdd: (table: { id: string; name: string }) => Promise<void>
  }
  /** Offers the Field type: a new table of fields the agent gives back. */
  fields?: {
    taken: string[]
    onCreate: (name: string, rows: NewField[]) => void
  }
  /** Starts with this name: a table the agent already names but that has no data yet. */
  initialName?: string
  slug: string
  onCancel: () => void
  onCreated: (name: string) => void
}) {
  const { t } = useLingui()
  const [name, setName] = useState(initialName)
  const [asFields, setAsFields] = useState(false)
  const [asDynamic, setAsDynamic] = useState(false)
  const [cols, setCols] = useState<Col[]>([
    { name: 'Code', type: 'text' },
    { name: 'Description', type: 'text' },
  ])
  const [rows, setRows] = useState<string[][]>(() => blankRows(2))
  const [key, setKey] = useState(0)
  const [fieldRows, setFieldRows] = useState(() => blankFields(BLANK_ROWS))
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const { clear, selected, toggle, setAll } = useRowSelection<number>(
    rows.length,
  )
  // A field table is a group of the output, so its name follows the field name rules.
  const saveName = asFields ? fieldName(name) : tableNameFrom(name)
  const nameTaken = asFields && Boolean(fields?.taken.includes(saveName))
  const filled = rows.filter((r) => r.some((c) => c.trim()))
  const newFields = fieldRows
    .filter((r) => r.name.trim() || r.description.trim())
    .map((r) => ({ ...r, name: fieldName(r.name) }))
  const fieldNames = newFields.map((r) => r.name)
  const twice = fieldNames.find((n, i) => n && fieldNames.indexOf(n) !== i)
  const fieldProblem = fieldNames.includes('')
    ? t`Name every field that has a description. A name needs a letter.`
    : twice
      ? t`${twice} is listed twice.`
      : ''
  const typeNames: Record<ColumnType, string> = {
    money: t`Money`,
    number: t`Number`,
    text: t`Text`,
    yes_no: t`Yes / No`,
  }
  const columnProblem = cols
    .map((c, i) =>
      columnNameProblem(
        c.name,
        cols.filter((_, j) => j !== i).map((x) => x.name),
      ),
    )
    .find(Boolean)

  /** A whole table (first line = column names) replaces what is on screen. */
  const fill = (grid: string[][]) => {
    if (!grid.length) return
    const [head, ...body] = grid
    const width = Math.max(...grid.map((r) => r.length))
    const next = Array.from({ length: width }, (_, i) => {
      const column = (head[i] ?? '').trim() || `Column ${i + 1}`
      return {
        name: column,
        // the first column finds the row, so it stays text ("00123" is a code, not a number)
        type:
          i === 0
            ? ('text' as const)
            : guessType(
                column,
                body.map((r) => r[i] ?? ''),
              ),
      }
    })
    setCols(next)
    setKey(0)
    setRows(
      body.length
        ? body.map((r) => next.map((_, i) => r[i] ?? ''))
        : blankRows(width),
    )
    setProblems([])
  }

  const takeFile = (grid: string[][]) => {
    if (asFields) setFieldRows(fieldsFrom(grid))
    else fill(grid)
  }

  const insertRow = (at: number) =>
    setRows([
      ...rows.slice(0, at),
      ...blankRows(cols.length, 1),
      ...rows.slice(at),
    ])
  const insertColumn = (at: number) => {
    let n = cols.length + 1
    while (cols.some((c) => c.name === `Column ${n}`)) n += 1
    setCols([
      ...cols.slice(0, at),
      { name: `Column ${n}`, type: 'text' },
      ...cols.slice(at),
    ])
    setRows(rows.map((r) => [...r.slice(0, at), '', ...r.slice(at)]))
    if (at <= key) setKey(key + 1)
  }

  const pasteAt = (e: ClipboardEvent, row: number, col: number) => {
    const text = e.clipboardData.getData('text')
    if (!/[\t\n]/.test(text.trim())) return // a single value: the browser pastes it
    e.preventDefault()
    const grid = parsePasted(text)
    // pasted at the start of an empty table: it is the whole table, headings first
    if (col === 0 && row <= 0 && !filled.length && grid.length > 1) {
      fill(grid)
      return
    }
    const width = Math.max(
      cols.length,
      col + Math.max(...grid.map((r) => r.length)),
    )
    const next = rows.map((r) => [...r])
    const start = Math.max(row, 0)
    grid.forEach((cells, dr) => {
      while (next.length <= start + dr) next.push(Array(width).fill(''))
      cells.forEach((value, dc) => {
        next[start + dr][col + dc] = value
      })
    })
    setCols([
      ...cols,
      ...Array.from({ length: width - cols.length }, (_, i) => ({
        name: `Column ${cols.length + i + 1}`,
        type: 'text' as const,
      })),
    ])
    setRows(
      next.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? '')),
    )
  }

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0]
    e.target.value = ''
    if (!picked) return
    try {
      const grid = await readFile(picked)
      if (!grid.length) throw new Error('empty')
      takeFile(grid)
      if (!name.trim()) setName(picked.name.replace(/\.[^.]+$/, ''))
    } catch {
      setProblems([t`That file could not be read. Use Excel or CSV.`])
    }
  }

  const create = async () => {
    if (asFields) {
      fields?.onCreate(saveName, newFields)
      return
    }
    setBusy(true)
    setProblems([])
    try {
      await agentDataApi.createTable(slug, {
        columns: cols,
        key_columns: [cols[key].name],
        name: saveName,
        rows: filled.map((r) =>
          Object.fromEntries(cols.map((c, i) => [c.name, r[i] ?? ''])),
        ),
      })
      onCreated(saveName)
    } catch (e) {
      setProblems(
        e instanceof AgentDataIssues
          ? e.issues.map((i) => i.message)
          : [t`The table could not be created.`],
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='space-y-3' data-testid='agent-table-new-form'>
      {asDynamic ? null : (
        <InputText
          className='max-w-sm'
          data-testid='new-table-name'
          label={t`Table name`}
          placeholder={t`Price book`}
          value={name}
          autoFocus
          description={
            saveName && saveName !== name
              ? t`The agent will call it ${saveName}`
              : undefined
          }
          onChange={setName}
        />
      )}

      <div
        aria-label={t`Table type`}
        className='flex flex-wrap gap-2'
        role='group'
      >
        {fields ? (
          <Button
            aria-pressed={asFields}
            color={asFields ? 'primary' : 'gray'}
            data-testid='new-table-field'
            icon='lucide:list'
            label={t`Field`}
            size='xs'
            variant={asFields ? 'solid' : 'outline'}
            onClick={() => {
              setAsFields(true)
              setAsDynamic(false)
            }}
          />
        ) : null}
        <Button
          aria-pressed={!asFields && !asDynamic}
          color={asFields || asDynamic ? 'gray' : 'primary'}
          data-testid='new-table-lookup'
          icon='lucide:table'
          label={t`Lookup`}
          size='xs'
          variant={asFields || asDynamic ? 'outline' : 'solid'}
          onClick={() => {
            setAsFields(false)
            setAsDynamic(false)
          }}
        />
        {dynamic ? (
          <Button
            aria-pressed={asDynamic}
            color={asDynamic ? 'primary' : 'gray'}
            data-testid='new-table-dynamic'
            icon='lucide:refresh-cw'
            label={t`Dynamic`}
            size='xs'
            variant={asDynamic ? 'solid' : 'outline'}
            onClick={() => {
              setAsDynamic(true)
              setAsFields(false)
            }}
          />
        ) : null}
      </div>
      <p className='text-11 text-gray-9'>
        {asDynamic
          ? t`Dynamic: a shared table from Settings that people and systems keep up to date.`
          : asFields
            ? t`Field: a set of details the agent gives back, one per row.`
            : t`Lookup: a list the agent searches, such as a price book.`}
      </p>
      {asDynamic && dynamic ? (
        <DynamicTablePicker
          linked={dynamic.linked}
          onAdd={dynamic.onAdd}
          onCancel={onCancel}
        />
      ) : null}
      {nameTaken ? (
        <p className='text-12 text-red-10' role='alert'>
          {t`The agent already uses this name. Choose another.`}
        </p>
      ) : null}

      {asDynamic ? null : (
        <>
          <div className='space-y-2'>
            <div className='flex flex-wrap items-center gap-2'>
              <Button
                color='gray'
                icon='lucide:upload'
                label={t`Upload Excel or CSV`}
                size='xs'
                variant='outline'
                onClick={() => file.current?.click()}
              />
              <input
                accept='.csv,.tsv,.txt,.xlsx,.xls,.xlsm'
                className='hidden'
                data-testid='new-table-file'
                ref={file}
                type='file'
                onChange={(e) => void upload(e)}
              />
              {asFields ? (
                <CopyAgentFields
                  slug={slug}
                  onCopy={(table, copied) => {
                    setFieldRows(copied)
                    if (!name.trim()) setName(table)
                  }}
                />
              ) : null}
              <span className='text-11 text-gray-9'>
                {asFields
                  ? t`Or paste a list from your spreadsheet: field name, type, agent guidance.`
                  : t`Or copy cells from your spreadsheet, with the column names, and paste them into the first box.`}
              </span>
            </div>

            {asFields ? (
              <NewFieldGrid rows={fieldRows} onChange={setFieldRows} />
            ) : (
              <>
                <SelectionBar
                  count={selected.size}
                  onClear={clear}
                  onDelete={() =>
                    setRows(rows.filter((_, i) => !selected.has(i)))
                  }
                />
                <div className='max-h-96 overflow-auto px-2.5 pb-2.5'>
                  <table className={GRID_TABLE}>
                    <thead className='sticky top-0 z-[3]'>
                      <tr className='group/row'>
                        <th className={cn(GRID_TICK, 'group/col py-2')}>
                          <input
                            aria-label={t`Select all rows`}
                            className='mx-auto block size-4 accent-primary-9'
                            disabled={!rows.length}
                            type='checkbox'
                            checked={
                              rows.length > 0 && selected.size === rows.length
                            }
                            onChange={(e) =>
                              setAll(
                                rows.map((_, i) => i),
                                e.target.checked,
                              )
                            }
                          />
                          <GridInsert
                            axis='row'
                            label={t`Add row`}
                            testId={rows.length ? undefined : 'new-add-row'}
                            onClick={() => insertRow(0)}
                          />
                          <GridInsert
                            axis='column'
                            label={t`Add column`}
                            onClick={() => insertColumn(0)}
                          />
                        </th>
                        {cols.map((c, i) => (
                          <th
                            key={i}
                            className={cn(
                              GRID_CELL,
                              'group/col px-1.5 py-1.5 align-top',
                            )}
                          >
                            <div className='flex items-center gap-0.5'>
                              <input
                                aria-label={t`Column ${i + 1} name`}
                                className={cn(inputClass, 'font-medium')}
                                data-testid={`new-col-${i}`}
                                value={c.name}
                                onChange={(e) =>
                                  setCols(
                                    cols.map((x, j) =>
                                      j === i
                                        ? { ...x, name: e.target.value }
                                        : x,
                                    ),
                                  )
                                }
                                onPaste={(e) => pasteAt(e, -1, i)}
                              />
                              {cols.length > 1 ? (
                                <IconButton
                                  ariaLabel={t`Remove column ${i + 1}`}
                                  color='gray'
                                  icon='lucide:x'
                                  size='xs'
                                  tooltip={t`Remove column`}
                                  variant='ghost'
                                  onClick={() => {
                                    setCols(cols.filter((_, j) => j !== i))
                                    setRows(
                                      rows.map((r) =>
                                        r.filter((_, j) => j !== i),
                                      ),
                                    )
                                    setKey(
                                      key > i ? key - 1 : key === i ? 0 : key,
                                    )
                                  }}
                                />
                              ) : null}
                            </div>
                            <select
                              aria-label={t`Column ${i + 1} type`}
                              className='rounded-md border border-transparent bg-transparent px-0.5 text-11 font-normal text-gray-10'
                              value={c.type}
                              onChange={(e) =>
                                setCols(
                                  cols.map((x, j) =>
                                    j === i
                                      ? {
                                          ...x,
                                          type: e.target.value as ColumnType,
                                        }
                                      : x,
                                  ),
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
                            <GridInsert
                              axis='column'
                              label={t`Add column`}
                              onClick={() => insertColumn(i + 1)}
                            />
                          </th>
                        ))}
                        <th className={cn(GRID_CELL, 'w-10')} />
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, SHOWN).map((row, r) => (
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
                              label={t`Add row`}
                              testId={
                                r === rows.length - 1
                                  ? 'new-add-row'
                                  : undefined
                              }
                              onClick={() => insertRow(r + 1)}
                            />
                          </td>
                          {cols.map((c, i) => (
                            <td
                              key={i}
                              className={cn(
                                GRID_CELL,
                                'px-1.5 py-1.5 align-middle',
                              )}
                            >
                              <input
                                aria-label={`${c.name} ${r + 1}`}
                                data-testid={`new-cell-${r}-${i}`}
                                value={row[i] ?? ''}
                                className={cn(
                                  inputClass,
                                  (c.type === 'number' || c.type === 'money') &&
                                    'text-right tabular-nums',
                                )}
                                onChange={(e) =>
                                  setRows(
                                    rows.map((x, j) =>
                                      j === r
                                        ? cols.map((_, k) =>
                                            k === i
                                              ? e.target.value
                                              : (x[k] ?? ''),
                                          )
                                        : x,
                                    ),
                                  )
                                }
                                onPaste={(e) => pasteAt(e, r, i)}
                              />
                            </td>
                          ))}
                          <td
                            className={cn(
                              GRID_CELL,
                              'px-1 text-center align-middle',
                            )}
                          >
                            <RowDelete
                              label={t`Delete row ${r + 1}`}
                              onClick={() =>
                                setRows(rows.filter((_, j) => j !== r))
                              }
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className='flex flex-wrap items-center justify-end gap-2'>
                  <label className='flex items-center gap-1 text-12 text-gray-11'>
                    {t`Find rows by`}
                    <select
                      className='rounded-md border border-gray-4 px-1 py-1 text-12'
                      data-testid='new-table-key'
                      value={key}
                      onChange={(e) => setKey(Number(e.target.value))}
                    >
                      {cols.map((c, i) => (
                        <option key={i} value={i}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {rows.length > SHOWN ? (
                  <p className='text-11 text-gray-9'>
                    {t`Showing the first ${SHOWN} of ${rows.length} rows. All of them are saved.`}
                  </p>
                ) : null}
              </>
            )}
          </div>

          {problems.length || (asFields ? fieldProblem : columnProblem) ? (
            <ul
              className='list-disc space-y-0.5 pl-4 text-12 text-red-10'
              data-testid='new-table-problems'
              role='alert'
            >
              {(problems.length
                ? problems
                : [asFields ? fieldProblem : columnProblem]
              )
                .slice(0, 8)
                .map((p) => (
                  <li key={p}>{p}</li>
                ))}
            </ul>
          ) : null}
          <div className='flex gap-2'>
            <Button
              data-testid='new-table-create'
              size='xs'
              disabled={
                busy ||
                !saveName ||
                nameTaken ||
                !!(asFields ? fieldProblem : columnProblem)
              }
              label={
                asFields && newFields.length
                  ? t`Create table with ${newFields.length} fields`
                  : !asFields && filled.length
                    ? t`Create table with ${filled.length} rows`
                    : t`Create table`
              }
              onClick={() => void create()}
            />
            <Button
              color='gray'
              label={t`Cancel`}
              size='xs'
              variant='ghost'
              onClick={onCancel}
            />
          </div>
        </>
      )}
    </div>
  )
}

async function readFile(file: File): Promise<string[][]> {
  if (!/\.xls[xm]?$/i.test(file.name)) return parsePasted(await file.text())
  const XLSX = await import('xlsx')
  const book = XLSX.read(await file.arrayBuffer())
  const sheet = book.Sheets[book.SheetNames[0]]
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    defval: '',
    header: 1,
    raw: false,
  })
  return grid
    .map((r) => r.map((c) => String(c ?? '').trim()))
    .filter((r) => r.some(Boolean))
}

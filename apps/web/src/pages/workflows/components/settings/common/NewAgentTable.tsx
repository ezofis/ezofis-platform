import { useLingui } from '@lingui/react/macro'
import { type ChangeEvent, type ClipboardEvent, useRef, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type ColumnType,
  type DataOverview,
} from '@/api/v6/agentData'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import cn from '@/utils/cn'
import {
  columnNameProblem,
  guessType,
  parsePasted,
  tableNameFrom,
} from '../../../utils/agentDataModel'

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
  slug,
  templates,
  onCancel,
  onCreated,
  onFields,
}: {
  slug: string
  templates: DataOverview['templates']
  onCancel: () => void
  onCreated: (name: string) => void
  /** Choosing the Field type goes to the agent's one Fields table. */
  onFields?: () => void
}) {
  const { t } = useLingui()
  const [name, setName] = useState('')
  const [rules, setRules] = useState(false)
  const [cols, setCols] = useState<Col[]>([
    { name: 'Code', type: 'text' },
    { name: 'Description', type: 'text' },
  ])
  const [rows, setRows] = useState<string[][]>(() => blankRows(2))
  const [key, setKey] = useState(0)
  const [template, setTemplate] = useState(templates[0]?.id ?? '')
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const saveName = tableNameFrom(name)
  const filled = rows.filter((r) => r.some((c) => c.trim()))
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
      fill(grid)
      if (!name.trim()) setName(picked.name.replace(/\.[^.]+$/, ''))
    } catch {
      setProblems([t`That file could not be read. Use Excel or CSV.`])
    }
  }

  const create = async () => {
    setBusy(true)
    setProblems([])
    try {
      if (rules)
        await agentDataApi.createTable(slug, { name: saveName, template })
      else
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
      <label className='block space-y-0.5'>
        <span className='text-12 font-medium text-gray-12'>{t`Table name`}</span>
        <input
          className='w-full max-w-sm rounded-md border border-gray-4 px-2 py-1.5 text-13'
          data-testid='new-table-name'
          placeholder={t`Price book`}
          value={name}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        {saveName && saveName !== name ? (
          <span className='block text-11 text-gray-9'>
            {t`The agent will call it ${saveName}`}
          </span>
        ) : null}
      </label>

      <div
        aria-label={t`Table type`}
        className='flex flex-wrap gap-2'
        role='group'
      >
        {onFields ? (
          <Button
            color='gray'
            data-testid='new-table-field'
            icon='lucide:list'
            label={t`Field`}
            size='xs'
            variant='outline'
            onClick={onFields}
          />
        ) : null}
        <Button
          aria-pressed={!rules}
          color={rules ? 'gray' : 'primary'}
          icon='lucide:table'
          label={t`Lookup`}
          size='xs'
          variant={rules ? 'outline' : 'solid'}
          onClick={() => setRules(false)}
        />
        {templates.length ? (
          <Button
            aria-pressed={rules}
            color={rules ? 'primary' : 'gray'}
            data-testid='new-table-rules'
            icon='lucide:list-checks'
            label={t`Policy`}
            size='xs'
            variant={rules ? 'solid' : 'outline'}
            onClick={() => setRules(true)}
          />
        ) : null}
      </div>
      <p className='text-11 text-gray-9'>
        {rules
          ? t`Policy: which options are allowed, filled from a template.`
          : t`Lookup: a list the agent searches, such as a price book.`}
        {onFields
          ? ` ${t`Field opens the Fields table, where you add what the agent gives back.`}`
          : ''}
      </p>

      {rules ? (
        <div className='space-y-1 text-12 text-gray-11'>
          {templates.length > 1 ? (
            <select
              aria-label={t`Template`}
              className='rounded-md border border-gray-4 px-1 py-1 text-12'
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
            >
              {templates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
          ) : null}
          <p className='text-11 text-gray-9'>
            {templates.find((x) => x.id === template)?.description}
          </p>
        </div>
      ) : (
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
            <span className='text-11 text-gray-9'>
              {t`Or copy cells from your spreadsheet, with the column names, and paste them into the first box.`}
            </span>
          </div>

          <div className='max-h-96 overflow-auto rounded-lg border border-gray-3'>
            <table className='w-full border-collapse text-left'>
              <thead className='sticky top-0 z-[1] bg-surface-muted'>
                <tr>
                  {cols.map((c, i) => (
                    <th className='px-1 py-1 align-top' key={i}>
                      <div className='flex items-center gap-0.5'>
                        <input
                          aria-label={t`Column ${i + 1} name`}
                          className={cn(inputClass, 'font-medium')}
                          data-testid={`new-col-${i}`}
                          value={c.name}
                          onChange={(e) =>
                            setCols(
                              cols.map((x, j) =>
                                j === i ? { ...x, name: e.target.value } : x,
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
                                rows.map((r) => r.filter((_, j) => j !== i)),
                              )
                              setKey(key > i ? key - 1 : key === i ? 0 : key)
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
                                ? { ...x, type: e.target.value as ColumnType }
                                : x,
                            ),
                          )
                        }
                      >
                        {(Object.keys(typeNames) as ColumnType[]).map((k) => (
                          <option key={k} value={k}>
                            {typeNames[k]}
                          </option>
                        ))}
                      </select>
                    </th>
                  ))}
                  <th className='w-10 px-1 py-1 align-top'>
                    <IconButton
                      ariaLabel={t`Add column`}
                      color='gray'
                      icon='lucide:plus'
                      size='xs'
                      tooltip={t`Add column`}
                      variant='ghost'
                      onClick={() => {
                        setCols([
                          ...cols,
                          { name: `Column ${cols.length + 1}`, type: 'text' },
                        ])
                        setRows(rows.map((r) => [...r, '']))
                      }}
                    />
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, SHOWN).map((row, r) => (
                  <tr className='border-t border-gray-3' key={r}>
                    {cols.map((c, i) => (
                      <td className='px-0.5 py-0.5' key={i}>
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
                                      k === i ? e.target.value : (x[k] ?? ''),
                                    )
                                  : x,
                              ),
                            )
                          }
                          onPaste={(e) => pasteAt(e, r, i)}
                        />
                      </td>
                    ))}
                    <td className='px-1'>
                      <IconButton
                        ariaLabel={t`Delete row ${r + 1}`}
                        color='gray'
                        icon='lucide:trash-2'
                        size='xs'
                        tooltip={t`Delete`}
                        variant='ghost'
                        onClick={() => setRows(rows.filter((_, j) => j !== r))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className='flex flex-wrap items-center justify-between gap-2'>
            <Button
              color='gray'
              icon='lucide:plus'
              label={t`Add row`}
              size='xs'
              variant='outline'
              onClick={() => setRows([...rows, ...blankRows(cols.length, 1)])}
            />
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
        </div>
      )}

      {problems.length || (!rules && columnProblem) ? (
        <ul
          className='list-disc space-y-0.5 pl-4 text-12 text-red-10'
          data-testid='new-table-problems'
          role='alert'
        >
          {(problems.length ? problems : [columnProblem])
            .slice(0, 8)
            .map((p) => (
              <li key={p}>{p}</li>
            ))}
        </ul>
      ) : null}
      <div className='flex gap-2'>
        <Button
          data-testid='new-table-create'
          disabled={busy || !saveName || (!rules && !!columnProblem)}
          size='xs'
          label={
            !rules && filled.length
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

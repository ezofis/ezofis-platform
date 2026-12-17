import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  agentDataApi,
  AgentDataIssues,
  type DataColumn,
  type TableModel,
} from '@/api/v6/agentData'
import { AgentConflictError } from '@/api/v6/agentDraft'
import { lookupCsv } from '@/api/v6/lookupToDynamic'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import {
  checkRows,
  columnNameProblem,
  issueIndex,
  sameRows,
  type TextRow,
  toTextRows,
} from '../../../utils/agentDataModel'
import AgentDataGrid from './AgentDataGrid'
import AgentDataHistory from './AgentDataHistory'
import AgentDataPasteDialog from './AgentDataPasteDialog'
import AgentDataSaveBar, { type DataSaveState } from './AgentDataSaveBar'
import { AgentLoading } from './AgentStates'
import AgentVariantRules from './AgentVariantRules'

interface Props {
  name: string
  slug: string
  /** A spot in the table's header row: the Remove button goes there when given (else in the toolbar). */
  actionsSlot?: HTMLElement | null
  disabled?: boolean
  gated?: boolean
  /** Names of the agent's other tables (price tables for the rule test). */
  otherTables?: string[]
  /** The table or its rows changed on the server (list refresh). */
  onChanged: () => void
  onClose: () => void
  /** The rows could not be loaded (or loaded again): what depends on the rows should not be offered. */
  onLoadFailed?: (failed: boolean) => void
}

/** One table: columns, key, rows in a grid, paste from a sheet, history. A template table (option rules) shows the rule form instead. */
export default function AgentTableEditor({
  actionsSlot,
  disabled,
  gated,
  name,
  otherTables = [],
  slug,
  onChanged,
  onClose,
  onLoadFailed,
}: Props) {
  const { t } = useLingui()
  const [model, setModel] = useState<TableModel | null>(null)
  const [columns, setColumns] = useState<DataColumn[]>([])
  const [keys, setKeys] = useState<string[]>([])
  const [rows, setRows] = useState<TextRow[]>([])
  const [note, setNote] = useState('')
  const [state, setState] = useState<DataSaveState>({ kind: 'idle' })
  const [loadError, setLoadError] = useState(false)
  const [search, setSearch] = useState('')
  // The search shows as an icon; it opens into a box when pressed.
  const [searchOpen, setSearchOpen] = useState(false)
  const [paste, setPaste] = useState(false)
  const [history, setHistory] = useState(false)
  const [remove, setRemove] = useState(false)

  const adopt = useCallback((m: TableModel) => {
    setModel(m)
    setColumns(m.columns)
    setKeys(m.key_columns)
    setRows(toTextRows(m.rows, m.columns))
  }, [])

  // Only the newest load may set the state. An identical request cancels the one before it (and in development
  // the screen asks twice), and that cancelled one must not show "could not be loaded".
  const latest = useRef(0)
  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const loaded = await agentDataApi.getTable(slug, name)
      if (mine !== latest.current) return
      adopt(loaded)
      setLoadError(false)
    } catch {
      if (mine === latest.current) setLoadError(true)
    }
  }, [adopt, slug, name])

  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    onLoadFailed?.(loadError)
  }, [loadError, onLoadFailed])

  const original = useMemo(
    () => (model ? toTextRows(model.rows, model.columns) : []),
    [model],
  )
  const dirty =
    !!model &&
    (!sameRows(rows, original) ||
      JSON.stringify(columns) !== JSON.stringify(model.columns) ||
      JSON.stringify(keys) !== JSON.stringify(model.key_columns))
  const local = useMemo(
    () => checkRows(columns, keys, rows),
    [columns, keys, rows],
  )
  const issues = useMemo(
    () =>
      issueIndex([...local, ...(state.kind === 'invalid' ? state.issues : [])]),
    [local, state],
  )

  const save = async () => {
    if (!model) return
    if (local.length) {
      setState({ issues: local, kind: 'invalid' })
      return
    }
    setState({ kind: 'saving' })
    try {
      const out = await agentDataApi.saveTable(slug, name, model.etag, {
        columns,
        key_columns: keys,
        note: note.trim() || undefined,
        rows: rows as never,
      })
      if (out.table) adopt(out.table)
      setNote('')
      setState({ kind: 'saved', live: out.live, revision: out.revision })
      onChanged()
    } catch (e) {
      if (e instanceof AgentConflictError) setState({ kind: 'conflict' })
      else if (e instanceof AgentDataIssues)
        setState({ issues: e.issues, kind: 'invalid' })
      else setState({ kind: 'error' })
    }
  }

  const doRemove = async () => {
    if (!model) return
    try {
      await agentDataApi.deleteTable(slug, name, model.etag)
      setRemove(false)
      onChanged()
      onClose()
    } catch (e) {
      setRemove(false)
      setState(
        e instanceof AgentDataIssues
          ? { issues: e.issues, kind: 'invalid' }
          : { kind: 'error' },
      )
    }
  }

  if (loadError)
    return (
      <div className='flex flex-wrap items-center gap-2' role='alert'>
        <Icon
          className='size-4 shrink-0 text-red-10'
          name='lucide:circle-alert'
        />
        <p className='text-12 text-red-10'>
          {t`This table could not be loaded.`}{' '}
          <span className='text-gray-10'>{t`Check your connection, then try again.`}</span>
        </p>
        <Button
          data-testid='table-retry'
          icon='lucide:refresh-cw'
          label={t`Try again`}
          size='xs'
          variant='outline'
          onClick={() => void load()}
        />
      </div>
    )
  if (!model) return <AgentLoading label={t`Loading the table…`} />

  const renameColumn = (i: number, next: string) => {
    const old = columns[i].name
    // two columns of the same name would merge their cells
    if (columns.some((c, j) => j !== i && c.name === next)) return
    setKeys(keys.map((k) => (k === old ? next : k)))
    setRows(
      rows.map((r) => {
        const { [old]: v, ...rest } = r
        return { ...rest, [next]: v ?? '' }
      }),
    )
    setColumns(columns.map((x, j) => (j === i ? { ...x, name: next } : x)))
  }
  const insertColumn = (at: number) => {
    let n = columns.length + 1
    while (columns.some((c) => c.name === `Column ${n}`)) n += 1
    const name = `Column ${n}`
    setColumns([
      ...columns.slice(0, at),
      { name, type: 'text' },
      ...columns.slice(at),
    ])
    setRows(rows.map((r) => ({ ...r, [name]: '' })))
  }
  const removeColumn = (i: number) => {
    const gone = columns[i].name
    setColumns(columns.filter((_, j) => j !== i))
    setRows(
      rows.map((r) => {
        const { [gone]: _drop, ...rest } = r
        return rest
      }),
    )
  }

  // The table as it is on screen (including edits not saved yet), as a CSV file that opens in Excel.
  const download = () => {
    const blob = new Blob(['\uFEFF' + lookupCsv({ columns, rows })], {
      type: 'text/csv;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${name}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const template = model.template
  const pinned = model.uses.pinned_revision
  const removeButton = (
    <IconButton
      ariaLabel={t`Remove table`}
      className='hover:bg-red-3 hover:text-red-11 focus-visible:text-red-11'
      color='gray'
      data-testid='data-remove'
      disabled={disabled}
      icon='lucide:trash-2'
      size='md'
      tooltip={t`Remove table`}
      variant='ghost'
      onClick={() => setRemove(true)}
    />
  )
  return (
    <div className='space-y-2.5' data-testid={`agent-table-editor-${name}`}>
      {actionsSlot ? createPortal(removeButton, actionsSlot) : null}
      {/* The name, revision and draft are on the table's own row above, so only what is not there is said here. */}
      {pinned || template === 'variant_rules' ? (
        <div className='flex items-center justify-between gap-2'>
          <p className='min-w-0 text-11 text-gray-9'>
            {pinned ? t`The agent uses revision ${pinned} only.` : ''}
          </p>
          {template === 'variant_rules' && !actionsSlot ? removeButton : null}
        </div>
      ) : null}

      {template === 'variant_rules' ? (
        <AgentVariantRules
          disabled={disabled}
          otherTables={otherTables}
          rows={rows}
          slug={slug}
          summaries={model.summaries ?? []}
          tableName={name}
          onRows={setRows}
        />
      ) : (
        <>
          <div className='flex flex-wrap items-center gap-2 px-2.5 [&_input]:!h-8 [&_input]:!min-h-8 [&_input]:!text-12'>
            {keys.length ? (
              <div
                className='flex items-center gap-2 text-12 text-gray-11'
                title={t`The column that is different on every row, like a code. The agent finds each row by it.`}
              >
                <span>{t`Key column`}</span>
                <InputSelect
                  className='w-40'
                  disabled={disabled}
                  options={columns.map((c) => ({ id: c.name, name: c.name }))}
                  value={{ id: keys[0], name: keys[0] }}
                  searchable
                  onChange={(option) => {
                    if (option) setKeys([String(option.id)])
                  }}
                />
              </div>
            ) : null}
            <div className='ml-auto flex items-center gap-2'>
              {rows.length > 8 ? (
                searchOpen || search ? (
                  <InputText
                    aria-label={t`Search rows`}
                    className='w-64'
                    data-testid='grid-search'
                    placeholder={t`Search rows`}
                    value={search}
                    autoFocus
                    clearable
                    leftSection={
                      <Icon
                        className='size-3.5 text-gray-9'
                        name='lucide:search'
                      />
                    }
                    onBlur={() => setSearchOpen(false)}
                    onChange={setSearch}
                  />
                ) : (
                  <IconButton
                    ariaLabel={t`Search rows`}
                    color='gray'
                    data-testid='grid-search-open'
                    icon='lucide:search'
                    size='md'
                    tooltip={t`Search rows`}
                    variant='outline'
                    onClick={() => setSearchOpen(true)}
                  />
                )
              ) : null}
              <IconButton
                ariaLabel={t`Download as CSV`}
                color='gray'
                data-testid='data-download'
                disabled={!rows.length}
                icon='lucide:download'
                size='md'
                tooltip={t`Download as CSV`}
                variant='outline'
                onClick={download}
              />
              <Button
                color='gray'
                data-testid='data-paste'
                disabled={disabled}
                icon='lucide:clipboard-paste'
                label={t`Paste from a sheet`}
                size='md'
                variant='outline'
                onClick={() => setPaste(true)}
              />
              {actionsSlot ? null : removeButton}
            </div>
          </div>
          {columns.map((c, i) => {
            const problem = columnNameProblem(
              c.name,
              columns.filter((_, j) => j !== i).map((x) => x.name),
            )
            return problem ? (
              <p className='text-11 text-red-10' key={i}>
                {problem}
              </p>
            ) : null
          })}
          <AgentDataGrid
            columns={columns}
            disabled={disabled}
            issues={issues}
            keys={keys}
            rows={rows}
            search={rows.length > 8 ? search : undefined}
            columnTools={{
              onInsert: insertColumn,
              onRemove: removeColumn,
              onRename: renameColumn,
              onType: (i, type) =>
                setColumns(
                  columns.map((x, j) => (j === i ? { ...x, type } : x)),
                ),
            }}
            onChange={setRows}
          />
        </>
      )}

      {local.length && dirty ? (
        <p className='text-11 text-red-10' data-testid='data-local-issues'>
          {local[0].message}
          {local.length > 1 ? ` ${t`(and ${local.length - 1} more)`}` : ''}
        </p>
      ) : null}

      <AgentDataSaveBar
        dirty={dirty}
        disabled={disabled}
        gated={gated}
        note={note}
        state={state}
        onHistory={() => setHistory(true)}
        onNote={setNote}
        onReload={() => void load().then(() => setState({ kind: 'idle' }))}
        onSave={() => void save()}
      />

      <AgentDataPasteDialog
        columns={columns}
        opened={paste}
        onAdd={(added, mode) =>
          setRows(
            mode === 'replace'
              ? added
              : [
                  ...rows.filter((r) => Object.values(r).some((v) => v)),
                  ...added,
                ],
          )
        }
        onClose={() => setPaste(false)}
      />
      <AgentDataHistory
        coll='tables'
        disabled={disabled}
        name={name}
        opened={history}
        slug={slug}
        onChanged={() => {
          void load()
          onChanged()
        }}
        onClose={() => setHistory(false)}
      />
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Remove`}
        description={t`The agent stops using this table. Its revisions are kept, so the agent can be rolled back.`}
        opened={remove}
        title={t`Remove ${name}?`}
        variant='danger'
        onCancel={() => setRemove(false)}
        onConfirm={() => void doRemove()}
      />
    </div>
  )
}

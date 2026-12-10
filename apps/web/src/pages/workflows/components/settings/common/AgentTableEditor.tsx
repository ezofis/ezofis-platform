import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type DataColumn,
  type TableModel,
} from '@/api/v6/agentData'
import { AgentConflictError } from '@/api/v6/agentDraft'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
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
import AgentVariantRules from './AgentVariantRules'

interface Props {
  name: string
  slug: string
  disabled?: boolean
  gated?: boolean
  /** Names of the agent's other tables (price tables for the rule test). */
  otherTables?: string[]
  /** The table or its rows changed on the server (list refresh). */
  onChanged: () => void
  onClose: () => void
}

/** One table: columns, key, rows in a grid, paste from a sheet, history. A template table (option rules) shows the rule form instead. */
export default function AgentTableEditor({
  disabled,
  gated,
  name,
  otherTables = [],
  slug,
  onChanged,
  onClose,
}: Props) {
  const { t } = useLingui()
  const [model, setModel] = useState<TableModel | null>(null)
  const [columns, setColumns] = useState<DataColumn[]>([])
  const [keys, setKeys] = useState<string[]>([])
  const [rows, setRows] = useState<TextRow[]>([])
  const [note, setNote] = useState('')
  const [state, setState] = useState<DataSaveState>({ kind: 'idle' })
  const [loadError, setLoadError] = useState(false)
  const [paste, setPaste] = useState(false)
  const [history, setHistory] = useState(false)
  const [remove, setRemove] = useState(false)

  const adopt = useCallback((m: TableModel) => {
    setModel(m)
    setColumns(m.columns)
    setKeys(m.key_columns)
    setRows(toTextRows(m.rows, m.columns))
  }, [])

  const load = useCallback(async () => {
    try {
      adopt(await agentDataApi.getTable(slug, name))
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }, [adopt, slug, name])

  useEffect(() => {
    void load()
  }, [load])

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
      <p className='text-12 text-red-10' role='alert'>
        {t`This table could not be loaded.`}
      </p>
    )
  if (!model) return <p className='text-11 text-gray-9'>{t`Loading…`}</p>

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

  const template = model.template
  return (
    <div className='space-y-2.5' data-testid={`agent-table-editor-${name}`}>
      <div className='flex items-center justify-between gap-2'>
        <div className='min-w-0'>
          <div className='truncate text-13 font-medium text-gray-12'>
            {name}
          </div>
          <div className='text-11 text-gray-9'>
            {t`Revision ${model.revision}`}
            {model.has_draft ? ` · ${t`a draft is waiting`}` : ''}
            {model.uses.pinned_revision
              ? ` · ${t`the agent uses revision ${model.uses.pinned_revision} only`}`
              : ''}
          </div>
        </div>
        <div className='flex shrink-0 gap-1'>
          <Button
            color='gray'
            label={t`Back`}
            size='xs'
            variant='ghost'
            onClick={onClose}
          />
          <Button
            color='red'
            data-testid='data-remove'
            disabled={disabled}
            label={t`Remove`}
            size='xs'
            variant='ghost'
            onClick={() => setRemove(true)}
          />
        </div>
      </div>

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
          <div className='flex flex-wrap gap-2'>
            <Button
              color='gray'
              data-testid='data-paste'
              disabled={disabled}
              icon='lucide:clipboard-paste'
              label={t`Paste from a sheet`}
              size='xs'
              variant='outline'
              onClick={() => setPaste(true)}
            />
            {keys.length ? (
              <label className='ml-auto flex items-center gap-1 text-12 text-gray-11'>
                {t`Find rows by`}
                <select
                  className='rounded-md border border-gray-4 px-1 py-1 text-12'
                  data-testid='data-key'
                  disabled={disabled}
                  value={keys[0]}
                  onChange={(e) => setKeys([e.target.value])}
                >
                  {columns.map((c, i) => (
                    <option key={i} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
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

import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentDataApi,
  AgentDataIssues,
  type ColumnType,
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
  const [editColumns, setEditColumns] = useState(false)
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

  const template = model.template
  const typeNames: Record<ColumnType, string> = {
    money: t`Money`,
    number: t`Number`,
    text: t`Text`,
    yes_no: t`Yes / No`,
  }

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
            <Button
              color='gray'
              data-testid='data-columns'
              disabled={disabled}
              icon='lucide:columns-3'
              label={editColumns ? t`Hide columns` : t`Columns`}
              size='xs'
              variant='outline'
              onClick={() => setEditColumns(!editColumns)}
            />
          </div>
          {editColumns ? (
            <div
              className='space-y-1.5 rounded-lg border border-gray-3 p-2'
              data-testid='data-columns-editor'
            >
              <p className='text-11 text-gray-9'>
                {t`Each row is found by its key. Money is kept to 2 decimals; numbers and Yes / No are checked when you save.`}
              </p>
              {columns.map((c, i) => {
                const problem = columnNameProblem(
                  c.name,
                  columns.filter((_, j) => j !== i).map((x) => x.name),
                )
                return (
                  <div className='flex items-center gap-1.5' key={i}>
                    <input
                      aria-label={t`Column ${i + 1} name`}
                      className='min-w-0 flex-1 rounded-md border border-gray-4 px-2 py-1 text-12'
                      disabled={disabled}
                      value={c.name}
                      onChange={(e) => {
                        const next = e.target.value
                        setKeys(keys.map((k) => (k === c.name ? next : k)))
                        setRows(
                          rows.map((r) => {
                            const { [c.name]: v, ...rest } = r
                            return { ...rest, [next]: v ?? '' }
                          }),
                        )
                        setColumns(
                          columns.map((x, j) =>
                            j === i ? { ...x, name: next } : x,
                          ),
                        )
                      }}
                    />
                    <select
                      aria-label={t`Column ${i + 1} type`}
                      className='rounded-md border border-gray-4 px-1 py-1 text-12'
                      disabled={disabled}
                      value={c.type}
                      onChange={(e) =>
                        setColumns(
                          columns.map((x, j) =>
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
                    <label className='flex items-center gap-1 text-11 text-gray-10'>
                      <input
                        checked={keys.includes(c.name)}
                        disabled={disabled}
                        name='key-column'
                        type='radio'
                        onChange={() => setKeys([c.name])}
                      />
                      {t`Key`}
                    </label>
                    <Button
                      color='red'
                      label={t`Remove`}
                      size='xs'
                      variant='ghost'
                      disabled={
                        disabled || columns.length <= 1 || keys.includes(c.name)
                      }
                      onClick={() => {
                        setColumns(columns.filter((_, j) => j !== i))
                        setRows(
                          rows.map((r) => {
                            const { [c.name]: _drop, ...rest } = r
                            return rest
                          }),
                        )
                      }}
                    />
                    {problem ? (
                      <span className='text-11 text-red-10'>{problem}</span>
                    ) : null}
                  </div>
                )
              })}
              <Button
                color='gray'
                disabled={disabled}
                icon='lucide:plus'
                label={t`Add column`}
                size='xs'
                variant='outline'
                onClick={() => {
                  const n = `Column ${columns.length + 1}`
                  setColumns([...columns, { name: n, type: 'text' }])
                  setRows(rows.map((r) => ({ ...r, [n]: '' })))
                }}
              />
            </div>
          ) : null}
          <AgentDataGrid
            columns={columns}
            disabled={disabled}
            issues={issues}
            keys={keys}
            rows={rows}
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

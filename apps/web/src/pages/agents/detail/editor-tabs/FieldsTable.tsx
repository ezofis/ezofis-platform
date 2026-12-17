import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { agentDraftApi, AgentValidationError } from '@/api/v6/agentDraft'
import {
  fetchOutputFields,
  fieldName,
  OUTPUT_TYPES,
  type OutputField,
  type OutputFieldType,
} from '@/api/v6/agentOutputFields'
import { readinessKey } from '@/api/v6/agentReadiness'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import Tooltip from '@/components/base/Tooltip'
import GridInsert, {
  GRID_CELL,
  GRID_TABLE,
  GRID_TICK,
} from '@/pages/workflows/components/settings/common/GridInsert'
import {
  RowDelete,
  RowTick,
  SelectionBar,
  useRowSelection,
} from '@/pages/workflows/components/settings/common/GridRows'
import {
  agentDraftKey,
  agentHistoryKey,
} from '@/pages/workflows/hooks/useAgentDraftEditor'

const HEAD = `${GRID_CELL} px-3 py-2 text-left align-middle text-12 font-semibold text-gray-11`
const CELL = `${GRID_CELL} px-1.5 py-1.5 align-middle`
const INPUT =
  'block w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none hover:border-gray-4 focus:border-primary-8 focus:bg-surface disabled:hover:border-transparent'

const CHIP =
  'inline-flex items-center gap-1 rounded-full border border-gray-4 bg-gray-2 px-2 py-0.5 text-11 font-medium text-gray-11'

/** Quiet time after the last change before it is saved. */
export const SAVE_AFTER_MS = 800

const outputKey = (slug: string) => ['agent-output-fields', slug]

interface Row {
  description: string
  /** The name the server knows the row by; null until it was saved once. */
  from: null | string
  group: string
  id: string
  locked: null | string
  name: string
  type: OutputFieldType
}

const pathOf = (group: string, name: string) =>
  group ? `${group}.${name}` : name

const toRow = (f: OutputField): Row => {
  const dot = f.path.lastIndexOf('.')
  return {
    description: f.description,
    from: f.path,
    group: f.path.slice(0, Math.max(dot, 0)),
    id: f.path,
    locked: f.locked,
    name: f.path.slice(dot + 1),
    type: f.type,
  }
}

/** What matters for "did anything change", in a stable order. */
const signature = (
  fields: { description: string; path: string; type: string }[],
) =>
  JSON.stringify(
    fields
      .map((f) => [f.path, f.type, f.description.trim()])
      .sort((a, b) => a[0].localeCompare(b[0])),
  )

/** The rows as the server takes them; a row without a name yet is not sent. */
const toPayload = (rows: Row[]) =>
  rows
    .filter((r) => r.name)
    .map((r) => {
      const path = pathOf(r.group, r.name)
      return {
        description: r.description,
        path,
        type: r.type,
        ...(r.from && r.from !== path ? { from: r.from } : {}),
      }
    })

export type FieldRows = ReturnType<typeof useFieldRows>

/**
 * Fields edited in place like a sheet and saved to the agent's draft as you go.
 * The description of a field is what tells the agent what to look for.
 * With `group` it shows one table (`''` is the top-level one), else all fields.
 */
export function FieldSheet({
  group,
  state,
}: {
  group?: string
  state: FieldRows
}) {
  const { t } = useLingui()
  const {
    add,
    change,
    dirty,
    disabled,
    locks,
    problem,
    reload,
    remove,
    renamed,
    saved,
    saving,
    twice,
  } = state
  const [confirm, setConfirm] = useState(false)
  const [confirmRows, setConfirmRows] = useState(false)
  const { clear, selected, toggle, setAll } = useRowSelection<string>()
  const typeNames: Record<OutputFieldType, string> = {
    boolean: t`Yes or no`,
    integer: t`Whole number`,
    number: t`Number`,
    string: t`Text`,
  }
  const rows = state.rows?.filter(
    (r) => group === undefined || r.group === group,
  )
  const unsavedTable =
    Boolean(group) && Boolean(rows?.every((r) => r.from === null))
  const status = saving
    ? t`Saving...`
    : problem
      ? t`Not saved`
      : dirty
        ? t`Unsaved changes`
        : saved
          ? t`Saved to draft`
          : ''

  // A whole table goes when its rows go; a row the agent's own setup relies on keeps it.
  const inUse = rows?.find((r) => r.from && state.locks.get(r.from))
  const tableName = group || t`Fields`
  // A row the agent's own setup relies on cannot be ticked.
  const free = (rows ?? [])
    .filter((r) => !(r.from && state.locks.get(r.from)))
    .map((r) => r.id)
  const ticked = free.filter((id) => selected.has(id))
  // For the summary and the "cannot remove" note: what is locked (grouped by the reason) and what has no guidance yet.
  const lockedByReason = new Map<string, string[]>()
  for (const r of rows ?? []) {
    const why = r.from ? state.locks.get(r.from) : null
    if (why)
      lockedByReason.set(why, [...(lockedByReason.get(why) ?? []), r.name])
  }
  const lockedCount = [...lockedByReason.values()].reduce(
    (n, names) => n + names.length,
    0,
  )
  const unguided = (rows ?? []).filter(
    (r) => r.name && !r.description.trim(),
  ).length

  if (state.failed)
    return <Alert text={t`The fields could not be loaded.`} variant='red' />
  if (!rows) return <Skeleton className='h-32' />
  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2 px-2.5'>
        <p className='text-12 text-gray-10'>
          {t`The details this agent gives back. "Agent guidance" tells the agent what to look for.`}
        </p>
        <div className='flex items-center gap-2'>
          <span className='h-4 text-11 text-gray-9' role='status'>
            {status}
          </span>
          {group !== undefined ? (
            inUse ? (
              <Tooltip
                content={t`This table cannot be removed: its fields are in use. See the note below.`}
              >
                <span
                  aria-label={t`This table cannot be removed: its fields are in use.`}
                  className='flex size-6 items-center justify-center rounded-full bg-gray-3 text-gray-11 transition-colors hover:bg-gray-4'
                  data-testid='fields-table-locked'
                  role='img'
                  tabIndex={0}
                >
                  <Icon className='size-3.5' name='lucide:lock' />
                </span>
              </Tooltip>
            ) : (
              <Button
                color='red'
                data-testid='fields-remove-table'
                disabled={disabled}
                label={t`Remove table`}
                size='xs'
                variant='ghost'
                onClick={() => setConfirm(true)}
              />
            )
          ) : null}
        </div>
      </div>
      {rows && rows.length > 0 ? (
        <div
          className='flex flex-wrap items-center gap-1.5 px-2.5'
          data-testid='fields-summary'
        >
          <span className={CHIP}>
            {rows.length === 1 ? t`1 field` : t`${rows.length} fields`}
          </span>
          {lockedCount > 0 ? (
            <span className={CHIP}>
              <Icon className='size-3' name='lucide:lock' />
              {t`${lockedCount} in use`}
            </span>
          ) : null}
          {unguided > 0 ? (
            <span
              className={`${CHIP} border-orange-4 bg-orange-2 text-orange-11`}
            >
              {t`${unguided} without guidance`}
            </span>
          ) : null}
        </div>
      ) : null}
      {group !== undefined && inUse?.from ? (
        <div
          className='animate-in fade-in mx-2.5 space-y-1.5 rounded-lg border border-gray-3 bg-gray-2 px-3 py-2 text-12 text-gray-11'
          data-testid='fields-remove-note'
        >
          <p className='flex items-center gap-2 font-medium text-gray-12'>
            <Icon
              className='size-3.5 shrink-0 text-gray-10'
              name='lucide:lock'
            />
            {t`This table cannot be removed while its fields are in use.`}
          </p>
          <div className='min-w-0 pl-5.5'>
            <dl className='grid grid-cols-[max-content_minmax(0,1fr)] items-start gap-x-4 gap-y-1.5 pt-0.5'>
              {[...lockedByReason].map(([why, names]) => (
                <div className='contents' key={why}>
                  <dt className='py-0.5 text-gray-10'>{why}</dt>
                  <dd className='flex flex-wrap gap-1'>
                    {names.map((n) => (
                      <span
                        className='rounded-md border border-gray-4 bg-surface px-1.5 py-0.5 font-mono text-11 text-gray-12'
                        key={n}
                      >
                        {n}
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      ) : null}
      {problem && (
        <div className='flex items-center gap-2'>
          <Alert text={problem} variant='red' />
          <Button
            color='gray'
            label={t`Reload fields`}
            size='xs'
            variant='outline'
            onClick={() => void reload()}
          />
        </div>
      )}
      {twice && <Alert text={t`${twice} is listed twice.`} variant='red' />}
      {renamed && (
        <Alert
          text={t`A field was renamed. Checks and the headline follow it. Workflow steps that fill a form from it, and saved test cases, still use the old name: check them before you publish.`}
          variant='primary'
        />
      )}
      <SelectionBar
        count={ticked.length}
        onClear={clear}
        onDelete={() => setConfirmRows(true)}
      />
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`The agent stops giving back these details once the draft is published.`}
        opened={confirmRows}
        title={t`Delete ${ticked.length} fields?`}
        variant='danger'
        onCancel={() => setConfirmRows(false)}
        onConfirm={() => {
          setConfirmRows(false)
          ticked.forEach(remove)
          clear()
        }}
      />
      <div className='overflow-x-auto px-2.5 pb-2.5'>
        <table className={GRID_TABLE} data-testid='fields-table'>
          <thead>
            <tr className='group/row'>
              <th className={GRID_TICK} scope='col'>
                <input
                  aria-label={t`Select all fields`}
                  checked={free.length > 0 && ticked.length === free.length}
                  className='mx-auto block size-4 accent-primary-9'
                  disabled={disabled || !free.length}
                  type='checkbox'
                  onChange={(e) => setAll(free, e.target.checked)}
                />
                <GridInsert
                  axis='row'
                  disabled={disabled}
                  label={t`Add field`}
                  testId={rows.length ? undefined : 'fields-add'}
                  onClick={() => add(group ?? '')}
                />
              </th>
              {[t`Field`, t`Type`, t`Agent guidance`].map((h) => (
                <th className={HEAD} key={h} scope='col'>
                  {h}
                </th>
              ))}
              <th className={HEAD} scope='col'>
                <span className='sr-only'>{t`Remove`}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const locked = row.from
                ? (locks.get(row.from) ?? row.locked)
                : null
              const label = pathOf(row.group, row.name) || t`new field`
              return (
                <tr
                  className='group/row'
                  data-testid='output-field'
                  key={row.id}
                >
                  <td className={GRID_TICK}>
                    <RowTick
                      checked={selected.has(row.id)}
                      disabled={disabled || Boolean(locked)}
                      label={t`Select ${label}`}
                      shown={ticked.length > 0}
                      onChange={() => toggle(row.id)}
                    />
                    <GridInsert
                      axis='row'
                      disabled={disabled}
                      label={t`Add field below ${label}`}
                      testId={
                        row.id === rows[rows.length - 1].id
                          ? 'fields-add'
                          : undefined
                      }
                      onClick={() => add(row.group, row.id)}
                    />
                  </td>
                  <td className={`${CELL} w-60`}>
                    <div className='flex items-center gap-1'>
                      <NameInput
                        disabled={disabled}
                        label={t`Name of ${label}`}
                        value={row.name}
                        onCommit={(name) => change(row.id, { name })}
                      />
                      {locked ? (
                        <Tooltip content={t`In use: ${locked}`}>
                          <span
                            aria-label={t`In use: ${locked}`}
                            className='flex size-5 shrink-0 items-center justify-center rounded-full bg-gray-3 text-gray-11 transition-colors hover:bg-gray-4'
                            data-testid='field-in-use'
                            role='img'
                          >
                            <Icon className='size-3' name='lucide:lock' />
                          </span>
                        </Tooltip>
                      ) : (
                        <span className='size-5 shrink-0' aria-hidden />
                      )}
                    </div>
                  </td>
                  <td className={`${CELL} w-44`}>
                    <select
                      aria-label={t`Type of ${label}`}
                      className={INPUT}
                      disabled={disabled || Boolean(locked)}
                      value={row.type}
                      onChange={(e) =>
                        change(row.id, {
                          type: e.target.value as OutputFieldType,
                        })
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
                    <textarea
                      aria-label={t`Agent guidance for ${label}`}
                      className={`${INPUT} field-sizing-content min-w-64 resize-none`}
                      disabled={disabled}
                      maxLength={500}
                      placeholder={t`Describe what to look for`}
                      rows={1}
                      value={row.description}
                      onChange={(e) =>
                        change(row.id, { description: e.target.value })
                      }
                    />
                  </td>
                  <td className={`${CELL} w-10 text-center`}>
                    <RowDelete
                      disabled={disabled || Boolean(locked)}
                      label={t`Remove ${label}`}
                      onClick={() => remove(row.id)}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {unsavedTable && (
        <p className='text-11 text-gray-10'>
          {t`Name the first field to save this table.`}
        </p>
      )}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Remove`}
        description={t`The agent stops giving back these details once the draft is published.`}
        opened={confirm}
        title={t`Remove ${tableName}?`}
        variant='danger'
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setConfirm(false)
          rows.forEach((r) => remove(r.id))
        }}
      />
    </div>
  )
}

/** All of the agent's fields in one sheet. */
export default function FieldsTable({
  disabled = false,
  slug,
}: {
  disabled?: boolean
  slug: string
}) {
  const { t } = useLingui()
  const state = useFieldRows(slug, disabled)
  const tables = state.groups.length ? state.groups : ['']
  return (
    <div className='space-y-3'>
      {tables.map((group) => (
        <div className='space-y-1' key={group}>
          <h4 className='text-13 font-medium text-gray-12'>
            {group || t`Fields`}
          </h4>
          <FieldSheet group={group} state={state} />
        </div>
      ))}
    </div>
  )
}

/**
 * Every plain field of the agent, with saving. One of these is shared by all the
 * field tables on a screen, so two open tables never save over each other.
 */
export function useFieldRows(slug: string, disabled = false) {
  const { t } = useLingui()
  const client = useQueryClient()
  const loaded = useQuery({
    queryKey: outputKey(slug),
    staleTime: 0,
    queryFn: () => fetchOutputFields(slug),
  })
  const [rows, setRows] = useState<null | Row[]>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [renamed, setRenamed] = useState(false)
  const [problem, setProblem] = useState('')

  /** What the server holds, as far as this screen knows. */
  const base = useRef('')
  const refused = useRef('')
  const busy = useRef(false)
  const added = useRef(0)

  const start = useCallback((fields: OutputField[]) => {
    base.current = signature(fields)
    refused.current = ''
    setProblem('')
    setRows(fields.map(toRow))
  }, [])

  // The rows are filled once; after that a server copy never replaces what is on screen.
  useEffect(() => {
    if (rows === null && loaded.data && !loaded.isFetching)
      start(loaded.data.fields)
  }, [loaded.data, loaded.isFetching, rows, start])

  const payload = rows ? toPayload(rows) : []
  const paths = payload.map((f) => f.path)
  const twice = paths.find((p, i) => paths.indexOf(p) !== i)
  const dirty = Boolean(
    rows &&
    (signature(payload) !== base.current || payload.some((f) => 'from' in f)),
  )

  const save = useCallback(
    async (current: Row[]) => {
      const sent = toPayload(current)
      const key = JSON.stringify(sent)
      if (busy.current || disabled || key === refused.current) return
      busy.current = true
      setSaving(true)
      setProblem('')
      try {
        // A fresh ETag each time: the instructions beside this table save too.
        const fresh = await fetchOutputFields(slug)
        if (signature(fresh.fields) !== base.current) {
          refused.current = key
          setProblem(
            t`The fields were changed somewhere else. Reload to see that change.`,
          )
          return
        }
        await agentDraftApi.saveSection(
          slug,
          'output',
          { fields: sent },
          fresh.etag,
        )
        base.current = signature(sent)
        const pathById = new Map(
          current
            .filter((r) => r.name)
            .map((r) => [r.id, pathOf(r.group, r.name)]),
        )
        setRows(
          (now) =>
            now?.map((r) => ({ ...r, from: pathById.get(r.id) ?? r.from })) ??
            null,
        )
        if (sent.some((f) => 'from' in f)) setRenamed(true)
        setSaved(true)
        void client.invalidateQueries({ queryKey: outputKey(slug) })
        void client.invalidateQueries({ queryKey: agentDraftKey(slug) })
        void client.invalidateQueries({ queryKey: agentHistoryKey(slug) })
        void client.invalidateQueries({ queryKey: ['agents-overview'] })
        void client.invalidateQueries({ queryKey: readinessKey(slug) })
      } catch (error) {
        refused.current = key
        setProblem(
          error instanceof AgentValidationError
            ? error.issues.map((i) => i.message).join(' ')
            : t`The fields could not be saved. Reload and try again.`,
        )
      } finally {
        busy.current = false
        setSaving(false)
      }
    },
    [client, disabled, slug, t],
  )

  useEffect(() => {
    if (!rows || !dirty || twice || saving) return
    const timer = setTimeout(() => void save(rows), SAVE_AFTER_MS)
    return () => clearTimeout(timer)
  }, [dirty, rows, save, saving, twice])

  // Leaving the screen inside the quiet time still saves.
  const pending = useRef<null | (() => void)>(null)
  pending.current = rows && dirty && !twice ? () => void save(rows) : null
  useEffect(() => () => pending.current?.(), [])

  const change = (id: string, patch: Partial<Row>) =>
    setRows(
      (now) => now?.map((r) => (r.id === id ? { ...r, ...patch } : r)) ?? null,
    )

  /** A blank row: under `after`, else first in its table. */
  const add = (group: string, after?: string) => {
    added.current += 1
    setRows((now) => {
      const list = now ?? []
      const first = list.findIndex((r) => r.group === group)
      const at = after
        ? list.findIndex((r) => r.id === after) + 1
        : first < 0
          ? list.length
          : first
      const row: Row = {
        description: '',
        from: null,
        group,
        id: `new-${added.current}`,
        locked: null,
        name: '',
        type: 'string',
      }
      return [...list.slice(0, at), row, ...list.slice(at)]
    })
  }

  /** A new table with the fields typed for it; with none, one blank row to start from. */
  const addTable = (
    group: string,
    fields: Pick<Row, 'description' | 'name' | 'type'>[],
  ) => {
    if (!fields.length) return add(group)
    const created = fields.map((field) => {
      added.current += 1
      return {
        ...field,
        from: null,
        group,
        id: `new-${added.current}`,
        locked: null,
      }
    })
    setRows((now) => [...(now ?? []), ...created])
  }

  const reload = async () => {
    const result = await loaded.refetch()
    if (result.data) start(result.data.fields)
  }

  /** The field tables, one per group of the output (`''` is the top level). */
  const groups = [...new Set((rows ?? []).map((r) => r.group))].sort((a, b) =>
    a.localeCompare(b),
  )

  /** How many fields each table holds, by group. */
  const counts: Record<string, number> = {}
  for (const r of rows ?? []) counts[r.group] = (counts[r.group] ?? 0) + 1

  return {
    add,
    addTable,
    change,
    counts,
    dirty,
    disabled,
    failed: loaded.isError,
    groups,
    locks: new Map((loaded.data?.fields ?? []).map((f) => [f.path, f.locked])),
    problem,
    reload,
    renamed,
    rows,
    saved,
    saving,
    /** Names a new table cannot take. */
    taken: [
      ...groups.filter(Boolean),
      ...(rows ?? []).filter((r) => !r.group).map((r) => r.name),
    ],
    twice,
    remove: (id: string) =>
      setRows((now) => now?.filter((r) => r.id !== id) ?? null),
  }
}

/** A field name is applied when the person leaves the box, so half-typed names are never saved. */
function NameInput({
  disabled,
  label,
  value,
  onCommit,
}: {
  disabled: boolean
  label: string
  value: string
  onCommit: (name: string) => void
}) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  const commit = () => {
    const next = fieldName(text)
    setText(next || value)
    if (next && next !== value) onCommit(next)
  }
  return (
    <input
      aria-label={label}
      autoFocus={!value}
      className={`${INPUT} font-mono`}
      disabled={disabled}
      value={text}
      onBlur={commit}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
    />
  )
}

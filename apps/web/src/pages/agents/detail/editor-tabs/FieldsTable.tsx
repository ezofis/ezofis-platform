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
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import {
  agentDraftKey,
  agentHistoryKey,
} from '@/pages/workflows/hooks/useAgentDraftEditor'

const HEAD =
  'border-b border-gray-3 px-2 py-1.5 text-left text-12 font-medium text-gray-10'
const CELL = 'border-b border-gray-3 px-1.5 py-1 align-top'
const INPUT =
  'w-full rounded-md border border-transparent bg-transparent px-1.5 py-1 text-12 text-gray-12 outline-none hover:border-gray-4 focus:border-primary-8 focus:bg-surface disabled:hover:border-transparent'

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

/**
 * The plain fields the agent gives back, edited in place like a sheet and saved
 * to the agent's draft as you go. The description of a field is what tells the
 * agent what to look for.
 */
export default function FieldsTable({
  disabled = false,
  slug,
}: {
  disabled?: boolean
  slug: string
}) {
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

  const typeNames: Record<OutputFieldType, string> = {
    boolean: t`Yes or no`,
    integer: t`Whole number`,
    number: t`Number`,
    string: t`Text`,
  }

  const change = (id: string, patch: Partial<Row>) =>
    setRows(
      (now) => now?.map((r) => (r.id === id ? { ...r, ...patch } : r)) ?? null,
    )

  const add = (group: string) => {
    added.current += 1
    setRows((now) => [
      ...(now ?? []),
      {
        description: '',
        from: null,
        group,
        id: `new-${added.current}`,
        locked: null,
        name: '',
        type: 'string',
      },
    ])
  }

  const reload = async () => {
    const result = await loaded.refetch()
    if (result.data) start(result.data.fields)
  }

  const locks = new Map(
    (loaded.data?.fields ?? []).map((f) => [f.path, f.locked]),
  )
  const groups = [...new Set((rows ?? []).map((r) => r.group).filter(Boolean))]
  const status = saving
    ? t`Saving...`
    : problem
      ? t`Not saved`
      : dirty
        ? t`Unsaved changes`
        : saved
          ? t`Saved to draft`
          : ''

  if (loaded.isError)
    return <Alert text={t`The fields could not be loaded.`} variant='red' />
  if (!rows) return <Skeleton className='h-32' />

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='text-11 text-gray-10'>
          {t`The details this agent gives back. "What to put here" tells the agent what to look for.`}
        </p>
        <span className='h-4 text-11 text-gray-9' role='status'>
          {status}
        </span>
      </div>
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
      <div className='overflow-x-auto'>
        <Table data-testid='fields-table'>
          <thead>
            <tr>
              {[t`Field`, t`Type`, t`What to put here`, t`Used by`].map((h) => (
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
                <tr data-testid='output-field' key={row.id}>
                  <td className={`${CELL} w-56`}>
                    <div className='flex items-center'>
                      {row.group && (
                        <span className='font-mono text-12 text-gray-9'>
                          {row.group}.
                        </span>
                      )}
                      <NameInput
                        disabled={disabled}
                        label={t`Name of ${label}`}
                        value={row.name}
                        onCommit={(name) => change(row.id, { name })}
                      />
                    </div>
                  </td>
                  <td className={`${CELL} w-32`}>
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
                      aria-label={t`What to put in ${label}`}
                      className={`${INPUT} field-sizing-content min-w-64 resize-none`}
                      disabled={disabled}
                      maxLength={500}
                      placeholder={t`Say what to look for`}
                      rows={1}
                      value={row.description}
                      onChange={(e) =>
                        change(row.id, { description: e.target.value })
                      }
                    />
                  </td>
                  <td className={`${CELL} w-40 text-11 text-gray-10`}>
                    {locked ?? ''}
                  </td>
                  <td className={`${CELL} w-10`}>
                    <IconButton
                      ariaLabel={t`Remove ${label}`}
                      color='gray'
                      disabled={disabled || Boolean(locked)}
                      icon='lucide:x'
                      size='xs'
                      tooltip={t`Remove`}
                      variant='ghost'
                      onClick={() =>
                        setRows(
                          (now) => now?.filter((r) => r.id !== row.id) ?? null,
                        )
                      }
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
      <div className='flex flex-wrap gap-2'>
        <Button
          color='gray'
          disabled={disabled}
          icon='lucide:plus'
          label={t`Add field`}
          size='xs'
          variant='outline'
          onClick={() => add('')}
        />
        {groups.map((group) => (
          <Button
            color='gray'
            disabled={disabled}
            icon='lucide:list-plus'
            key={group}
            label={t`Add to ${group} group`}
            size='xs'
            variant='ghost'
            onClick={() => add(group)}
          />
        ))}
      </div>
    </div>
  )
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

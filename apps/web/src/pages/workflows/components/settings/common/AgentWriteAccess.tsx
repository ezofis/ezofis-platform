import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { AgentDataTable } from '@/api/v6/agentDataTables'
import {
  getDataTable,
  listAgentWriters,
  setAgentWriter,
} from '@/api/v6/dataTables'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
} from '@/pages/settings/components/tables/tableHelpers'

/**
 * Lets the agent add and update rows. It takes both: the table's manager allows the agent (kept with the table),
 * and the agent says which column finds a row (kept with the agent, so it is published like any change).
 * Shown only to someone who manages the table.
 */
export default function AgentWriteAccess({
  disabled,
  slug,
  table,
  onSetKey,
}: {
  disabled: boolean
  slug: string
  table: AgentDataTable
  /** Saves the agent's key column; null takes writing away. */
  onSetKey: (key: null | string) => Promise<void>
}) {
  const { t } = useLingui()
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const model = useQuery({
    queryKey: [...DATA_TABLES_KEY, table.tableId],
    queryFn: () => getDataTable(table.tableId),
  }).data
  const manages = Boolean(model?.permissions.canManage)
  const writersKey = [...DATA_TABLES_KEY, table.tableId, 'agents']
  const writers = useQuery({
    enabled: manages,
    queryKey: writersKey,
    queryFn: () => listAgentWriters(table.tableId),
  })

  if (!model || !manages) return null
  const type = model.source.type
  if (isSyncedSource(type) || type === 'SLA') return null

  const allowed = Boolean(writers.data?.includes(slug))
  const on = allowed && Boolean(table.writeKey)
  const columns = model.columns
    .filter((column) => column.type !== 'TABLE')
    .map((column) => ({ id: column.key, name: column.label }))

  const run = async (change: () => Promise<void>) => {
    setBusy(true)
    setProblem('')
    try {
      await change()
    } catch (error) {
      const issues = (error as { issues?: { message: string }[] }).issues
      setProblem(
        issues?.map((i) => i.message).join(' ') ||
          (error as Error).message ||
          t`The change could not be saved.`,
      )
    } finally {
      setBusy(false)
      void client.invalidateQueries({ queryKey: writersKey })
    }
  }
  const turn = (next: boolean) =>
    run(async () => {
      if (next) {
        await setAgentWriter(table.tableId, slug, true)
        await onSetKey(table.writeKey ?? String(columns[0]?.id ?? ''))
      } else {
        // The right goes first: it stops writing at once, before anything is published.
        await setAgentWriter(table.tableId, slug, false)
        await onSetKey(null)
      }
    })

  return (
    <div className='space-y-2' data-testid='agent-write-access'>
      <InputCheckbox
        checked={on}
        disabled={disabled || busy || writers.isLoading || !columns.length}
        label={t`Let this agent add and update rows`}
        onChange={(next) => void turn(next)}
      />
      {on ? (
        <>
          <InputSelect
            className='max-w-sm'
            disabled={disabled || busy}
            label={t`Match rows by`}
            options={columns}
            value={columns.find((c) => c.id === table.writeKey) ?? null}
            onChange={(option) => {
              if (option) void run(() => onSetKey(String(option.id)))
            }}
          />
          <p className='text-11 text-gray-9'>
            {t`The column that is different on every row, like a code. Same value: row updated. New value: row added.`}
          </p>
          <p className='text-11 text-gray-9'>
            {t`Saved when a live request finishes. Try it saves nothing. Nothing is deleted.`}
          </p>
        </>
      ) : null}
      {problem ? (
        <p className='text-12 text-red-10' role='alert'>
          {problem}
        </p>
      ) : null}
    </div>
  )
}

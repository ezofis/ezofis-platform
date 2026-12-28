import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo } from 'react'
import type { AgentUsage } from '@/api/v6/agentDraft'
import { listDataTables } from '@/api/v6/dataTables'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import { DATA_TABLES_KEY } from '@/pages/settings/components/tables/tableHelpers'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import { agentMastersQuery } from '@/pages/workflows/utils/agentMasters'
import cn from '@/utils/cn'
import {
  type ConnectedEntry,
  type ConnectedSource,
  connectedTableRows,
} from './connectedTables'

interface Props {
  slug: string
  /** The agent's "used by" (the draft view); null when it could not be read, undefined while the agent loads. */
  usedBy: AgentUsage | null | undefined
}

/**
 * Read-only: for each master the agent reads (PO master, GL master, ...), the table every workflow step on this agent connected
 * to it. The choice itself is made in the workflow step's Tables section.
 */
export default function ConnectedInWorkflows({ slug, usedBy }: Props) {
  const { t } = useLingui()
  const masters = useQuery(agentMastersQuery(slug))
  const steps = usedBy?.items.flatMap((i) => i.steps).length ?? 0
  const tables = useQuery({
    enabled: steps > 0,
    queryFn: listDataTables,
    queryKey: DATA_TABLES_KEY,
  })
  const tableNames = useMemo(
    () => new Map((tables.data ?? []).map((x) => [x.id.toLowerCase(), x.name])),
    [tables.data],
  )
  const rows = useMemo(
    () =>
      connectedTableRows(
        (masters.data ?? []).map((m) => m.name),
        usedBy,
        tableNames,
      ),
    [masters.data, usedBy, tableNames],
  )

  // An agent that reads no master has nothing to connect: no card.
  if (masters.isSuccess && rows.length === 0) return null

  const loading =
    usedBy === undefined || masters.isPending || (steps > 0 && tables.isPending)
  const status =
    usedBy === null
      ? t`Could not check`
      : steps === 0
        ? t`No workflow yet`
        : steps === 1
          ? t`1 workflow step`
          : t`${steps} workflow steps`

  return (
    <SettingCard
      description={t`The table each workflow step reads for this agent. Change it in the workflow, on the agent step's Tables.`}
      icon='lucide:workflow'
      status={status}
      testId='agent-connected-in-workflows'
      title={t`Connected in workflows`}
    >
      {loading ? (
        <Skeleton className='h-16 w-full' />
      ) : usedBy === null ? (
        <p className='text-12 text-gray-10'>{t`Could not check which workflows use this agent.`}</p>
      ) : steps === 0 ? (
        <p className='text-12 text-gray-10'>{t`No workflow uses this agent yet. When one does, the tables it connects show here.`}</p>
      ) : (
        <div className='divide-y divide-gray-5 overflow-hidden rounded-lg border border-gray-5'>
          {rows.map((row) => (
            <div
              className='grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]'
              data-testid={`connected-master-${row.name}`}
              key={row.name}
            >
              <span className='text-13 font-medium text-gray-12'>
                {row.label}
              </span>
              <ul className='space-y-1'>
                {row.entries.map((entry, n) => (
                  <EntryLine
                    entry={entry}
                    key={`${entry.workflowId}-${entry.stepName}-${n}`}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </SettingCard>
  )
}

function EntryLine({ entry }: { entry: ConnectedEntry }) {
  const { t } = useLingui()
  const where = entry.stepName
    ? `${entry.workflowName} · ${entry.stepName}`
    : entry.workflowName
  return (
    <li className='flex min-w-0 flex-wrap items-center gap-x-1.5 text-12'>
      {entry.workflowId ? (
        <Link
          className='truncate text-purple-11 hover:underline'
          params={{ workflowId: entry.workflowId }}
          title={t`Open the workflow`}
          to='/workflow-builder/$workflowId'
        >
          {where}
        </Link>
      ) : (
        <span className='truncate text-gray-11'>{where}</span>
      )}
      <Icon className='size-3 shrink-0 text-gray-9' name='lucide:arrow-right' />
      <SourceText source={entry.source} />
    </li>
  )
}

function SourceText({ source }: { source: ConnectedSource }) {
  const { t } = useLingui()
  const name = 'name' in source ? source.name : ''
  const text = {
    agentTable: () => t`Agent's table: ${name}`,
    connector: () => t`Connected system (live)`,
    default: () => t`Agent default`,
    form: () => t`Master form`,
    missingTable: () => t`Table not found`,
    table: () => name,
  }[source.kind]()
  return (
    <span
      className={cn(
        'truncate',
        source.kind === 'missingTable'
          ? 'font-medium text-red-11'
          : source.kind === 'default'
            ? 'text-gray-10'
            : 'text-gray-12',
      )}
    >
      {source.kind === 'missingTable' ? (
        <Icon
          className='mr-1 inline size-3 align-[-2px]'
          name='lucide:triangle-alert'
        />
      ) : null}
      {text}
    </span>
  )
}

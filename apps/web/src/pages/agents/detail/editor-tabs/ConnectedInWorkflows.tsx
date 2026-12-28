import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { AgentUsage } from '@/api/v6/agentDraft'
import { listDataTables } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import { DATA_TABLES_KEY } from '@/pages/settings/components/tables/tableHelpers'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import { agentMastersQuery } from '@/pages/workflows/utils/agentMasters'
import cn from '@/utils/cn'
import {
  type ConnectedEntry,
  type ConnectedMasterRow,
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
      description={t`The table each workflow reads for this agent. Change it in the workflow's agent step.`}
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
        <div className='overflow-hidden rounded-lg border border-gray-5'>
          <div
            className={cn(
              GRID,
              'border-b border-gray-5 bg-gray-2 text-12 font-medium text-gray-11',
            )}
          >
            <span>{t`Table`}</span>
            <span>{t`Workflow`}</span>
            <span>{t`Reads from`}</span>
          </div>
          <div className='divide-y divide-gray-5'>
            {rows.map((row) => (
              <MasterRows key={row.name} row={row} />
            ))}
          </div>
        </div>
      )}
    </SettingCard>
  )
}

/** Table · Workflow · Reads from, the same columns on every row so they line up under the header. */
const GRID =
  'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1.2fr)_minmax(0,1fr)] items-center gap-3 px-3 py-2'

/** Workflows shown per table before "+ N more": keeps the card short when many workflows use the agent. */
const FIRST = 3

/** One table and every workflow step's choice for it; the table name only on its first row. */
function MasterRows({ row }: { row: ConnectedMasterRow }) {
  const { t } = useLingui()
  const [all, setAll] = useState(false)
  const shown = all ? row.entries : row.entries.slice(0, FIRST)
  const more = row.entries.length - shown.length
  return (
    <div data-testid={`connected-master-${row.name}`}>
      {shown.map((entry, n) => (
        <div
          className={cn(GRID, 'text-13')}
          key={`${entry.workflowId}-${entry.stepName}-${n}`}
        >
          {n === 0 ? (
            <span className='flex min-w-0 items-center gap-2 font-medium text-gray-12'>
              <Icon
                className='size-4 shrink-0 text-gray-10'
                name='lucide:table-2'
              />
              <span className='truncate'>{row.label}</span>
            </span>
          ) : (
            <span aria-hidden />
          )}
          <WorkflowLink entry={entry} />
          <SourceText source={entry.source} />
        </div>
      ))}
      {more > 0 ? (
        <div className={cn(GRID, 'pt-0')}>
          <span aria-hidden />
          <Button
            className='justify-self-start'
            size='xs'
            variant='ghost'
            onClick={() => setAll(true)}
          >
            {more === 1 ? t`+ 1 more` : t`+ ${more} more`}
          </Button>
        </div>
      ) : null}
    </div>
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

function WorkflowLink({ entry }: { entry: ConnectedEntry }) {
  const { t } = useLingui()
  const where = entry.stepName
    ? `${entry.workflowName} · ${entry.stepName}`
    : entry.workflowName
  return entry.workflowId ? (
    <Link
      className='flex min-w-0 items-center gap-1 text-purple-11 hover:underline'
      params={{ workflowId: entry.workflowId }}
      title={t`Open the workflow`}
      to='/workflow-builder/$workflowId'
    >
      <span className='truncate'>{where}</span>
      <Icon className='size-3 shrink-0' name='lucide:arrow-up-right' />
    </Link>
  ) : (
    <span className='truncate text-gray-11'>{where}</span>
  )
}

import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import type { Option } from '@/types/option'
import { getMasterFormsQueryOptions } from '@/api/form/queries'
import { listDataTables } from '@/api/v6/dataTables'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import Tooltip from '@/components/base/Tooltip'
import {
  agentMastersQuery,
  agentOwnTablesQuery,
  agentTableSource,
  masterFormGuid,
  type MasterFormItem,
  masterLabel,
  shortDescription,
  sourceAgentTable,
  sourceConnectorId,
  sourceTableId,
  tableSource,
} from '../../../utils/agentMasters'
import {
  type AgentNodeSettings,
  setRecordSource,
} from '../../../utils/agentNode'
import { GRID_CELL, GRID_TABLE } from './GridInsert'
import useDataTableSummary from './useDataTableSummary'

interface Props {
  agent: AgentNodeSettings
  slug: string
  /** The agent's own tables, as more rows of this grid after the masters. */
  rows?: ReactNode
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/**
 * The masters the agent reads (a PO master, a vendor master), as rows of the step's Tables list: one row per master with
 * the table of Settings > Tables it reads from. A master form that an earlier version of the step chose stays listed, so
 * it keeps its name. Nothing when the agent reads none. Empty = the agent's own form.
 */
export default function AgentMastersTable({
  agent,
  rows,
  slug,
  update,
}: Props) {
  const { t } = useLingui()
  const summary = useDataTableSummary()
  const { data: masters = [] } = useQuery(agentMastersQuery(slug))
  const { data: forms = [] } = useQuery({
    ...getMasterFormsQueryOptions(),
    enabled: masters.length > 0,
  })
  const tables = useQuery({
    enabled: masters.length > 0,
    queryFn: listDataTables,
    queryKey: ['data-tables'],
  })
  const own = useQuery({
    ...agentOwnTablesQuery(slug),
    enabled: masters.length > 0,
  })
  if (!masters.length && !rows) return null

  const chosenForms = new Set(
    Object.values(agent.recordSources ?? {}).map((x) =>
      String(x).toLowerCase(),
    ),
  )
  // SLA tables hold time limit rules, never a master.
  const options: Option[] = [
    // The agent's own tables first: they travel with the agent.
    ...(own.data ?? [])
      .filter((x) => !x.missing && x.rows > 0)
      .map((x) => {
        const rows = x.rows
        return {
          description: t`This agent's table · ${rows} rows`,
          id: agentTableSource(x.name),
          name: x.name,
        }
      }),
    ...(tables.data ?? [])
      .filter((x) => x.sourceType !== 'SLA')
      .map((x) => ({
        description: [t`Table`, summary(x)].join(' · '),
        id: tableSource(x.id),
        name: x.name,
      })),
    ...(forms as MasterFormItem[])
      .map((f) => ({
        description: t`Master form`,
        id: masterFormGuid(f) ?? '',
        name: f.name,
      }))
      .filter((o) => chosenForms.has(o.id.toLowerCase())),
  ]

  const chosenOption = (chosen: string | undefined): null | Option => {
    if (!chosen) return null
    const found = options.find(
      (o) => String(o.id).toLowerCase() === chosen.toLowerCase(),
    )
    if (found) return found
    if (sourceConnectorId(chosen) !== null)
      return { id: chosen, name: t`QuickBooks (read live)` }
    const isTableGone = sourceTableId(chosen) !== null && tables.isSuccess
    const isOwnGone = sourceAgentTable(chosen) !== null && own.isSuccess
    return {
      id: chosen,
      name: isTableGone
        ? t`This table is no longer available`
        : isOwnGone
          ? t`This table is no longer in this agent`
          : chosen,
    }
  }

  return (
    <table
      className={`${GRID_TABLE} table-fixed text-13`}
      data-testid='agent-masters-table'
    >
      <colgroup>
        <col className='w-[30%]' />
        <col className='w-[34%]' />
        <col className='w-[36%]' />
      </colgroup>
      <thead>
        <tr className='text-12 font-medium text-gray-10'>
          <th className={`${GRID_CELL} px-3 py-2`}>{t`Table`}</th>
          <th className={`${GRID_CELL} px-3 py-2`}>{t`What it holds`}</th>
          <th className={`${GRID_CELL} px-3 py-2`}>{t`Read from`}</th>
        </tr>
      </thead>
      <tbody>
        {masters.map((m) => {
          const fallback = m.form || t`the agent's own form`
          return (
            <tr
              className='transition-colors hover:bg-gray-1'
              data-testid={`agent-master-${m.name}`}
              key={m.name}
            >
              <td className={`${GRID_CELL} px-3 py-2 align-middle`}>
                <Tooltip
                  content={m.description || masterLabel(m.name)}
                  disabled={!m.description}
                  width={320}
                >
                  <span className='flex min-w-0 items-center gap-2 font-medium text-gray-12'>
                    <Icon className='text-gray-10' name='lucide:table-2' />
                    <span className='truncate'>{masterLabel(m.name)}</span>
                  </span>
                </Tooltip>
              </td>
              <td
                className={`${GRID_CELL} px-3 py-2 align-middle text-12 text-gray-10`}
              >
                <span className='line-clamp-2'>
                  {shortDescription(m.description)}
                </span>
              </td>
              <td className={`${GRID_CELL} px-2 py-1.5 align-middle`}>
                <InputSelect
                  classNames={{ input: 'text-12' }}
                  options={options}
                  placeholder={t`Agent default: ${fallback}`}
                  rightSectionIcon='lucide:chevrons-up-down'
                  value={chosenOption(agent.recordSources?.[m.name])}
                  clearable
                  onChange={(val) =>
                    update((prev) =>
                      setRecordSource(
                        prev,
                        m.name,
                        val ? String(val.id) : null,
                      ),
                    )
                  }
                />
              </td>
            </tr>
          )
        })}
        {rows}
      </tbody>
    </table>
  )
}

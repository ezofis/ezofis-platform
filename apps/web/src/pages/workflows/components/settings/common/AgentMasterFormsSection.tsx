import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getMasterFormsQueryOptions } from '@/api/form/queries'
import { fetchAgentMasters } from '@/api/v6/agentRecords'
import { listDataTables } from '@/api/v6/dataTables'
import InputSelect from '@/components/base/inputs/InputSelect'
import {
  masterFormGuid,
  type MasterFormItem,
  masterLabel,
  sourceTableId,
  tableSource,
} from '../../../utils/agentMasters'
import {
  type AgentNodeSettings,
  setRecordSource,
} from '../../../utils/agentNode'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'
import useDataTableSummary from './useDataTableSummary'

interface Props {
  agent: AgentNodeSettings
  slug: string
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/**
 * One dropdown per master the agent reads (a PO master, a vendor master): a table of Settings > Tables. A master form that
 * an earlier version of the step chose stays listed, so it keeps its name.
 * Hidden when the agent reads none. Empty = the agent's own form.
 */
export default function AgentMasterFormsSection({
  agent,
  slug,
  update,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const summary = useDataTableSummary()
  const { data: masters = [] } = useQuery({
    enabled: !!slug,
    queryKey: ['agent-builder', 'masters', slug],
    queryFn: () => fetchAgentMasters(slug),
  })
  const { data: forms = [] } = useQuery({
    ...getMasterFormsQueryOptions(),
    enabled: masters.length > 0,
  })
  const tables = useQuery({
    enabled: masters.length > 0,
    queryFn: listDataTables,
    queryKey: ['data-tables'],
  })
  if (!masters.length) return null

  const chosenForms = new Set(
    Object.values(agent.recordSources ?? {}).map((x) =>
      String(x).toLowerCase(),
    ),
  )
  // SLA tables hold time limit rules, never a master.
  const options: Option[] = [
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
    const isTableGone = sourceTableId(chosen) !== null && tables.isSuccess
    return {
      id: chosen,
      name: isTableGone ? t`This table is no longer available` : chosen,
    }
  }

  return (
    <SettingsSection
      icon='lucide:database'
      isOpen={isOpen}
      title={t`Master data`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1'>
        {masters.map((m) => {
          const fallback = m.form || t`the agent's own form`
          return (
            <SettingCard
              description={m.description}
              icon='lucide:table-2'
              key={m.name}
              title={masterLabel(m.name)}
            >
              <InputSelect
                options={options}
                placeholder={t`Agent default: ${fallback}`}
                rightSectionIcon='lucide:chevrons-up-down'
                value={chosenOption(agent.recordSources?.[m.name])}
                clearable
                onChange={(val) =>
                  update((prev) =>
                    setRecordSource(prev, m.name, val ? String(val.id) : null),
                  )
                }
              />
            </SettingCard>
          )
        })}
      </div>
    </SettingsSection>
  )
}

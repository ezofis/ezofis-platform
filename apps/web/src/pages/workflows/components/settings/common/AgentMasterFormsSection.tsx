import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getMasterFormsQueryOptions } from '@/api/form/queries'
import { fetchAgentMasters } from '@/api/v6/agentRecords'
import InputSelect from '@/components/base/inputs/InputSelect'
import {
  masterFormGuid,
  type MasterFormItem,
  masterLabel,
} from '../../../utils/agentMasters'
import {
  type AgentNodeSettings,
  setRecordSource,
} from '../../../utils/agentNode'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

interface Props {
  agent: AgentNodeSettings
  slug: string
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/**
 * One dropdown per master form the agent reads; hidden when it reads none. Empty = the agent's own form, or, for an optional master
 * (AP Invoice's vendor master), none: that part of the agent's work (the vendor master supplier check) is off for this workflow.
 */
export default function AgentMasterFormsSection({
  agent,
  slug,
  update,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const { data: masters = [] } = useQuery({
    enabled: !!slug,
    queryKey: ['agent-builder', 'masters', slug],
    queryFn: () => fetchAgentMasters(slug),
  })
  const { data: forms = [] } = useQuery({
    ...getMasterFormsQueryOptions(),
    enabled: masters.length > 0,
  })
  if (!masters.length) return null

  const options = (forms as MasterFormItem[])
    .map((f) => ({ id: masterFormGuid(f) ?? '', name: f.name }))
    .filter((o) => o.id)

  return (
    <SettingsSection
      icon='lucide:database'
      isOpen={isOpen}
      title={t`Master forms`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1'>
        {masters.map((m) => {
          const chosen = agent.recordSources?.[m.name]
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
                rightSectionIcon='lucide:chevrons-up-down'
                clearable
                placeholder={
                  m.optional && !m.form && !m.formId
                    ? t`None (off)`
                    : t`Agent default: ${fallback}`
                }
                value={
                  chosen
                    ? options.find((o) => o.id === chosen) || {
                        id: chosen,
                        name: chosen,
                      }
                    : null
                }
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

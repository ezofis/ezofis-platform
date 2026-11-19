import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentVersionSummary } from '@/api/v6/agentBuilder'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import AgentChecksEditor from './AgentChecksEditor'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

const FAILURE_OPTIONS = [
  { id: 'route_to_review', name: 'Send to review' },
  { id: 'retry', name: 'Retry' },
  { id: 'stop', name: 'Stop' },
]

interface Props {
  agent: AgentNodeSettings
  slug: string
  summary: AgentVersionSummary | null
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/** What to do when the agent fails, and the agent's checks (edited agent-wide; severity can be raised per node). */
export default function AgentChecksSection({
  agent,
  slug,
  summary,
  update,
}: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <SettingsSection
      icon='lucide:shield-check'
      isOpen={isOpen}
      title={t`Checks`}
      variant='premium'
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='flex flex-col gap-2.5 py-1'>
        <SettingCard
          description={t`Choose the failure route under Connections & Routing.`}
          icon='lucide:circle-alert'
          iconClassName='text-red-10'
          title={t`When the agent fails`}
        >
          <InputSelect
            options={FAILURE_OPTIONS}
            rightSectionIcon='lucide:chevrons-up-down'
            value={
              FAILURE_OPTIONS.find((o) => o.id === agent.onFailed.policy) ||
              null
            }
            onChange={(val) =>
              val &&
              update((prev) => ({
                ...prev,
                onFailed: {
                  ...prev.onFailed,
                  maxAttempts:
                    val.id === 'retry'
                      ? (prev.onFailed.maxAttempts ?? 2)
                      : undefined,
                  policy: val.id as 'retry' | 'route_to_review' | 'stop',
                },
              }))
            }
          />
          {agent.onFailed.policy === 'retry' ? (
            <InputNumber
              allowDecimal={false}
              label={t`Attempts`}
              max={5}
              min={1}
              value={agent.onFailed.maxAttempts ?? 2}
              onChange={(v) =>
                update((prev) => ({
                  ...prev,
                  onFailed: {
                    ...prev.onFailed,
                    maxAttempts: v === '' ? 2 : Number(v),
                  },
                }))
              }
            />
          ) : null}
        </SettingCard>

        <SettingCard
          icon='lucide:shield-check'
          iconClassName='text-green-10'
          title={t`Checks`}
        >
          <AgentChecksEditor
            agent={agent}
            fallback={summary?.validators}
            slug={slug}
            update={update}
          />
        </SettingCard>
      </div>
    </SettingsSection>
  )
}

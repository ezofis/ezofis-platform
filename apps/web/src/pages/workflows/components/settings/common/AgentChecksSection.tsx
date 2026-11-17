import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentVersionSummary } from '@/api/v6/agentBuilder'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import AgentChecksEditor from './AgentChecksEditor'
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
      onToggle={() => setIsOpen(!isOpen)}
    >
      <div className='space-y-3'>
        <div className='space-y-1.5'>
          <div className='text-12 font-medium text-gray-12'>
            {t`When the agent fails`}
          </div>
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
          <p className='text-11 text-gray-9'>
            {t`Choose the failure route under Connections & Routing.`}
          </p>
        </div>

        <div className='space-y-1.5'>
          <div className='text-12 font-medium text-gray-12'>{t`Checks`}</div>
          <AgentChecksEditor
            agent={agent}
            fallback={summary?.validators}
            slug={slug}
            update={update}
          />
        </div>
      </div>
    </SettingsSection>
  )
}

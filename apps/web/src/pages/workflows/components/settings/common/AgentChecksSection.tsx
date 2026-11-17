import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentVersionSummary } from '@/api/v6/agentBuilder'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import SettingsSection from './SettingsSection'

const FAILURE_OPTIONS = [
  { id: 'route_to_review', name: 'Send to review' },
  { id: 'retry', name: 'Retry' },
  { id: 'stop', name: 'Stop' },
]

interface Props {
  agent: AgentNodeSettings
  summary: AgentVersionSummary | null
  update: (patch: (prev: AgentNodeSettings) => AgentNodeSettings) => void
}

/** What to do when the agent fails, and the agent's checks (stricter per node only). */
export default function AgentChecksSection({ agent, summary, update }: Props) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  const validators = summary?.validators || []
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
          {validators.length === 0 ? (
            <p className='text-11 text-gray-9'>
              {t`This agent version has no checks to tune.`}
            </p>
          ) : (
            validators.map((v) => {
              const strict =
                v.severity === 'error' ||
                agent.validatorOverrides?.[v.id] === 'error'
              return (
                <div
                  className='flex items-center justify-between gap-3 rounded-lg border border-gray-3 px-2.5 py-1.5'
                  data-testid={`agent-validator-${v.id}`}
                  key={v.id}
                >
                  <div className='min-w-0'>
                    <div className='truncate text-12 font-medium text-gray-12'>
                      {v.id}
                    </div>
                    <div className='line-clamp-2 text-11 text-gray-9'>
                      {v.message}
                    </div>
                  </div>
                  <InputSwitch
                    checked={strict}
                    disabled={v.severity === 'error'}
                    onChange={(checked) =>
                      update((prev) => {
                        const next = { ...prev.validatorOverrides }
                        if (checked) next[v.id] = 'error'
                        else delete next[v.id]
                        return { ...prev, validatorOverrides: next }
                      })
                    }
                  />
                </div>
              )
            })
          )}
          <p className='text-11 text-gray-9'>
            {t`A check can be made stricter here, never looser than the agent's own errors. Writing your own checks arrives next.`}
          </p>
        </div>
      </div>
    </SettingsSection>
  )
}

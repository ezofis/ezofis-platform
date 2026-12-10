import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { AgentVersionSummary } from '@/api/v6/agentBuilder'
import InputNumber from '@/components/base/inputs/InputNumber'
import cn from '@/utils/cn'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import AgentChecksEditor from './AgentChecksEditor'
import SettingCard from './SettingCard'
import SettingsSection from './SettingsSection'

type FailurePolicy = 'retry' | 'route_to_review' | 'stop'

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
  const failureChoices: { hint: string; id: FailurePolicy; label: string }[] = [
    {
      hint: t`A person checks the result before the request moves on.`,
      id: 'route_to_review',
      label: t`Human review`,
    },
    {
      hint: t`Runs the agent again, up to the number of attempts below.`,
      id: 'retry',
      label: t`Try again`,
    },
    {
      hint: t`The step fails and the request takes the failure route.`,
      id: 'stop',
      label: t`Fail the step`,
    },
  ]
  const choosePolicy = (policy: FailurePolicy) =>
    update((prev) => ({
      ...prev,
      onFailed: {
        ...prev.onFailed,
        maxAttempts:
          policy === 'retry' ? (prev.onFailed.maxAttempts ?? 2) : undefined,
        policy,
      },
    }))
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
          description={t`What happens when the agent's answer fails a check. Set the failure route under Outcome routing.`}
          icon='lucide:circle-alert'
          iconClassName='text-red-10'
          title={t`On guardrail failure`}
        >
          <div className='flex flex-col gap-2' role='radiogroup'>
            {failureChoices.map((o) => {
              const active = agent.onFailed.policy === o.id
              return (
                <button
                  aria-checked={active}
                  key={o.id}
                  role='radio'
                  type='button'
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors duration-150',
                    active
                      ? 'border-primary-8 bg-primary-1'
                      : 'border-gray-3 bg-surface hover:border-primary-6 active:bg-primary-1',
                  )}
                  onClick={() => choosePolicy(o.id)}
                >
                  <span
                    className={cn(
                      'mt-0.5 size-4 shrink-0 rounded-full border-2',
                      active
                        ? 'border-[5px] border-primary-9'
                        : 'border-gray-6',
                    )}
                  />
                  <span className='flex flex-col'>
                    <span className='text-13 font-medium text-gray-13'>
                      {o.label}
                    </span>
                    <span className='text-12 text-gray-10'>{o.hint}</span>
                  </span>
                </button>
              )
            })}
          </div>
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

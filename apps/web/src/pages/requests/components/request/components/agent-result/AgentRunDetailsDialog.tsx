import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type AgentRunEnvelope,
  type AgentRunNarrativeLine,
  getAgentRunRecord,
} from '@/api/v6/agentRuns'
import { describeRunLimits } from '@/api/v6/agentRunLimits'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

type Props = {
  env: AgentRunEnvelope
  /** The run's steps in plain language (from the ticket's agent-runs answer). */
  lines: AgentRunNarrativeLine[]
  nodeName: string
  opened: boolean
  onClose: () => void
}

const toneIcon = {
  neutral: { cls: 'text-gray-9', icon: 'lucide:circle-dot' },
  success: { cls: 'text-green-10', icon: 'lucide:circle-check' },
  warning: { cls: 'text-orange-10', icon: 'lucide:triangle-alert' },
} as const

/**
 * What the agent did, step by step, as short plain sentences. Everyone sees those. The technical side (model, tokens, run id and the raw
 * record) is shown only when the API sent it, and the API sends it only to a Tenant Admin or EZOFIS staff, so nothing here decides who is
 * an admin: a field that is not in the answer is simply not shown.
 */
const AgentRunDetailsDialog = ({
  env,
  lines,
  nodeName,
  opened,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const [showRaw, setShowRaw] = useState(false)
  const runId = env.run_id
  const technical = Boolean(env.model_ref || env.usage || runId)
  const limits = describeRunLimits(env.model_params)
  const tokensIn = env.usage?.tokens_in ?? 0
  const tokensOut = env.usage?.tokens_out ?? 0
  const seconds = ((env.usage?.latency_ms ?? 0) / 1000).toFixed(1)
  const raw = useQuery({
    enabled: opened && showRaw && Boolean(runId),
    queryFn: () => getAgentRunRecord(runId!),
    queryKey: ['agent-builder', 'run-record', runId],
  })

  return (
    <Modal opened={opened} width={560} onClose={onClose}>
      <div className='flex max-h-[80vh] flex-col gap-4 overflow-y-auto p-5'>
        <div className='flex items-start justify-between gap-3'>
          <h3 className='text-15 font-semibold text-gray-13'>
            {t`Run details`} · {nodeName}
          </h3>
          <Button
            color='gray'
            label={t`Close`}
            size='sm'
            variant='outline'
            onClick={onClose}
          />
        </div>
        {lines.length === 0 ? (
          <p className='text-13 text-gray-10'>{t`No steps were recorded for this run.`}</p>
        ) : (
          <ol className='flex flex-col gap-2.5' data-testid='run-steps'>
            {lines.map((line, index) => {
              const tone = toneIcon[line.tone] ?? toneIcon.neutral
              return (
                <li
                  key={`${line.seq ?? index}-${index}`}
                  className='flex items-start gap-2 text-13 text-gray-12'
                >
                  <Icon
                    className={cn('mt-0.5 size-4 shrink-0', tone.cls)}
                    icon={tone.icon}
                    aria-hidden
                  />
                  <span className='min-w-0 break-words'>{line.text}</span>
                </li>
              )
            })}
          </ol>
        )}
        {technical ? (
          <section
            className='rounded-lg border border-gray-3 bg-gray-2 p-3'
            data-testid='run-technical'
          >
            <p className='mb-2 text-12 font-semibold text-gray-11'>
              {t`Technical details (administrators only)`}
            </p>
            <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12 text-gray-11'>
              {env.model_ref ? (
                <>
                  <dt>{t`Model`}</dt>
                  <dd className='break-all'>{env.model_ref}</dd>
                </>
              ) : null}
              {env.agent_version ? (
                <>
                  <dt>{t`Version`}</dt>
                  <dd>{env.agent_version}</dd>
                </>
              ) : null}
              {limits ? (
                <>
                  <dt>{t`Limits`}</dt>
                  <dd>{limits}</dd>
                </>
              ) : null}
              {env.usage ? (
                <>
                  <dt>{t`Tokens`}</dt>
                  <dd>
                    {t`${tokensIn} in, ${tokensOut} out`}
                  </dd>
                  <dt>{t`Time`}</dt>
                  <dd>{t`${seconds} s`}</dd>
                </>
              ) : null}
              {runId ? (
                <>
                  <dt>{t`Run id`}</dt>
                  <dd className='break-all'>{runId}</dd>
                </>
              ) : null}
            </dl>
            {runId ? (
              <div className='mt-2'>
                <Button
                  color='gray'
                  label={showRaw ? t`Hide raw record` : t`Show raw record`}
                  size='sm'
                  variant='outline'
                  onClick={() => setShowRaw((v) => !v)}
                />
                {showRaw ? (
                  <pre className='mt-2 max-h-72 overflow-auto rounded bg-surface-primary p-2 text-11 text-gray-11'>
                    {raw.isLoading
                      ? t`Loading…`
                      : JSON.stringify(raw.data ?? null, null, 2)}
                  </pre>
                ) : null}
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </Modal>
  )
}

export default AgentRunDetailsDialog

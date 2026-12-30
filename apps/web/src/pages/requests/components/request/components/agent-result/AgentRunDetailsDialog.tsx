import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { describeRunLimits } from '@/api/v6/agentRunLimits'
import { readModelUse } from '@/api/v6/agentRunModels'
import {
  type AgentRunEnvelope,
  type AgentRunNarrativeLine,
  getAgentRunRecord,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import AgentRunModelRows from '@/components/common/AgentRunModelRows'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import { plainStep } from './plainStep'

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
 * record) is shown only when the API sent it, and the API sends it only to an Admin or EZOFIS staff, so nothing here decides who is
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
  const [showTechnical, setShowTechnical] = useState(false)
  const runId = env.run_id
  const technical = Boolean(env.model_ref || env.usage || runId)
  const limits = describeRunLimits(env.model_params)
  const { fellBack } = readModelUse(env.model_params)
  const tokensIn = env.usage?.tokens_in ?? 0
  const tokensOut = env.usage?.tokens_out ?? 0
  const seconds = ((env.usage?.latency_ms ?? 0) / 1000).toFixed(1)
  const raw = useQuery({
    enabled: opened && showRaw && Boolean(runId),
    queryKey: ['agent-builder', 'run-record', runId],
    queryFn: () => getAgentRunRecord(runId!),
  })

  const rawText = JSON.stringify(raw.data ?? null, null, 2)
  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(rawText)
      showToast({ message: t`Raw record copied`, variant: 'success' })
    } catch {
      showToast({ message: t`Could not copy the raw record`, variant: 'error' })
    }
  }

  return (
    <Modal opened={opened} width={560} onClose={onClose}>
      <div className='flex items-center gap-3 border-b border-gray-3 px-5 py-3'>
        <AiBrandIcon className='size-5 shrink-0' variant='outline-purple' />
        <div className='min-w-0 flex-1'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Run details`}</h3>
          <p className='truncate text-12 text-gray-10'>{nodeName}</p>
        </div>
        <IconButton
          ariaLabel={t`Close`}
          color='gray'
          icon='tabler:x'
          size='sm'
          variant='ghost'
          onClick={onClose}
        />
      </div>
      <div className='flex max-h-[70vh] flex-col gap-4 overflow-y-auto p-5'>
        {lines.length === 0 ? (
          <p className='text-13 text-gray-10'>{t`No steps were recorded for this run.`}</p>
        ) : (
          <ol
            className='shrink-0 divide-y divide-gray-3 rounded-xl border border-gray-3 bg-surface-primary'
            data-testid='run-steps'
          >
            {lines.map((line, index) => {
              const tone = toneIcon[line.tone] ?? toneIcon.neutral
              return (
                <li
                  className='flex items-start gap-2.5 px-3 py-2.5 text-13 text-gray-12'
                  key={`${line.seq ?? index}-${index}`}
                >
                  <Icon
                    className={cn('size-4 shrink-0', tone.cls)}
                    icon={tone.icon}
                    aria-hidden
                  />
                  <span className='min-w-0 break-words'>
                    {plainStep(line.text)}
                  </span>
                </li>
              )
            })}
          </ol>
        )}
        {technical ? (
          <section
            className='shrink-0 rounded-xl border border-gray-3 bg-gray-2 p-3'
            data-testid='run-technical'
          >
            <button
              aria-expanded={showTechnical}
              className='flex w-full items-center justify-between gap-2 text-left text-12 font-semibold text-gray-11 hover:text-gray-13'
              type='button'
              onClick={() => setShowTechnical((v) => !v)}
            >
              <span>
                {t`Technical details (administrators only)`}
                {fellBack ? (
                  <span className='ml-2 text-orange-10'>
                    {t`Another model answered`}
                  </span>
                ) : null}
              </span>
              <Icon
                icon='lucide:chevron-down'
                aria-hidden
                className={cn(
                  'size-4 shrink-0 transition-transform',
                  showTechnical && 'rotate-180',
                )}
              />
            </button>
            {showTechnical ? (
              <div className='mt-2'>
                <dl className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-12 text-gray-11'>
                  <AgentRunModelRows
                    params={env.model_params}
                    selected={env.model_ref}
                  />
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
                      <dd>{t`${tokensIn} in, ${tokensOut} out`}</dd>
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
                    <div className='flex items-center gap-2'>
                      <Button
                        color='gray'
                        size='sm'
                        variant='outline'
                        label={
                          showRaw ? t`Hide raw record` : t`Show raw record`
                        }
                        onClick={() => setShowRaw((v) => !v)}
                      />
                      {showRaw && raw.data ? (
                        <Button
                          color='gray'
                          icon='lucide:copy'
                          label={t`Copy`}
                          size='sm'
                          variant='outline'
                          onClick={() => void copyRaw()}
                        />
                      ) : null}
                    </div>
                    {showRaw ? (
                      <pre className='mt-2 max-h-72 overflow-auto rounded bg-surface-primary p-2 text-11 text-gray-11'>
                        {raw.isLoading ? t`Loading…` : rawText}
                      </pre>
                    ) : null}
                  </div>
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

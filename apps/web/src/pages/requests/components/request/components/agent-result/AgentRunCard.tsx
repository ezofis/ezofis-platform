import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import cn from '@/utils/cn'
import {
  chipForRun,
  formatDuration,
  scorePercent,
  type StatusMap,
} from './agentResultModel'
import StatusChip from './StatusChip'

type Props = {
  attempt?: number
  attention: number
  className?: string
  run: AgentRunEnvelope
  statusMap?: StatusMap | null
  /** Set for users holding the Agent Builder `view` action. */
  onOpenTrace?: () => void
}

const Fact = ({ label, value }: { label: string; value: string }) => (
  <div className='min-w-0'>
    <dt className='text-11 text-gray-9'>{label}</dt>
    <dd className='truncate text-13 font-medium text-gray-13'>{value}</dd>
  </div>
)

/** Outcome, confidence, version, model, tokens, duration, warnings, trace. */
const AgentRunCard = ({
  attempt,
  attention,
  className,
  run,
  statusMap,
  onOpenTrace,
}: Props) => {
  const { t } = useLingui()
  const chip = chipForRun(run, statusMap)
  const score = scorePercent(run.display?.score ?? undefined)
  const tokens = (run.usage?.tokens_in ?? 0) + (run.usage?.tokens_out ?? 0)
  return (
    <section
      aria-label={t`Agent run`}
      className={cn(
        'rounded-lg border border-gray-4 bg-surface p-3',
        className,
      )}
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 flex-wrap items-center gap-2'>
          <StatusChip chip={chip} size='md' />
          {attention > 0 ? (
            <span className='inline-flex items-center gap-1 text-12 font-medium text-orange-11'>
              <Icon
                className='size-4'
                icon='lucide:triangle-alert'
                aria-hidden
              />
              {attention === 1 ? t`1 warning` : t`${attention} warnings`}
            </span>
          ) : null}
        </div>
        {onOpenTrace ? (
          <Button
            icon='lucide:list-tree'
            label={t`Run details`}
            size='sm'
            variant='outline'
            onClick={onOpenTrace}
          />
        ) : null}
      </div>
      <dl className='mt-3 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-6'>
        <Fact
          label={t`Confidence`}
          value={score === undefined ? '—' : `${score}%`}
        />
        <Fact
          label={t`Agent`}
          value={`${run.agent} v${run.agent_version}${attempt && attempt > 1 ? ` · ${t`attempt`} ${attempt}` : ''}`}
        />
        <Fact label={t`Model`} value={run.model_ref || '—'} />
        <Fact
          label={t`Tokens`}
          value={tokens ? tokens.toLocaleString() : '—'}
        />
        <Fact
          label={t`Duration`}
          value={formatDuration(run.usage?.latency_ms)}
        />
        <Fact label={t`Run`} value={run.run_id.slice(0, 8)} />
      </dl>
    </section>
  )
}

export default AgentRunCard

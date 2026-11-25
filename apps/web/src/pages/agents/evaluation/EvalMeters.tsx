import { useLingui } from '@lingui/react/macro'
import type { ReadinessMeters } from '@/api/v6/agentEvaluation'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { percent } from './evaluationModel'

interface MeterProps {
  detail: string
  label: string
  ok: boolean
  testId: string
  value: string
}

/**
 * The three meters against the account's pass rules (design 3.4). Values,
 * thresholds, the minimum and every `ok` come from `publish-readiness`.
 */
export default function EvalMeters({
  readiness,
}: {
  readiness: ReadinessMeters
}) {
  const { t } = useLingui()
  const m = readiness.meters
  if (!m)
    return (
      <p className='text-13 text-gray-10' data-testid='eval-meters-empty'>
        {t`The pass rules show here once the agent has test cases.`}
      </p>
    )
  const correctNeeded = percent(m.correctDecisions.threshold)
  const importantNeeded = percent(m.importantCases.threshold)
  const importantCount = m.importantCases.count ?? 0
  const minimum = m.cases.minimum
  return (
    <div className='grid gap-3 sm:grid-cols-3' data-testid='eval-meters'>
      <Meter
        detail={t`At least ${correctNeeded} needed`}
        label={t`Correct decisions`}
        ok={m.correctDecisions.ok}
        testId='eval-meter-correct'
        value={percent(m.correctDecisions.value)}
      />
      <Meter
        detail={t`${importantNeeded} needed, ${importantCount} important cases`}
        label={t`Important cases`}
        ok={m.importantCases.ok}
        testId='eval-meter-important'
        value={percent(m.importantCases.value)}
      />
      <Meter
        detail={t`At least ${minimum} for a first version`}
        label={t`Test cases`}
        ok={m.cases.ok}
        testId='eval-meter-cases'
        value={String(m.cases.count)}
      />
    </div>
  )
}

function Meter({ detail, label, ok, testId, value }: MeterProps) {
  return (
    <div
      data-ok={ok}
      data-testid={testId}
      className={cn(
        'space-y-1 rounded-xl border p-3',
        ok ? 'border-green-4 bg-green-2' : 'border-red-4 bg-red-2',
      )}
    >
      <div className='flex items-center gap-1.5 text-12 text-gray-11'>
        <Icon
          name={ok ? 'lucide:circle-check' : 'lucide:circle-x'}
          className={cn(
            'size-4 shrink-0',
            ok ? 'text-green-11' : 'text-red-11',
          )}
        />
        <span>{label}</span>
      </div>
      <div className='text-20 font-semibold text-gray-12'>{value}</div>
      <div className='text-12 text-gray-10'>{detail}</div>
    </div>
  )
}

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
  /** Where the meter is now and where it has to be (0..1); only for share meters. */
  measure?: {
    needed: null | number | undefined
    value: null | number | undefined
  }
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
        measure={{
          needed: m.correctDecisions.threshold,
          value: m.correctDecisions.value,
        }}
      />
      <Meter
        detail={t`${importantNeeded} needed, ${importantCount} important cases`}
        label={t`Important cases`}
        ok={m.importantCases.ok}
        testId='eval-meter-important'
        value={percent(m.importantCases.value)}
        measure={{
          needed: m.importantCases.threshold,
          value: m.importantCases.value,
        }}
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

function Meter({ detail, label, measure, ok, testId, value }: MeterProps) {
  const { t } = useLingui()
  // A share that was never measured is not a failure: show it as waiting, not red.
  const waiting = measure ? measure.value == null : false
  const fill = Math.min(100, Math.max(0, (measure?.value ?? 0) * 100))
  const mark = measure?.needed == null ? null : measure.needed * 100
  return (
    <div
      data-ok={ok}
      data-testid={testId}
      className={cn(
        'flex flex-col gap-1 rounded-xl border p-3',
        waiting
          ? 'border-gray-4 bg-gray-2'
          : ok
            ? 'border-green-4 bg-green-2'
            : 'border-red-4 bg-red-2',
      )}
    >
      <div className='flex items-center gap-1.5 text-12 font-medium text-gray-11'>
        <Icon
          className={cn(
            'size-4 shrink-0',
            waiting ? 'text-gray-9' : ok ? 'text-green-11' : 'text-red-11',
          )}
          name={
            waiting
              ? 'lucide:circle-dashed'
              : ok
                ? 'lucide:circle-check'
                : 'lucide:circle-x'
          }
        />
        <span>{label}</span>
      </div>
      <div className='text-20 leading-7 font-semibold text-gray-13'>
        {value}
      </div>
      {measure ? (
        <div
          className='relative h-1.5 overflow-hidden rounded-full bg-gray-4'
          aria-hidden
        >
          <div
            style={{ width: `${fill}%` }}
            className={cn(
              'h-full rounded-full',
              ok ? 'bg-green-9' : 'bg-red-9',
            )}
          />
          {mark != null ? (
            <div
              className='absolute inset-y-0 w-0.5 bg-gray-12'
              style={{ left: `${mark}%` }}
            />
          ) : null}
        </div>
      ) : null}
      <div className='text-12 leading-4 text-gray-10'>
        {waiting ? t`Measured after a run. ${detail}` : detail}
      </div>
    </div>
  )
}

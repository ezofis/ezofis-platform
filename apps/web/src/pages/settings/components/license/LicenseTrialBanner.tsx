import { useLingui } from '@lingui/react/macro'
import { KeyRound } from 'lucide-react'
import type { LicenseSummaryResponse } from '@/api/v6/license'
import cn from '@/utils/cn'

type Props = {
  /** Plan name from the License Module (e.g. "Business"); falls back to "Production". */
  planName?: string
  summary: LicenseSummaryResponse
}

const formatDate = (iso: string) => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export default function LicenseTrialBanner({ planName, summary }: Props) {
  const { t } = useLingui()
  const isTrial = summary.planType === 'trial'
  const trialDay = summary.trialDay
  const trialLengthDays = summary.trialLengthDays
  const percentUsed = Math.min(
    100,
    Math.round((trialDay / Math.max(1, trialLengthDays)) * 100),
  )
  const startDate = formatDate(summary.trialStartDate)
  const expiryDate = formatDate(summary.trialExpiryDate)

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-gray-3 px-4 py-3',
        isTrial
          ? 'bg-gradient-to-r from-surface via-surface to-orange-2'
          : 'bg-surface',
      )}
    >
      <div className='flex min-w-0 items-center gap-3'>
        <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-primary-9 to-secondary-9 text-white'>
          <KeyRound size={16} strokeWidth={2} />
        </span>
        <div className='min-w-0'>
          <div className='flex items-center gap-2'>
            <span className='text-14 font-semibold text-text-primary'>
              {isTrial
                ? t`Trial Plan`
                : planName
                  ? t`${planName} Plan`
                  : t`Production Plan`}
            </span>
            {isTrial ? (
              <span className='rounded-full border border-orange-6 bg-orange-3 px-2 py-px text-[11px] font-bold tracking-wide text-orange-11 uppercase'>
                {t`Trial`}
              </span>
            ) : (
              <span className='rounded-full border border-green-6 bg-green-3 px-2 py-px text-[11px] font-bold tracking-wide text-green-11 uppercase'>
                {t`Active`}
              </span>
            )}
          </div>
          <div className='text-12 text-text-muted'>
            {t`Started ${startDate} · Expires ${expiryDate}`}
          </div>
        </div>
      </div>

      {isTrial ? (
        <div className='flex min-w-[220px] flex-1 items-center gap-4'>
          <div className='min-w-0 flex-1'>
            <div className='h-1.5 w-full overflow-hidden rounded-full bg-gray-3'>
              <div
                className='h-full rounded-full bg-gradient-to-r from-orange-9 to-red-9 transition-all duration-700 ease-out'
                style={{ width: `${percentUsed}%` }}
              />
            </div>
            <div className='mt-1 flex justify-between text-12 text-text-muted'>
              <span>{t`Day ${trialDay} of ${trialLengthDays}`}</span>
              <span>{t`${percentUsed}% used`}</span>
            </div>
          </div>
          <div className='shrink-0 text-right'>
            <div className='text-20 leading-none font-semibold text-orange-11'>
              {summary.daysRemaining}
            </div>
            <div className='mt-0.5 text-[11px] tracking-wide text-text-muted uppercase'>
              {t`days left`}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

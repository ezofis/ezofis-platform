import { useLingui } from '@lingui/react/macro'
import type { TryAnswer } from '@/api/v6/agentTry'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { checkCounts, formatSeconds } from './tryItModel'

/** Each check passed or failed, in the server's plain words. */
export const TryChecks = ({ answer }: { answer: TryAnswer }) => {
  const { t } = useLingui()
  if (!answer.checks.length)
    return (
      <p className='text-12 text-gray-10' data-testid='try-no-checks'>
        {t`No checks ran on this answer.`}
      </p>
    )
  const { failed, passed } = checkCounts(answer)
  return (
    <section aria-label={t`Checks`} className='space-y-2'>
      <h3 className='text-13 font-semibold text-gray-12'>
        {failed
          ? t`Checks: ${passed} passed, ${failed} failed`
          : t`Checks: all ${passed} passed`}
      </h3>
      <ul className='space-y-1.5'>
        {answer.checks.map((c, i) => (
          <li
            data-testid={c.ok ? 'try-check-ok' : 'try-check-failed'}
            key={i}
            className={cn(
              'flex items-start gap-2 rounded-md border p-2 text-13',
              c.ok
                ? 'border-green-4 bg-green-2 text-green-12'
                : c.severity === 'warning'
                  ? 'border-orange-4 bg-orange-2 text-orange-12'
                  : 'border-red-4 bg-red-2 text-red-12',
            )}
          >
            <Icon
              className='mt-0.5 shrink-0'
              name={c.ok ? 'lucide:circle-check' : 'lucide:circle-alert'}
            />
            <span>
              <span className='font-medium'>
                {c.ok
                  ? t`Passed`
                  : c.severity === 'warning'
                    ? t`Warning`
                    : t`Failed`}
                {': '}
              </span>
              {c.text}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The plain run record, collapsed. */
export const TrySteps = ({ steps }: { steps: string[] }) => {
  const { t } = useLingui()
  if (!steps.length) return null
  const count = steps.length
  return (
    <details className='rounded-md border border-gray-4 p-2 text-13'>
      <summary className='cursor-pointer text-gray-11 hover:text-gray-12'>
        {t`What the agent did, step by step (${count})`}
      </summary>
      <ol className='mt-2 list-decimal space-y-1 pl-5 text-gray-12'>
        {steps.map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </details>
  )
}

/** Only when the server sent the admin block (Tenant Admin, EZOFIS staff). */
export const TryAdminFacts = ({ answer }: { answer: TryAnswer }) => {
  const { t } = useLingui()
  const a = answer.admin
  if (!a) return null
  const seconds = formatSeconds(a.ms)
  const tokensIn = a.tokensIn ?? 0
  const tokensOut = a.tokensOut ?? 0
  return (
    <dl
      className='grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-gray-3 bg-gray-2 p-2.5 text-11 text-gray-11'
      data-testid='try-admin'
    >
      <dt className='col-span-2 font-semibold'>{t`Technical details (administrators only)`}</dt>
      {seconds ? (
        <>
          <dt>{t`Time`}</dt>
          <dd>{t`Done in ${seconds} seconds`}</dd>
        </>
      ) : null}
      {a.tokensIn != null || a.tokensOut != null ? (
        <>
          <dt>{t`Tokens`}</dt>
          <dd>{t`${tokensIn} in, ${tokensOut} out`}</dd>
        </>
      ) : null}
      {a.model ? (
        <>
          <dt>{t`Model`}</dt>
          <dd className='break-all'>{a.model}</dd>
        </>
      ) : null}
      {a.version != null ? (
        <>
          <dt>{t`Version`}</dt>
          <dd>{a.version}</dd>
        </>
      ) : null}
      {a.limits ? (
        <>
          <dt>{t`Limits`}</dt>
          <dd>{a.limits}</dd>
        </>
      ) : null}
      {a.runId ? (
        <>
          <dt>{t`Run id`}</dt>
          <dd className='break-all'>{a.runId}</dd>
        </>
      ) : null}
    </dl>
  )
}

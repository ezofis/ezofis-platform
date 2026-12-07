import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import useTryOnce, { TryOnceError } from './useTryOnce'

interface Props {
  /** False for people who may not start test runs: the panel is read-only. */
  canRun: boolean
  /** The agent has a published version (then that one runs, else the draft). */
  hasPublished: boolean
  slug: string
  onOpenTryIt: () => void
}

/**
 * "See how it works" (design 3.1/3.3): one input, Run, the answer in a plain
 * sentence with the check count. No files, no conversation, no saving as a
 * test case: that is the Try it tab. What ran is the server's own label.
 */
export default function SeeHowItWorks({
  canRun,
  hasPublished,
  slug,
  onOpenTryIt,
}: Props) {
  const { t } = useLingui()
  const [message, setMessage] = useState('')
  const run = useTryOnce(slug, hasPublished)
  const answer = run.data
  const passed = answer?.checks.filter((c) => c.ok).length ?? 0
  const total = answer?.checks.length ?? 0
  const error = run.error
  const seconds = ((answer?.admin?.ms ?? 0) / 1000).toFixed(1)
  const tokens =
    (answer?.admin?.tokensIn ?? 0) + (answer?.admin?.tokensOut ?? 0)
  const errorText =
    error instanceof TryOnceError && error.detail
      ? error.detail
      : t`The agent could not run just now. Nothing was changed. Try again in a minute.`

  return (
    <section
      className='flex min-h-[26rem] flex-col gap-3 rounded-xl border border-primary-4 bg-primary-2 p-4'
      data-testid='agent-see-how'
    >
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <div className='flex min-w-0 items-start gap-2.5'>
          <div className='flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary-9'>
            <AiBrandIcon className='size-4' variant='white' />
          </div>
          <div className='min-w-0'>
            <h2 className='text-13 font-semibold text-gray-13'>{t`See how it works`}</h2>
            <p className='text-12 text-gray-10'>
              {hasPublished
                ? t`Runs the published version. Nothing is saved or sent.`
                : t`Runs your draft. Nothing is saved or sent.`}
            </p>
          </div>
        </div>
        <button
          className='text-12 font-semibold whitespace-nowrap text-primary-11 hover:underline active:opacity-80'
          type='button'
          onClick={onOpenTryIt}
        >
          {t`Open full Try it`} →
        </button>
      </div>

      <p className='w-fit max-w-full rounded-xl border border-gray-3 bg-surface px-3 py-2.5 text-13 text-gray-13'>
        {t`Send a short request. I'll show what the agent decides and why.`}
      </p>

      {answer ? (
        <div
          className='space-y-1.5 rounded-xl border border-gray-3 bg-surface p-3'
          data-testid='agent-see-how-answer'
          role='status'
        >
          <p className='text-11 text-gray-10' data-testid='agent-see-how-label'>
            {answer.label}
          </p>
          <p className='text-13 text-gray-12'>
            {answer.status === 'needs_review'
              ? `${answer.summary} ${t`It would send this to a person to review.`}`.trim()
              : answer.summary}
          </p>
          <p
            className={cn(
              'flex items-center gap-1.5 text-12',
              passed === total ? 'text-green-11' : 'text-orange-11',
            )}
          >
            <Icon
              className='size-3.5'
              name={
                passed === total ? 'lucide:circle-check' : 'lucide:circle-alert'
              }
            />
            {total === 0
              ? t`No checks ran.`
              : t`${passed} of ${total} checks passed.`}
          </p>
          {answer.admin?.ms != null ? (
            <p
              className='text-11 text-gray-9'
              data-testid='agent-see-how-admin'
            >
              {t`Admins only: took ${seconds} seconds, ${tokens} tokens.`}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className='mt-auto space-y-2'>
        {canRun ? (
          <div className='flex items-center gap-2 rounded-xl border border-gray-4 bg-surface p-1.5 pl-3'>
            <div className='min-w-0 flex-1 [&_textarea]:!min-h-0 [&_textarea]:!border-0 [&_textarea]:!bg-transparent [&_textarea]:!px-0 [&_textarea]:!shadow-none'>
              <InputTextarea
                aria-label={t`What to give the agent`}
                minRows={1}
                placeholder={t`Type what a person would send...`}
                value={message}
                autosize
                onChange={(v) => setMessage(v.slice(0, 4000))}
              />
            </div>
            <Button
              disabled={!message.trim()}
              icon='lucide:play'
              label={t`Run`}
              loading={run.isPending}
              size='sm'
              onClick={() => run.mutate(message.trim())}
            />
          </div>
        ) : (
          <>
            <InputTextarea
              aria-label={t`What to give the agent`}
              minRows={1}
              placeholder={t`Type what a person would send...`}
              value={message}
              disabled
              onChange={setMessage}
            />
            <p className='text-12 text-gray-10'>{t`You can read this agent but not run it.`}</p>
          </>
        )}

        {run.isError ? (
          <p className='text-12 text-red-11' role='alert'>
            {errorText}
          </p>
        ) : null}
      </div>
    </section>
  )
}

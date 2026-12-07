import { useLingui } from '@lingui/react/macro'
import type { MailIntakeDone } from '@/lib/mailIntakeReturn'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

interface Props {
  /** The sign-in outcome to show; null keeps the popup closed. */
  result: MailIntakeDone | null
  onClose: () => void
  onTryAgain: () => void
}

/** Server errors can carry a whole stack trace; people only need a short line. */
const isTechnical = (message: string) =>
  message.length > 220 ||
  /\bat [A-Z][\w.]+\(|Exception\b|Npgsql|---> /.test(message)

/**
 * The last screen of connecting a Gmail or Outlook mailbox (Email watch › MailOwl), shown on the
 * workflow page with the same size and layout as the connect guide: connecting, connected, connected
 * without new-mail alerts, or failed with a way to try again.
 */
export default function MailboxConnectedDialog({
  result,
  onClose,
  onTryAgain,
}: Props) {
  const { t } = useLingui()
  if (!result) return null

  const isOutlook = result.provider === 'outlook'
  const providerTitle = isOutlook ? t`Outlook` : t`Gmail`
  const providerIcon = isOutlook
    ? 'vscode-icons:file-type-outlook'
    : 'logos:google-gmail'
  const state = result.linking
    ? 'linking'
    : !result.succeeded
      ? 'failed'
      : result.pushError
        ? 'warning'
        : 'connected'

  const rawError = result.error || ''
  const failedMessage = !rawError
    ? t`The sign-in did not finish.`
    : isTechnical(rawError)
      ? t`The server could not finish connecting the mailbox. Please try again in a minute.`
      : rawError
  const pushMessage =
    result.pushError && isTechnical(result.pushError)
      ? t`New-mail alerts could not be turned on right now. Please use Connect again in a minute.`
      : result.pushError

  const title =
    state === 'linking'
      ? t`Connecting ${providerTitle}…`
      : state === 'failed'
        ? t`${providerTitle} not connected`
        : t`${providerTitle} connected`
  const subtitle =
    state === 'linking'
      ? t`Linking the mailbox to this workflow. This takes a few seconds.`
      : state === 'failed'
        ? t`Nothing was changed. You can try again.`
        : t`The mailbox is linked to this workflow.`
  const points =
    state === 'connected'
      ? [
          t`New emails to this mailbox now start tickets in this workflow.`,
          t`Each email is saved as .eml with its attachments.`,
          t`Disconnect at any time from the Mailbox field.`,
        ]
      : state === 'warning'
        ? [
            t`The mailbox is linked, but new-mail alerts are off.`,
            pushMessage ?? '',
          ]
        : state === 'failed'
          ? [failedMessage]
          : []

  const badgeColor =
    state === 'linking'
      ? 'bg-primary-9'
      : state === 'failed'
        ? 'bg-red-9'
        : state === 'warning'
          ? 'bg-orange-9'
          : 'bg-green-9'
  const badgeIcon =
    state === 'linking'
      ? 'lucide:loader-2'
      : state === 'failed'
        ? 'lucide:x'
        : state === 'warning'
          ? 'lucide:triangle-alert'
          : 'lucide:check'

  return (
    <Modal
      // No scroll bar: the content is sized to fit; on a very short window it still scrolls with the wheel.
      className='[scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      opened
      width={880}
      onClose={onClose}
    >
      <div className='flex flex-col gap-4 p-5'>
        <div className='flex items-start justify-between gap-4'>
          <div className='flex items-start gap-3'>
            <Icon className='mt-1 size-9 shrink-0' name={providerIcon} />
            <div>
              <h2 className='text-xl font-semibold text-gray-12'>{title}</h2>
              <p className='mt-1 min-h-[2lh] max-w-xl text-sm text-gray-11'>
                {subtitle}
              </p>
            </div>
          </div>
          {state !== 'linking' ? (
            <button
              aria-label={t`Close`}
              className='rounded-md p-1 text-gray-10 hover:bg-gray-2 hover:text-gray-12'
              type='button'
              onClick={onClose}
            >
              <Icon className='size-5' name='lucide:x' />
            </button>
          ) : null}
        </div>

        {/* Same rows as the connect guide, so both popups are the same height. */}
        <div className='space-y-2'>
          <p className='text-13 font-medium text-gray-12'>
            {t`Which mailbox do you want to connect?`}
          </p>
          <div className='grid max-w-md grid-cols-2 gap-2'>
            {(
              [
                { icon: 'logos:google-gmail', id: 'gmail', label: t`Gmail` },
                {
                  icon: 'vscode-icons:file-type-outlook',
                  id: 'outlook',
                  label: t`Outlook`,
                },
              ] as const
            ).map((choice) => {
              const active = result.provider === choice.id
              return (
                <span
                  key={choice.id}
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-13 font-medium',
                    active
                      ? 'border-primary-9/45 bg-primary-3 text-primary-10'
                      : 'border-gray-3 bg-surface text-gray-9 opacity-60',
                  )}
                >
                  <Icon className='size-4.5 shrink-0' name={choice.icon} />
                  <span className='flex-1 text-left'>{choice.label}</span>
                  {active && <Icon className='size-4' name='lucide:check' />}
                </span>
              )
            })}
          </div>
        </div>

        <ul className='flex flex-wrap gap-x-5 gap-y-1 text-13 text-gray-11'>
          {[
            t`Only new emails after you connect`,
            t`Saved as .eml with attachments`,
            t`Disconnect at any time`,
          ].map((item) => (
            <li className='flex items-center gap-1.5' key={item}>
              <Icon className='size-4 text-green-10' name='lucide:check' />
              {item}
            </li>
          ))}
        </ul>

        <div aria-hidden className='flex gap-1.5'>
          {[0, 1].map((i) => (
            <span
              key={i}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                state === 'failed'
                  ? 'bg-red-7'
                  : state === 'linking' && i === 1
                    ? 'animate-pulse bg-primary-6'
                    : 'bg-primary-9',
              )}
            />
          ))}
        </div>

        <div className='grid min-h-[330px] gap-5 rounded-xl border border-gray-3 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'>
          <div className='flex flex-col items-center justify-center gap-4 rounded-lg bg-gray-2 p-8 text-center'>
            <div className='relative'>
              <span className='flex size-20 items-center justify-center rounded-2xl bg-surface shadow-sm'>
                <Icon className='size-11' name={providerIcon} />
              </span>
              <span
                className={cn(
                  'absolute -right-2 -bottom-2 flex size-8 items-center justify-center rounded-full border-2 border-surface text-white',
                  badgeColor,
                )}
              >
                <Icon
                  className={cn(
                    'size-4.5',
                    state === 'linking' && 'animate-spin',
                  )}
                  name={badgeIcon}
                />
              </span>
            </div>
            {result.email ? (
              <p className='text-sm font-medium break-all text-gray-12'>
                {result.email}
              </p>
            ) : null}
          </div>

          <div className='flex min-w-0 flex-col gap-3'>
            <span className='w-fit rounded-full border border-gray-4 px-3 py-1 text-12 font-semibold tracking-wide text-gray-11 uppercase'>
              {state === 'linking'
                ? t`Step 2 of 2`
                : state === 'failed'
                  ? t`Not finished`
                  : t`All done`}
            </span>
            <h3 className='text-lg font-semibold text-gray-12'>
              {state === 'linking'
                ? t`Almost there`
                : state === 'failed'
                  ? t`Something went wrong`
                  : state === 'warning'
                    ? t`Connected, with one thing to fix`
                    : t`You're all set`}
            </h3>
            {state === 'linking' ? (
              <p className='text-sm text-gray-11'>
                {t`Please keep this page open.`}
              </p>
            ) : (
              <ul className='space-y-1.5'>
                {points.filter(Boolean).map((point) => (
                  <li
                    className='flex items-start gap-2 text-13 text-gray-11'
                    key={point}
                  >
                    <Icon
                      name={
                        state === 'connected' ? 'lucide:check' : 'lucide:info'
                      }
                      className={cn(
                        'mt-0.5 size-4 shrink-0',
                        state === 'connected'
                          ? 'text-green-10'
                          : state === 'warning'
                            ? 'text-orange-9'
                            : 'text-red-9',
                      )}
                    />
                    <span className='break-words'>{point}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className='flex items-center justify-end gap-2'>
          {state === 'linking' ? null : state === 'failed' ? (
            <>
              <Button
                color='gray'
                label={t`Close`}
                size='sm'
                variant='outline'
                onClick={onClose}
              />
              <Button
                icon='lucide:rotate-ccw'
                label={t`Try again`}
                size='sm'
                onClick={onTryAgain}
              />
            </>
          ) : (
            <Button
              icon='lucide:check'
              label={t`Done`}
              size='sm'
              onClick={onClose}
            />
          )}
        </div>
      </div>
    </Modal>
  )
}

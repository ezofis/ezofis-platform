import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

type MockRow = { badge?: string; highlight?: boolean; label: string }

type GuideStep = {
  body: string
  illustration?: { rows: MockRow[]; url: string }
  link?: { label: string; url: string }
  points?: string[]
  title: string
}

type Props = {
  /** The connect form (Connect button): the guide's last step. */
  connectStep: ReactNode
  opened: boolean
  provider: 'gmail' | 'outlook'
  /** MailOwl (our own sign-in, the default) or WatchFox (its sign-in page opens in a new tab). */
  service?: 'mailowl' | 'watchfox'
  onClose: () => void
  /** Lets the user pick Gmail or Outlook inside the guide; left out while a sign-in is starting. */
  onProviderChange?: (provider: 'gmail' | 'outlook') => void
}

const PROVIDER_CHOICES = [
  { icon: 'logos:google-gmail', id: 'gmail', label: 'Gmail' },
  { icon: 'vscode-icons:file-type-outlook', id: 'outlook', label: 'Outlook' },
] as const

/**
 * Step-by-step guide shown before a workflow connects a Gmail or Outlook mailbox. Same look as the folder
 * storage guide (Settings › Folders): what to expect, a small picture of the sign-in page, then the connect step.
 */
export default function MailboxConnectGuide({
  connectStep,
  opened,
  provider,
  service = 'mailowl',
  onClose,
  onProviderChange,
}: Props) {
  const { t } = useLingui()
  const [index, setIndex] = useState(0)
  const isOutlook = provider === 'outlook'
  const icon = isOutlook
    ? 'vscode-icons:file-type-outlook'
    : 'logos:google-gmail'
  const title = isOutlook ? 'Outlook' : 'Gmail'

  useEffect(() => {
    if (opened) setIndex(0)
  }, [opened, provider])

  const { promises, steps, subtitle } = useMemo(() => {
    if (isOutlook) {
      return {
        promises: [
          t`Only new emails after you connect`,
          t`Saved as .eml with attachments`,
          t`Disconnect at any time`,
        ],
        steps: [
          {
            body: t`Click Connect, sign in with Microsoft and click Accept. Use the mailbox that receives the emails.`,
            illustration: {
              rows: [
                { label: t`Permissions requested` },
                { label: t`Read and write your mail` },
                {
                  badge: t`Accept`,
                  highlight: true,
                  label: t`Sign in to EZOFIS`,
                },
              ],
              url: 'login.microsoftonline.com',
            },
            link: {
              label: t`Open Outlook`,
              url: 'https://outlook.office.com/mail',
            },
            points: [
              t`Each new email starts tickets by this workflow's Tickets settings.`,
              t`Work account? Your IT admin may need to approve it once.`,
            ],
            title: t`Sign in with Microsoft and accept`,
          },
        ] as GuideStep[],
        subtitle: t`It takes about a minute. You sign in with Microsoft and allow EZOFIS to read new emails for this workflow.`,
      }
    }

    return {
      promises: [
        t`Only new emails after you connect`,
        t`Saved as .eml with attachments`,
        t`Disconnect at any time`,
      ],
      steps: [
        {
          body: t`Click Connect, choose the Google account that receives the emails and click Allow.`,
          illustration: {
            rows: [
              { label: t`EZOFIS wants access to your Google Account` },
              { label: t`Read and organise your emails` },
              { badge: t`Allow`, highlight: true, label: t`Continue` },
            ],
            url: 'accounts.google.com',
          },
          link: { label: t`Open Gmail`, url: 'https://mail.google.com' },
          points: [
            t`Each new email starts tickets by this workflow's Tickets settings.`,
            t`Tick every box Google shows, so EZOFIS can get new-mail alerts.`,
          ],
          title: t`Sign in with Google and allow access`,
        },
      ] as GuideStep[],
      subtitle: t`It takes about a minute. You sign in with Google and allow EZOFIS to read new emails for this workflow.`,
    }
  }, [isOutlook, t])

  // WatchFox: its own sign-in page (new tab) and only the email types picked on the card start tickets.
  const isWatchFox = service === 'watchfox'
  const shownPromises = isWatchFox
    ? [
        t`Only the email types you picked`,
        t`Pause or disconnect at any time`,
        t`Catch up on missed mail when you resume`,
      ]
    : promises
  const shownSubtitle = isWatchFox
    ? isOutlook
      ? t`It takes about a minute. WatchFox opens in a new tab, you sign in with Microsoft, and matching emails start this workflow.`
      : t`It takes about a minute. WatchFox opens in a new tab, you sign in with Google, and matching emails start this workflow.`
    : subtitle

  const total = steps.length + 1
  const stepNumber = index + 1
  const isLast = index >= steps.length
  const step = isLast ? null : steps[index]

  return (
    <Modal
      // No scroll bar: the content is sized to fit; on a very short window it still scrolls with the wheel.
      className='[scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
      opened={opened}
      width={880}
      onClose={onClose}
    >
      <div className='flex flex-col gap-4 p-5'>
        <div className='flex items-start justify-between gap-4'>
          <div className='flex items-start gap-3'>
            <Icon className='mt-1 size-9 shrink-0' name={icon} />
            <div>
              <h2 className='text-xl font-semibold text-gray-12'>
                {t`Connect ${title}`}
              </h2>
              <p className='mt-1 min-h-[2lh] max-w-xl text-sm text-gray-11'>
                {shownSubtitle}
              </p>
            </div>
          </div>
          <button
            aria-label={t`Close`}
            className='rounded-md p-1 text-gray-10 hover:bg-gray-2 hover:text-gray-12'
            type='button'
            onClick={onClose}
          >
            <Icon className='size-5' name='lucide:x' />
          </button>
        </div>

        <div className='space-y-2'>
          <p className='text-13 font-medium text-gray-12'>
            {t`Which mailbox do you want to connect?`}
          </p>
          <div className='grid max-w-md grid-cols-2 gap-2'>
            {PROVIDER_CHOICES.map((choice) => {
              const active = provider === choice.id
              return (
                <button
                  aria-pressed={active}
                  disabled={!onProviderChange}
                  key={choice.id}
                  type='button'
                  className={cn(
                    'flex items-center gap-2 rounded-xl border px-3 py-2.5 text-13 font-medium transition-colors disabled:cursor-not-allowed',
                    active
                      ? 'border-primary-9/45 bg-primary-3 text-primary-10'
                      : 'border-gray-3 bg-surface text-gray-11 hover:border-gray-4 hover:text-gray-12',
                  )}
                  onClick={() => onProviderChange?.(choice.id)}
                >
                  <Icon className='size-4.5 shrink-0' name={choice.icon} />
                  <span className='flex-1 text-left'>{choice.label}</span>
                  {active && <Icon className='size-4' name='lucide:check' />}
                </button>
              )
            })}
          </div>
        </div>

        <ul className='flex flex-wrap gap-x-5 gap-y-1 text-13 text-gray-11'>
          {shownPromises.map((item) => (
            <li className='flex items-center gap-1.5' key={item}>
              <Icon className='size-4 text-green-10' name='lucide:check' />
              {item}
            </li>
          ))}
        </ul>

        <div className='flex gap-1.5' aria-hidden>
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className={cn(
                'h-1.5 flex-1 rounded-full transition-colors',
                i <= index ? 'bg-primary-9' : 'bg-gray-3',
              )}
            />
          ))}
        </div>

        {/* Fixed height, shared with MailboxConnectedDialog, so every screen of the connect flow is the same size. */}
        <div className='grid min-h-[330px] gap-5 rounded-xl border border-gray-3 p-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'>
          {step?.illustration ? (
            <StepIllustration
              caption={t`Illustration. The real page may look slightly different.`}
              illustration={step.illustration}
            />
          ) : (
            <div className='flex flex-col items-center justify-center gap-3 rounded-lg bg-gray-2 p-6 text-center'>
              <Icon className='size-14' name={icon} />
              <p className='text-sm text-gray-11'>
                {t`EZOFIS saves each new email as .eml with its attachments and starts tickets in this workflow.`}
              </p>
            </div>
          )}

          <div className='flex min-w-0 flex-col gap-3'>
            <span className='w-fit rounded-full border border-gray-4 px-3 py-1 text-12 font-semibold tracking-wide text-gray-11 uppercase'>
              {t`Step ${stepNumber} of ${total}`}
            </span>
            {step ? (
              <>
                <h3 className='text-lg font-semibold text-gray-12'>
                  {step.title}
                </h3>
                <p className='text-sm text-gray-11'>{step.body}</p>
                {step.points?.length ? (
                  <ul className='space-y-1.5'>
                    {step.points.map((point) => (
                      <li
                        className='flex items-start gap-2 text-13 text-gray-11'
                        key={point}
                      >
                        <Icon
                          className='mt-0.5 size-4 shrink-0 text-primary-9'
                          name='lucide:info'
                        />
                        {point}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className='mt-auto flex flex-wrap items-center gap-2 pt-2'>
                  {step.link ? (
                    <Button
                      color='gray'
                      icon='lucide:external-link'
                      label={step.link.label}
                      size='sm'
                      variant='outline'
                      onClick={() =>
                        globalThis.open(step.link!.url, '_blank', 'noopener')
                      }
                    />
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <h3 className='text-lg font-semibold text-gray-12'>
                  {t`Connect the mailbox`}
                </h3>
                {connectStep}
              </>
            )}
          </div>
        </div>

        <div className='flex items-center justify-between'>
          <Button
            color='gray'
            label={index === 0 ? t`Cancel` : t`Back`}
            size='sm'
            variant='outline'
            onClick={() => (index === 0 ? onClose() : setIndex(index - 1))}
          />
          {!isLast ? (
            <Button
              icon='lucide:arrow-right'
              label={t`Done, next`}
              size='sm'
              onClick={() => setIndex(index + 1)}
            />
          ) : null}
        </div>
      </div>
    </Modal>
  )
}

function StepIllustration({
  caption,
  illustration,
}: {
  caption: string
  illustration: { rows: MockRow[]; url: string }
}) {
  return (
    <div className='flex flex-col gap-2'>
      <div className='overflow-hidden rounded-lg border border-gray-4 bg-surface shadow-sm'>
        <div className='flex items-center gap-2 border-b border-gray-3 bg-gray-2 px-3 py-2'>
          <span className='flex gap-1'>
            <span className='size-2 rounded-full bg-gray-6' />
            <span className='size-2 rounded-full bg-gray-6' />
            <span className='size-2 rounded-full bg-gray-6' />
          </span>
          <span className='truncate rounded-md bg-surface px-2 py-0.5 font-mono text-11 text-gray-11'>
            {illustration.url}
          </span>
        </div>
        <div className='space-y-2 p-4'>
          {illustration.rows.map((row) => (
            <div
              key={row.label}
              className={cn(
                'flex items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-13',
                row.highlight
                  ? 'border-primary-8 bg-primary-1 font-medium text-gray-12 ring-2 ring-primary-4'
                  : 'border-gray-3 text-gray-10',
              )}
            >
              <span className='truncate'>{row.label}</span>
              {row.badge ? (
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-11 font-semibold',
                    row.highlight
                      ? 'bg-primary-9 text-white'
                      : 'bg-gray-3 text-gray-11',
                  )}
                >
                  {row.badge}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      <p className='text-12 text-gray-9'>{caption}</p>
    </div>
  )
}

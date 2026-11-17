import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

export type StorageGuideProvider = 'GCP' | 'GOOGLE_DRIVE' | 'ONEDRIVE'

type GuideStep = {
  body: string
  /** Text the user copies into the provider's page (e.g. EZOFIS's service-account email), with a Copy button. */
  copy?: string
  /** Small picture of the provider page this step happens on (not a screenshot). */
  illustration?: { rows: MockRow[]; url: string }
  link?: { label: string; url: string }
  points?: string[]
  title: string
}

type MockRow = { badge?: string; highlight?: boolean; label: string }

type Props = {
  /** The connect form (connection name, GCP fields, Connect button): the guide's last step. */
  connectStep: ReactNode
  /**
   * GCP: EZOFIS's own service account. When set, the customer only grants this email on their bucket (no key file),
   * and the guide shows that step with a copy button instead of the service-account and key steps.
   */
  gcpEzofisEmail?: string | null
  logo?: string
  opened: boolean
  provider: StorageGuideProvider
  title: string
  onClose: () => void
}

/**
 * Step-by-step guide shown before a folder connects to OneDrive, Google Drive or GCP: what the user needs and
 * what will happen, with links to the provider's own pages. The last step is the connect form itself.
 */
export default function StorageConnectGuide({
  connectStep,
  gcpEzofisEmail,
  logo,
  opened,
  provider,
  title,
  onClose,
}: Props) {
  const { t } = useLingui()
  const [index, setIndex] = useState(0)

  useEffect(() => {
    if (opened) setIndex(0)
  }, [opened, provider])

  const { promises, steps, subtitle } = useMemo(() => {
    if (provider === 'GCP' && gcpEzofisEmail) {
      return {
        promises: [
          t`Files stay in your own bucket`,
          t`No key file to download`,
          t`Disconnect at any time`,
        ],
        steps: [
          {
            body: t`In Google Cloud Console open Cloud Storage, then Buckets. Create a bucket for EZOFIS, or pick one you already have, and note its name.`,
            illustration: {
              rows: [
                { label: t`Buckets` },
                {
                  badge: t`Create`,
                  highlight: true,
                  label: 'my-company-documents',
                },
                { label: t`Location · Storage class` },
              ],
              url: 'console.cloud.google.com/storage',
            },
            link: {
              label: t`Open Cloud Storage`,
              url: 'https://console.cloud.google.com/storage/browser',
            },
            title: t`Create or choose a bucket`,
          },
          {
            body: t`Open the bucket, go to the Permissions tab and click Grant access. Paste the EZOFIS email below as the new principal, choose the role Storage Object Admin, and save.`,
            copy: gcpEzofisEmail,
            illustration: {
              rows: [
                { label: t`Permissions · Grant access` },
                {
                  badge: t`Role`,
                  highlight: true,
                  label: 'Storage Object Admin',
                },
                { label: t`New principals: EZOFIS email` },
              ],
              url: 'console.cloud.google.com/storage',
            },
            link: {
              label: t`Open Cloud Storage`,
              url: 'https://console.cloud.google.com/storage/browser',
            },
            points: [
              t`EZOFIS can then add, read and delete files in this bucket only. It can't change the bucket or reach other buckets.`,
            ],
            title: t`Give EZOFIS access to the bucket`,
          },
        ] as GuideStep[],
        subtitle: t`It takes about two minutes. You give EZOFIS access to one bucket; there's no key file to handle.`,
      }
    }

    if (provider === 'GCP') {
      return {
        promises: [
          t`Files stay in your own bucket`,
          t`Same folder structure as EZOFIS`,
          t`Disconnect at any time`,
        ],
        steps: [
          {
            body: t`In Google Cloud Console open Cloud Storage, then Buckets. Create a bucket for EZOFIS, or pick one you already have, and note its name.`,
            illustration: {
              rows: [
                { label: t`Buckets` },
                {
                  badge: t`Create`,
                  highlight: true,
                  label: 'my-company-documents',
                },
                { label: t`Location · Storage class` },
              ],
              url: 'console.cloud.google.com/storage',
            },
            link: {
              label: t`Open Cloud Storage`,
              url: 'https://console.cloud.google.com/storage/browser',
            },
            title: t`Create or choose a bucket`,
          },
          {
            body: t`Open IAM & Admin, then Service accounts, and create a service account for EZOFIS. Then open the bucket's Permissions tab and grant that service account the Storage Object Admin role.`,
            illustration: {
              rows: [
                { label: t`Service accounts` },
                {
                  badge: t`Role`,
                  highlight: true,
                  label: 'Storage Object Admin',
                },
                { label: t`Principals with access` },
              ],
              url: 'console.cloud.google.com/iam-admin',
            },
            link: {
              label: t`Open service accounts`,
              url: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
            },
            title: t`Give a service account access`,
          },
          {
            body: t`Open the service account, go to Keys, then Add key, Create new key, and choose JSON. A .json file downloads to your computer.`,
            illustration: {
              rows: [
                { label: t`Keys` },
                { badge: 'JSON', highlight: true, label: t`Create new key` },
                { label: t`Key type · P12` },
              ],
              url: 'console.cloud.google.com/iam-admin',
            },
            points: [
              t`Keep the file safe: anyone who has it can use the bucket.`,
            ],
            title: t`Download a JSON key`,
          },
        ] as GuideStep[],
        subtitle: t`It takes a few minutes in Google Cloud Console. You need a bucket and a service-account key.`,
      }
    }

    if (provider === 'GOOGLE_DRIVE') {
      return {
        promises: [
          t`Only files EZOFIS creates`,
          t`Same folder structure as EZOFIS`,
          t`Disconnect at any time`,
        ],
        steps: [
          {
            body: t`Use the Google account whose Drive should hold this folder's files, and make sure it has free space.`,
            illustration: {
              rows: [
                { label: t`My Drive` },
                { badge: t`Free`, highlight: true, label: t`Storage` },
                { label: t`Shared with me` },
              ],
              url: 'drive.google.com',
            },
            link: {
              label: t`Open Google Drive`,
              url: 'https://drive.google.com',
            },
            title: t`Have a Google account with Drive`,
          },
          {
            body: t`When you click Connect, Google asks you to choose an account and shows what EZOFIS may do. Allow it and you come back here.`,
            illustration: {
              rows: [
                { label: t`EZOFIS wants access to your Google Account` },
                { label: t`See and change only the files it creates` },
                { badge: t`Allow`, highlight: true, label: t`Continue` },
              ],
              url: 'accounts.google.com',
            },
            points: [
              t`EZOFIS sees only the files it creates itself, never the rest of your Drive.`,
              t`Files are saved in My Drive, in a folder named EZOFIS.`,
              t`If Google says the app isn't verified, ask your administrator.`,
            ],
            title: t`Sign in and allow access`,
          },
        ] as GuideStep[],
        subtitle: t`It takes about a minute. You sign in with Google and allow EZOFIS to save this folder's files.`,
      }
    }

    return {
      promises: [
        t`Only this folder's files`,
        t`Same folder structure as EZOFIS`,
        t`Disconnect at any time`,
      ],
      steps: [
        {
          body: t`Use the work, school or personal Microsoft account whose OneDrive should hold this folder's files, and make sure it has free space.`,
          illustration: {
            rows: [
              { label: t`My files` },
              { badge: t`Free`, highlight: true, label: t`Storage` },
              { label: t`Shared` },
            ],
            url: 'onedrive.live.com',
          },
          link: { label: t`Open OneDrive`, url: 'https://onedrive.live.com' },
          points: [
            t`Work or school account: your IT admin may need to approve EZOFIS the first time.`,
          ],
          title: t`Have a Microsoft account with OneDrive`,
        },
        {
          body: t`When you click Connect, Microsoft asks you to sign in and shows what EZOFIS may do. Click Accept and you come back here.`,
          illustration: {
            rows: [
              { label: t`Permissions requested` },
              { label: t`Read and write your files` },
              {
                badge: t`Accept`,
                highlight: true,
                label: t`Sign in to EZOFIS`,
              },
            ],
            url: 'login.microsoftonline.com',
          },
          points: [
            t`EZOFIS asks to read and write files in your OneDrive, and to read your name and email.`,
            t`Files are saved in your OneDrive, in a folder named EZOFIS.`,
          ],
          title: t`Sign in and accept`,
        },
      ] as GuideStep[],
      subtitle: t`It takes about a minute. You sign in with Microsoft and allow EZOFIS to save this folder's files.`,
    }
  }, [gcpEzofisEmail, provider, t])

  const total = steps.length + 1
  const stepNumber = index + 1
  const isLast = index >= steps.length
  const step = isLast ? null : steps[index]

  return (
    <Modal opened={opened} width={880} onClose={onClose}>
      <div className='flex flex-col gap-5 p-6'>
        <div className='flex items-start justify-between gap-4'>
          <div className='flex items-start gap-3'>
            {logo ? (
              <img alt='' className='mt-1 size-9 shrink-0' src={logo} />
            ) : null}
            <div>
              <h2 className='text-xl font-semibold text-gray-12'>
                {t`Connect ${title}`}
              </h2>
              <p className='mt-1 max-w-xl text-sm text-gray-11'>{subtitle}</p>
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

        <ul className='flex flex-wrap gap-x-5 gap-y-1 text-13 text-gray-11'>
          {promises.map((item) => (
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

        <div className='grid gap-6 rounded-xl border border-gray-3 p-5 md:grid-cols-[1fr_1fr]'>
          {step?.illustration ? (
            <StepIllustration
              caption={t`Illustration. The real page may look slightly different.`}
              illustration={step.illustration}
            />
          ) : (
            <div className='flex flex-col items-center justify-center gap-3 rounded-lg bg-gray-2 p-6 text-center'>
              {logo ? (
                <img alt='' className='size-14' src={logo} />
              ) : (
                <Icon className='size-12 text-primary-9' name='lucide:plug' />
              )}
              <p className='text-sm text-gray-11'>
                {provider === 'GCP'
                  ? t`EZOFIS keeps this folder's files in your bucket, under the folder prefix if you enter one, in the same structure.`
                  : t`EZOFIS creates a folder named EZOFIS and keeps this folder's files there, in the same structure.`}
              </p>
            </div>
          )}

          <div className='flex flex-col gap-3'>
            <span className='w-fit rounded-full border border-gray-4 px-3 py-1 text-12 font-semibold tracking-wide text-gray-11 uppercase'>
              {t`Step ${stepNumber} of ${total}`}
            </span>
            {step ? (
              <>
                <h3 className='text-lg font-semibold text-gray-12'>
                  {step.title}
                </h3>
                <p className='text-sm text-gray-11'>{step.body}</p>
                {step.copy ? <CopyField value={step.copy} /> : null}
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
                  {provider === 'GCP'
                    ? t`Connect the bucket`
                    : t`Name the connection and connect`}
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

/** A value to paste into the provider's page, shown in full with a Copy button. */
function CopyField({ value }: { value: string }) {
  const { t } = useLingui()
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked: the text stays selectable.
    }
  }

  return (
    <div className='flex items-center gap-2 rounded-lg border border-primary-6 bg-primary-1 p-2'>
      <code
        className='min-w-0 flex-1 truncate font-mono text-13 text-gray-12 select-all'
        title={value}
      >
        {value}
      </code>
      <Button
        color='primary'
        icon={copied ? 'lucide:check' : 'lucide:copy'}
        label={copied ? t`Copied` : t`Copy`}
        size='sm'
        variant='outline'
        onClick={() => void copy()}
      />
    </div>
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

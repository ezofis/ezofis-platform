import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import { AnimateFadeIn } from '@/components/common/animations'

interface Props {
  /** e.g. "View only", "View and act", "View and sign". */
  access: string
  title: string
  /** Right side, e.g. the Explore button for new guests. */
  action?: ReactNode
  expiresAtUtc?: null | string
  organizationName?: null | string
  sharedByEmail?: null | string
  sharedByName?: null | string
  onDismiss?: () => void
}

const formatDate = (value?: null | string) => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/**
 * Shared-link pages: what was shared, who shared it, and the access the recipient has, e.g.
 * "Shared with you by Arun S, Sterling Manufacturing Group (arun@…). Access: View only, until 31 Dec 2026."
 */
const ShareAccessBanner = ({
  access,
  action,
  expiresAtUtc,
  organizationName,
  sharedByEmail,
  sharedByName,
  title,
  onDismiss,
}: Props) => {
  const { t } = useLingui()

  const org = organizationName?.trim() || ''
  const name = sharedByName?.trim() || ''
  const email = sharedByEmail?.trim() || ''
  const until = formatDate(expiresAtUtc)

  const parts = [name, org].filter(
    (part, index, all) =>
      part &&
      all.findIndex((p) => p.toLowerCase() === part.toLowerCase()) === index,
  )
  const who =
    (parts.join(', ') || t`EZOFIS`) +
    (email && email.toLowerCase() !== name.toLowerCase() ? ` (${email})` : '')

  const details = until
    ? t`Shared with you by ${who}. Access: ${access}, until ${until}.`
    : t`Shared with you by ${who}. Access: ${access}.`

  return (
    <AnimateFadeIn className='flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-primary-3 bg-primary-2 px-4 py-2.5'>
      <div className='min-w-0 flex-1'>
        <p className='truncate text-14/5 font-semibold text-gray-12'>{title}</p>
        <p className='text-13/5 text-gray-11'>{details}</p>
      </div>
      {action || onDismiss ? (
        <div className='flex shrink-0 items-center gap-2'>
          {action}
          {onDismiss ? (
            <IconButton
              ariaLabel={t`Hide`}
              color='gray'
              icon='tabler:x'
              size='sm'
              variant='ghost'
              onClick={onDismiss}
            />
          ) : null}
        </div>
      ) : null}
    </AnimateFadeIn>
  )
}

ShareAccessBanner.displayName = 'ShareAccessBanner'
export default ShareAccessBanner

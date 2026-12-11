import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { getOutlookAdminConsentLink } from './outlookAdminConsent'

interface Props {
  /** solid: the main action of the screen; outline: a side action. */
  variant?: 'outline' | 'solid'
}

/**
 * Copies a ready-to-send message for the user's IT admin, with the Microsoft admin approval link for
 * EZOFIS. Admins tend to ignore a bare link, so the message says what it is and what to click.
 */
export default function AdminApprovalCopyButton({
  variant = 'outline',
}: Props) {
  const { t } = useLingui()
  const [isCopying, setIsCopying] = useState(false)

  const copy = async () => {
    setIsCopying(true)
    const link = await getOutlookAdminConsentLink()
    setIsCopying(false)
    if (!link) {
      showToast({
        message: t`We couldn't get the admin approval link. Please try again.`,
        variant: 'error',
      })
      return
    }
    const message = t`Hi, I'm connecting my Outlook mailbox to EZOFIS. It needs a one-time approval from our IT admin. Please open this link, sign in with your admin account and click Accept: ${link}`
    try {
      await navigator.clipboard.writeText(message)
      showToast({
        message: t`Message copied. Paste it in an email or chat to your IT admin.`,
        variant: 'success',
      })
    } catch {
      showToast({
        message: t`Couldn't copy. Send this link to your IT admin: ${link}`,
        variant: 'error',
      })
    }
  }

  return (
    <Button
      color={variant === 'solid' ? undefined : 'gray'}
      icon='lucide:copy'
      label={t`Copy message for my IT admin`}
      loading={isCopying}
      size='sm'
      variant={variant}
      onClick={() => void copy()}
    />
  )
}

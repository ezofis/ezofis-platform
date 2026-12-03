import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { PortalShareLink } from '@/pages/portal/helpers/portalLinks'
import type { Option } from '@/types/option'
import { sharePortalLink } from '@/api/v6/portalJson'
import { getUsers } from '@/api/v6/user'
import Button from '@/components/base/button/Button'
import CloseButton from '@/components/base/button/CloseButton'
import Icon from '@/components/base/icon/Icon'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import copyText from '@/pages/settings/components/mcp/copyText'

// The same limits as the API
const MAX_RECIPIENTS = 10
const MAX_MESSAGE_LENGTH = 1000
const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/

const emailOf = (option: Option) =>
  String(option.value || option.name || '')
    .trim()
    .toLowerCase()

const emailOption = (email: string, description?: string): Option => ({
  description,
  id: email,
  name: email,
  value: email,
})

interface Props {
  link: PortalShareLink
  onClose: () => void
}

// Emails a portal link from EZOFIS to colleagues or any typed address
const PortalSharePanel = ({ link, onClose }: Props) => {
  const { t } = useLingui()
  const [userOptions, setUserOptions] = useState<Option[]>([])
  const [recipients, setRecipients] = useState<Option[]>([])
  const [message, setMessage] = useState('')
  const [isSending, setIsSending] = useState(false)

  useEffect(() => {
    let mounted = true
    // Suggestions only: any address can still be typed if this fails
    void getUsers().then((response) => {
      if (!mounted || response.error || !Array.isArray(response.data)) return
      setUserOptions(
        response.data
          .filter((user) => Boolean(user.email?.trim()))
          .map((user) =>
            emailOption(
              user.email.trim().toLowerCase(),
              user.displayName || undefined,
            ),
          ),
      )
    })
    return () => {
      mounted = false
    }
  }, [])

  // Typed addresses are not in the user list, so keep them as options too
  const options = [
    ...userOptions,
    ...recipients.filter(
      (recipient) => !userOptions.some((user) => user.id === recipient.id),
    ),
  ]

  const changeRecipients = (next: Option[]) => {
    const emails = [...new Set(next.map(emailOf).filter(Boolean))]
    const valid = emails.filter((email) => EMAIL_PATTERN.test(email))
    if (valid.length < emails.length) {
      showToast({
        message: t`Enter a valid email address`,
        variant: 'error',
      })
    }
    if (valid.length > MAX_RECIPIENTS) {
      showToast({
        message: t`Share with up to ${MAX_RECIPIENTS} people at a time.`,
        variant: 'error',
      })
    }
    setRecipients(
      valid.slice(0, MAX_RECIPIENTS).map((email) => emailOption(email)),
    )
  }

  const share = async () => {
    setIsSending(true)
    const result = await sharePortalLink({
      message: message.trim(),
      portalId: Number(link.id),
      recipients: recipients.map(emailOf),
    })
    setIsSending(false)

    if (!result.data) {
      showToast({ message: result.error, variant: 'error' })
      return
    }

    const { failed } = result.data
    if (failed.length) {
      const addresses = failed.join(', ')
      showToast({
        message: t`Could not send to ${addresses}`,
        variant: 'error',
      })
      // Leave only the ones to try again
      setRecipients(failed.map((email) => emailOption(email)))
      return
    }

    showToast({ message: t`Portal link shared`, variant: 'success' })
    onClose()
  }

  return (
    <div className='flex flex-col text-left'>
      <div className='flex items-center justify-between gap-2 border-b border-[var(--gray-3)] py-2 pr-2 pl-3'>
        <span className='flex min-w-0 items-center gap-2 text-13 font-semibold text-[var(--gray-13)]'>
          <Icon
            className='size-4 shrink-0 text-[var(--primary-9)]'
            name='tabler:user-share'
          />
          <span className='truncate'>{t`Share portal link`}</span>
        </span>
        <CloseButton size='sm' onClick={onClose} />
      </div>

      <div className='flex flex-col gap-2.5 p-3'>
        <InputSelectMultiple
          createOptionLabel={() => t`Press Enter to add this email`}
          isCreatableSearch={(search) => EMAIL_PATTERN.test(search)}
          options={options}
          placeholder={t`Add names or emails`}
          searchPlaceholder={t`Search users or type email…`}
          value={recipients}
          clearable
          creatable
          searchable
          onChange={changeRecipients}
        />
        <InputTextarea
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={t`Add message (optional)`}
          value={message}
          onChange={setMessage}
        />
        <div className='flex items-center gap-2'>
          <Icon
            className='size-3.5 shrink-0 text-[var(--gray-9)]'
            name='lucide:link'
          />
          <span
            className='min-w-0 flex-1 truncate text-11 text-[var(--gray-10)]'
            title={link.url}
          >
            {link.url}
          </span>
          <Button
            icon='lucide:copy'
            label={t`Copy link`}
            size='xs'
            type='button'
            variant='ghost'
            onClick={() =>
              void copyText(
                link.url,
                t`Portal URL copied`,
                t`Could not copy URL`,
              )
            }
          />
        </div>
        <Button
          className='w-full justify-center'
          disabled={!recipients.length || isSending}
          label={t`Share`}
          loading={isSending}
          type='button'
          onClick={() => void share()}
        />
      </div>
    </div>
  )
}

PortalSharePanel.displayName = 'PortalSharePanel'
export default PortalSharePanel

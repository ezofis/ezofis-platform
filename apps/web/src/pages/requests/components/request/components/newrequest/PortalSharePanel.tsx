import { useLingui } from '@lingui/react/macro'
import { type KeyboardEvent, useEffect, useState } from 'react'
import type { PortalShareLink } from '@/pages/portal/helpers/portalLinks'
import { sharePortalLink } from '@/api/v6/portalJson'
import { getUsersUncancelled } from '@/api/v6/user'
import Button from '@/components/base/button/Button'
import CloseButton from '@/components/base/button/CloseButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import { isExternalUserRecord } from '@/components/common/share/shareRecipients'
import copyText from '@/pages/settings/components/mcp/copyText'
import cn from '@/utils/cn'

// The same limits as the API
const MAX_RECIPIENTS = 10
const MAX_MESSAGE_LENGTH = 1000
const MAX_SUGGESTIONS = 5
const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/

const normalizeEmail = (value: string) =>
  value.trim().replace(/,$/, '').toLowerCase()

const initialsOf = (email: string) =>
  email.split('@')[0].slice(0, 2).toUpperCase()

interface Props {
  link: PortalShareLink
  onClose: () => void
}

// Emails a portal link from EZOFIS to people outside the organisation: external
// users or any typed address, never the organisation's own users. Laid out like
// the "Share Request" popover on the request page.
const PortalSharePanel = ({ link, onClose }: Props) => {
  const { t } = useLingui()
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [internalEmails, setInternalEmails] = useState(new Set<string>())
  const [isLoadingUsers, setIsLoadingUsers] = useState(true)
  const [recipients, setRecipients] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [message, setMessage] = useState('')
  const [isSending, setIsSending] = useState(false)

  useEffect(() => {
    let mounted = true
    // If this fails, any address can still be typed
    void getUsersUncancelled().then((response) => {
      if (!mounted) return
      setIsLoadingUsers(false)
      if (response.error || !Array.isArray(response.data)) return
      const external = new Set<string>()
      const internal = new Set<string>()
      for (const user of response.data) {
        const email = user.email?.trim().toLowerCase()
        if (!email) continue
        if (isExternalUserRecord(user)) {
          external.add(email)
        } else {
          internal.add(email)
        }
      }
      setSuggestions([...external])
      setInternalEmails(internal)
    })
    return () => {
      mounted = false
    }
  }, [])

  const typed = normalizeEmail(search)
  const isTypedEmail = EMAIL_PATTERN.test(typed)
  const canShare = recipients.length > 0 || isTypedEmail
  // Chosen addresses stay on top; suggestions show only once something is typed
  const matches = typed
    ? suggestions
        .filter((email) => !recipients.includes(email) && email.includes(typed))
        .slice(0, MAX_SUGGESTIONS)
    : []
  const rows = [...recipients, ...matches]

  const showInternalUserError = () =>
    showToast({
      message: t`Internal users can't be invited.`,
      variant: 'error',
    })

  const showLimitError = () =>
    showToast({
      message: t`Share with up to ${MAX_RECIPIENTS} people at a time.`,
      variant: 'error',
    })

  const addRecipient = (email: string) => {
    if (!EMAIL_PATTERN.test(email)) {
      showToast({ message: t`Enter a valid email address`, variant: 'error' })
      return
    }
    if (internalEmails.has(email)) {
      showInternalUserError()
      return
    }
    if (!recipients.includes(email)) {
      if (recipients.length >= MAX_RECIPIENTS) {
        showLimitError()
        return
      }
      setRecipients([...recipients, email])
    }
    setSearch('')
  }

  const toggleRecipient = (email: string) => {
    if (recipients.includes(email)) {
      setRecipients(recipients.filter((recipient) => recipient !== email))
      return
    }
    addRecipient(email)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' && event.key !== ',') return
    event.preventDefault()
    if (typed) addRecipient(typed)
  }

  const share = async () => {
    // A typed address counts even before Enter is pressed
    const targets = [
      ...new Set(isTypedEmail ? [...recipients, typed] : recipients),
    ]
    // Also catches an address chosen before the user list arrived
    const external = targets.filter((email) => !internalEmails.has(email))
    if (external.length < targets.length) {
      showInternalUserError()
      setRecipients(external)
      setSearch('')
      return
    }
    if (targets.length > MAX_RECIPIENTS) {
      showLimitError()
      return
    }

    setIsSending(true)
    const result = await sharePortalLink({
      message: message.trim(),
      portalId: Number(link.id),
      recipients: targets,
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
      setRecipients(failed)
      setSearch('')
      return
    }

    showToast({ message: t`Portal link shared`, variant: 'success' })
    onClose()
  }

  return (
    <div className='flex flex-col text-left'>
      <div className='flex items-center justify-between gap-2 border-b border-[var(--gray-2)] px-4 py-3'>
        <span className='flex min-w-0 items-center gap-2 text-13 font-semibold text-[var(--gray-13)]'>
          <Icon
            className='size-4 shrink-0 text-[var(--primary-9)]'
            name='tabler:user-share'
          />
          <span className='truncate'>{t`Share portal link`}</span>
        </span>
        <CloseButton size='sm' onClick={onClose} />
      </div>

      <div className='px-3 pt-3 pb-2'>
        <InputText
          leftSection={<Icon className='size-4' name='tabler:search' />}
          value={search}
          autoFocus
          placeholder={
            recipients.length ? t`Add more people...` : t`Add email to invite`
          }
          onChange={setSearch}
          onKeyDown={handleKeyDown}
        />
      </div>

      {rows.length > 0 ? (
        // Five rows tall at most; shorter only on very low windows
        <ul className='ez-scrollbar max-h-[clamp(96px,calc(100vh-350px),228px)] overflow-y-auto overscroll-contain px-2 py-1'>
          {rows.map((email) => {
            const isSelected = recipients.includes(email)
            return (
              <li key={email}>
                <label
                  className={cn(
                    'flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 transition-all hover:bg-[var(--gray-2)] active:scale-[0.99]',
                    isSelected && 'bg-[var(--primary-2)]',
                  )}
                >
                  <InputCheckbox
                    checked={isSelected}
                    className='cursor-pointer'
                    onChange={() => toggleRecipient(email)}
                  />
                  <span
                    className='flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--primary-3)] text-11 font-semibold text-[var(--primary-9)]'
                    aria-hidden
                  >
                    {initialsOf(email)}
                  </span>
                  <span
                    className='min-w-0 flex-1 truncate text-12 font-semibold text-[var(--gray-13)]'
                    title={email}
                  >
                    {email}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      ) : isTypedEmail ? (
        <p className='px-4 py-2 text-12 text-[var(--gray-10)]'>
          {t`Press Enter to add this email`}
        </p>
      ) : null}

      <div className='flex flex-col gap-3 border-t border-[var(--gray-2)] p-4'>
        {/* Cut here rather than maxLength, which adds a counter that Share
            Request does not have */}
        <InputTextarea
          placeholder={t`Add message (optional)`}
          resize='vertical'
          value={message}
          onChange={(value) => setMessage(value.slice(0, MAX_MESSAGE_LENGTH))}
        />
        <Button
          className='h-10 w-full justify-center rounded-[10px] text-14 font-semibold disabled:bg-[var(--gray-3)] disabled:text-[var(--gray-8)] disabled:opacity-100 disabled:shadow-none'
          disabled={!canShare || isSending || isLoadingUsers}
          label={t`Share`}
          loading={isSending}
          type='button'
          onClick={() => void share()}
        />
      </div>

      <div className='flex items-center gap-2 border-t border-[var(--gray-2)] px-4 py-2'>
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
            void copyText(link.url, t`Portal URL copied`, t`Could not copy URL`)
          }
        />
      </div>
    </div>
  )
}

PortalSharePanel.displayName = 'PortalSharePanel'
export default PortalSharePanel

import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import {
  connectEmailIntakeMailbox,
  disconnectEmailIntakeMailbox,
  type EmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import { startMailIntakeSignIn } from '@/pages/workflows/utils/mailIntakeSignIn'
import cn from '@/utils/cn'
import PanelCard from '../../panel-shell/PanelCard'
import MailboxConnectGuide from '../MailboxConnectGuide'
import MailboxConnectStep from '../MailboxConnectStep'
import { MAIL_INTAKE_RETRY_EVENT } from '../MailIntakeReturnFlow'

/** A mailbox already connected in Integrations, ready to be watched by this workflow. */
export interface IntegrationMailbox {
  connectorId: string
  email: string
  provider: Provider
}
interface Connection {
  email?: string
  externalAccountEmail?: string
  id?: null | number | string
  name?: string
}

type NewProvider = 'imap' | Provider

interface Props {
  workflowId: null | string
  /** A mailbox was disconnected here (its connector id), so the node can drop it too. */
  onDisconnected?: (connectorId: string) => void
  /** A mailbox from Integrations is now watched, so the node can use it when it has none yet. */
  onWatched?: (mailbox: IntegrationMailbox) => void
}

type Provider = 'gmail' | 'outlook'

const isOutlookCode = (code?: null | string) =>
  /outlook|microsoft|office/i.test(code || '')

const providerName = (provider: Provider) =>
  provider === 'outlook' ? 'Microsoft 365' : 'Gmail'

const emailKey = (email?: null | string) => (email || '').trim().toLowerCase()

/** Set once a workflow got (or was offered) its mailbox automatically, so a mailbox the user removes stays removed. */
const autoLinkKey = (workflowId: string) =>
  `email-intake:auto-linked:${workflowId}`

/** "2 min ago", "3 hours ago", in the reader's language. */
const timeAgo = (iso: string, locale?: string) => {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000)
  if (Number.isNaN(seconds)) return ''
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const abs = Math.abs(seconds)
  if (abs < 60) return format.format(seconds, 'second')
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return format.format(Math.round(seconds / 3600), 'hour')
  return format.format(Math.round(seconds / 86400), 'day')
}

/**
 * "Mailboxes to watch" on the Gmail / Outlook step: every mailbox whose new emails start a request in this workflow,
 * one row per address. "Add mailbox" opens an inline box to watch a mailbox already connected in Integrations, or to
 * sign in to a new one.
 */
export default function EmailMailboxesCard({
  workflowId,
  onDisconnected,
  onWatched,
}: Props) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [signingIn, setSigningIn] = useState<null | Provider>(null)
  const [newProvider, setNewProvider] = useState<NewProvider | null>(null)
  const [newAddress, setNewAddress] = useState('')
  // The step-by-step connect guide (same popup as before), opened by "Sign in with ..." and by "Try again".
  const [guideProvider, setGuideProvider] = useState<null | Provider>(null)
  const newProviderName =
    newProvider && newProvider !== 'imap' ? providerName(newProvider) : ''
  const closeAdd = () => {
    setAdding(false)
    setNewProvider(null)
    setNewAddress('')
  }
  const savedId = workflowId && workflowId !== 'new' ? workflowId : null
  const queryKey = ['email-intake', 'mailboxes', String(savedId)]

  const { data: mailboxes = [], isLoading } = useQuery({
    enabled: Boolean(savedId),
    queryKey,
    refetchOnWindowFocus: true,
    staleTime: 30 * 1000,
    queryFn: () => listEmailIntakeMailboxes(String(savedId)),
  })
  // Also loaded when the workflow has no mailbox yet, to link the account's only connected mailbox by itself.
  const noMailboxYet =
    Boolean(savedId) &&
    !isLoading &&
    mailboxes.length === 0 &&
    !localStorage.getItem(autoLinkKey(String(savedId)))
  const { data: gmailConnections, isSuccess: gmailLoaded } = useQuery({
    ...getConnectionQueryOptions('gmail'),
    enabled: adding || noMailboxYet,
  })
  const { data: outlookConnections, isSuccess: outlookLoaded } = useQuery({
    ...getConnectionQueryOptions('outlook'),
    enabled: adding || noMailboxYet,
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const onError = (error: unknown) =>
    showToast({
      message:
        error instanceof Error ? error.message : t`Something went wrong.`,
      variant: 'error',
    })

  // One row per address: the same account can be linked more than once.
  const watched = mailboxes.filter(
    (mailbox, index, list) =>
      !mailbox.externalAccountEmail ||
      list.findIndex(
        (other) =>
          emailKey(other.externalAccountEmail) ===
          emailKey(mailbox.externalAccountEmail),
      ) === index,
  )
  const watchedEmails = new Set(
    mailboxes.map((mailbox) => emailKey(mailbox.externalAccountEmail)),
  )

  // Every sign-in makes a connection named "Email Intake Gmail": list them by address, once each, and skip the ones
  // this workflow already watches.
  const fromIntegrations: IntegrationMailbox[] = []
  const seen = new Set<string>()
  const collect = (list: unknown, provider: Provider) => {
    if (!Array.isArray(list)) return
    for (const item of list as Connection[]) {
      const email = item.externalAccountEmail || item.email || ''
      const key = emailKey(email)
      if (item.id == null || !key || seen.has(key) || watchedEmails.has(key))
        continue
      seen.add(key)
      fromIntegrations.push({ connectorId: String(item.id), email, provider })
    }
  }
  collect(gmailConnections, 'gmail')
  collect(outlookConnections, 'outlook')

  const watch = useMutation({
    mutationFn: (mailbox: IntegrationMailbox) =>
      connectEmailIntakeMailbox(mailbox.connectorId, String(savedId)),
    onError,
    onSuccess: (_data, mailbox) => {
      onWatched?.(mailbox)
      closeAdd()
      void refresh()
    },
  })

  // No mailbox on this workflow yet and exactly one mailbox connected in Integrations (e.g. from the AP setup):
  // watch it right away, so it shows under the step without "Add mailbox". With several, the user picks one.
  const autoTried = useRef(false)
  useEffect(() => {
    if (!noMailboxYet || !gmailLoaded || !outlookLoaded || autoTried.current)
      return
    autoTried.current = true
    localStorage.setItem(autoLinkKey(String(savedId)), '1')
    if (fromIntegrations.length !== 1) return
    const only = fromIntegrations[0]
    const address = only.email
    watch.mutate(only, {
      onSuccess: () =>
        showToast({
          message: t`Watching ${address}, already connected in Integrations.`,
          variant: 'success',
        }),
    })
  }, [noMailboxYet, gmailLoaded, outlookLoaded]) // eslint-disable-line react-hooks/exhaustive-deps

  const disconnect = useMutation({
    mutationFn: (mailbox: EmailIntakeMailbox) =>
      disconnectEmailIntakeMailbox(mailbox.id),
    onError,
    onSuccess: (_data, mailbox) => {
      if (mailbox.connectorId) onDisconnected?.(String(mailbox.connectorId))
      void refresh()
    },
  })

  const signIn = async (provider: Provider) => {
    if (!savedId) return
    setSigningIn(provider)
    const error = await startMailIntakeSignIn(provider, savedId)
    if (error) {
      setSigningIn(null)
      const name = providerName(provider)
      onError(
        new Error(t`We couldn't start the ${name} sign-in. Please try again.`),
      )
    }
  }

  // "Try again" in the sign-in result popup reopens the guide on the provider that failed.
  useEffect(() => {
    const retry = (event: Event) => {
      const provider = (event as CustomEvent<{ provider?: Provider }>).detail
        ?.provider
      setGuideProvider(provider === 'outlook' ? 'outlook' : 'gmail')
    }
    window.addEventListener(MAIL_INTAKE_RETRY_EVENT, retry)
    return () => window.removeEventListener(MAIL_INTAKE_RETRY_EVENT, retry)
  }, [])

  const status = (mailbox: EmailIntakeMailbox) => {
    // Signed in, but Gmail / Outlook would not send new-mail alerts: new emails won't start requests yet.
    if (mailbox.lastError?.startsWith('New-mail alerts are off'))
      return {
        dot: 'bg-orange-9',
        text: t`Alerts off · connect again`,
        tone: 'text-orange-11',
      }
    if (mailbox.lastError)
      return { dot: 'bg-red-9', text: t`Needs attention`, tone: 'text-red-11' }
    if (!mailbox.isEnabled)
      return { dot: 'bg-gray-8', text: t`Paused`, tone: 'text-gray-10' }
    const ago = mailbox.lastPolledAtUtc
      ? timeAgo(mailbox.lastPolledAtUtc, i18n.locale)
      : ''
    const checked = ago ? t`checked ${ago}` : t`not checked yet`
    return {
      dot: 'bg-green-9',
      text: t`Connected · ${checked}`,
      tone: 'text-green-11',
    }
  }

  return (
    <PanelCard
      description={t`Every new email in these mailboxes can start a request. Add as many as you need.`}
      title={t`Mailboxes to watch`}
      action={
        savedId && !adding ? (
          <button
            className='flex h-8 shrink-0 items-center gap-1 rounded-lg border border-primary-4 bg-primary-1 px-2.5 text-12 font-semibold text-primary-9 transition-colors duration-150 hover:bg-primary-2 active:scale-[0.98]'
            type='button'
            onClick={() => setAdding(true)}
          >
            <Icon className='size-4' name='lucide:plus' />
            {t`Add mailbox`}
          </button>
        ) : undefined
      }
    >
      {!savedId ? (
        <p className='text-13 text-gray-10'>
          {t`Save the workflow first. Then add the mailboxes it should watch.`}
        </p>
      ) : isLoading ? (
        <p className='text-13 text-gray-10'>{t`Loading mailboxes...`}</p>
      ) : watched.length === 0 && !adding ? (
        <p className='text-13 text-gray-10'>
          {t`No mailbox yet. Add one so new emails start requests.`}
        </p>
      ) : null}

      {watched.map((mailbox) => {
        const provider: Provider = isOutlookCode(mailbox.connectorProviderCode)
          ? 'outlook'
          : 'gmail'
        const state = status(mailbox)
        return (
          <div
            className='animate-in fade-in flex items-center gap-3 rounded-xl border border-gray-3 bg-surface px-3 py-2.5 transition-colors duration-150 hover:border-gray-5'
            key={mailbox.id}
            title={mailbox.lastError || undefined}
          >
            <MailboxAvatar provider={provider} />
            <div className='flex min-w-0 flex-1 flex-col'>
              <span className='truncate text-14 font-semibold text-gray-13'>
                {mailbox.externalAccountEmail || t`Mailbox`}
              </span>
              <span className='flex items-center gap-1.5 text-12'>
                <span className={cn('size-1.5 rounded-full', state.dot)} />
                <span className='text-gray-10'>{providerName(provider)}</span>
                <span className='text-gray-8'>·</span>
                <span className={state.tone}>{state.text}</span>
              </span>
            </div>
            <IconButton
              ariaLabel={t`Stop watching`}
              color='red'
              icon='lucide:x'
              tooltip={t`Stop watching`}
              variant='ghost'
              loading={
                disconnect.isPending && disconnect.variables?.id === mailbox.id
              }
              onClick={() => disconnect.mutate(mailbox)}
            />
          </div>
        )
      })}

      {adding && savedId && (
        <div className='animate-in fade-in slide-in-from-top-1 flex flex-col gap-3 rounded-xl border-[1.5px] border-primary-9 bg-primary-1/40 p-3.5 duration-200'>
          <div className='flex items-center justify-between'>
            <span className='text-14 font-semibold text-gray-13'>
              {t`Add a mailbox`}
            </span>
            <IconButton
              ariaLabel={t`Close`}
              color='gray'
              icon='lucide:x'
              variant='ghost'
              onClick={closeAdd}
            />
          </div>

          <span className='text-11 font-bold tracking-wider text-gray-10 uppercase'>
            {t`Already connected in integrations`}
          </span>
          {fromIntegrations.length === 0 ? (
            <p className='text-13 text-gray-10'>
              {t`Every connected mailbox is already being watched.`}
            </p>
          ) : (
            fromIntegrations.map((mailbox) => (
              <div
                className='flex items-center gap-3 rounded-xl border border-gray-3 bg-surface px-3 py-2.5'
                key={mailbox.connectorId}
              >
                <MailboxAvatar provider={mailbox.provider} />
                <div className='flex min-w-0 flex-1 flex-col'>
                  <span className='truncate text-14 font-semibold text-gray-13'>
                    {mailbox.email}
                  </span>
                  <span className='text-12 text-gray-10'>
                    {providerName(mailbox.provider)}
                  </span>
                </div>
                <Button
                  label={t`Watch`}
                  size='sm'
                  loading={
                    watch.isPending &&
                    watch.variables?.connectorId === mailbox.connectorId
                  }
                  onClick={() => watch.mutate(mailbox)}
                />
              </div>
            ))
          )}

          <span className='mt-1 text-11 font-bold tracking-wider text-gray-10 uppercase'>
            {t`Or connect a new mailbox`}
          </span>
          <div
            aria-label={t`Email provider`}
            className='grid grid-cols-3 gap-1.5'
            role='radiogroup'
          >
            {(['gmail', 'outlook', 'imap'] as NewProvider[]).map((id) => (
              <button
                aria-checked={newProvider === id}
                key={id}
                role='radio'
                type='button'
                className={cn(
                  'h-10 rounded-lg border-[1.5px] text-12 font-semibold text-gray-13 transition-colors duration-150 active:scale-[0.98]',
                  newProvider === id
                    ? 'border-primary-9 bg-primary-1'
                    : 'border-gray-4 bg-surface hover:border-primary-6',
                )}
                onClick={() => setNewProvider(id)}
              >
                {id === 'imap' ? t`Other (IMAP)` : providerName(id)}
              </button>
            ))}
          </div>
          {newProvider && (
            <div className='animate-in fade-in flex flex-col gap-2.5 duration-150'>
              {newProvider === 'imap' ? (
                <p className='text-12 text-gray-10'>
                  {t`IMAP mailboxes are coming soon. Use Gmail or Microsoft 365 for now.`}
                </p>
              ) : (
                <>
                  <InputText
                    label={t`Email address`}
                    placeholder={t`name@your-domain.com`}
                    value={newAddress}
                    onChange={setNewAddress}
                  />
                  <span className='text-12 text-gray-10'>
                    {t`The mailbox is also saved in Integrations, so other workflows can use it.`}
                  </span>
                </>
              )}
              <div className='flex justify-end gap-2'>
                <Button
                  label={t`Cancel`}
                  size='sm'
                  variant='outline'
                  onClick={closeAdd}
                />
                <Button
                  loading={signingIn !== null}
                  size='sm'
                  disabled={
                    newProvider === 'imap' || newAddress.trim().length < 4
                  }
                  label={
                    newProvider === 'imap'
                      ? t`Connect & watch`
                      : t`Sign in with ${newProviderName}`
                  }
                  onClick={() =>
                    newProvider !== 'imap' && setGuideProvider(newProvider)
                  }
                />
              </div>
            </div>
          )}
        </div>
      )}
      {guideProvider && savedId ? (
        <MailboxConnectGuide
          provider={guideProvider}
          opened
          connectStep={
            <MailboxConnectStep
              isConnecting={signingIn !== null}
              provider={guideProvider}
              onConnect={() => void signIn(guideProvider)}
            />
          }
          onClose={() => {
            if (signingIn === null) setGuideProvider(null)
          }}
        />
      ) : null}
      {watch.isPending && (
        <span className='flex items-center gap-1.5 text-12 text-gray-10'>
          <Icon className='size-3.5 animate-spin' name='lucide:loader-2' />
          {t`Linking the mailbox...`}
        </span>
      )}
    </PanelCard>
  )
}

/** Mailbox avatar: GM for Gmail, MS for Microsoft 365. */
function MailboxAvatar({ provider }: { provider: Provider }) {
  return (
    <span
      className={cn(
        'flex size-9 shrink-0 items-center justify-center rounded-full text-12 font-semibold',
        provider === 'outlook'
          ? 'bg-blue-2 text-blue-11'
          : 'bg-red-2 text-red-11',
      )}
    >
      {provider === 'outlook' ? 'MS' : 'GM'}
    </span>
  )
}

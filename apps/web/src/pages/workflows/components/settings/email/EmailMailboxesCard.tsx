import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useState } from 'react'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import {
  connectEmailIntakeMailbox,
  disconnectEmailIntakeMailbox,
  disconnectMailAccount,
  type EmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputText from '@/components/base/inputs/InputText'
import Popover from '@/components/base/Popover'
import showToast from '@/components/base/toast/showToast'
import { isDisconnectedConnection } from '@/pages/workflows/utils/isDisconnectedConnection'
import {
  SIGN_IN_BLOCKED,
  startMailIntakeSignIn,
} from '@/pages/workflows/utils/mailIntakeSignIn'
import cn from '@/utils/cn'
import PanelCard from '../../panel-shell/PanelCard'
import MailboxConnectGuide from '../MailboxConnectGuide'
import MailboxConnectStep from '../MailboxConnectStep'
import { MAIL_INTAKE_RETRY_EVENT } from '../MailIntakeReturnFlow'
import ImapConnectForm from './ImapConnectForm'
import MailboxProviderList, {
  type MailboxProvider,
} from './MailboxProviderList'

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

type OAuthProvider = 'gmail' | 'outlook'

interface Props {
  workflowId: null | string
  /**
   * A mailbox was removed or disconnected here (its connector ids and address), so the node can drop it too.
   * `nothingLeft`: this workflow watches no mailbox now.
   */
  onDisconnected?: (
    connectorIds: string[],
    email: string,
    nothingLeft: boolean,
  ) => void
  /** A mailbox from Integrations is now watched, so the node can use it when it has none yet. */
  onWatched?: (mailbox: IntegrationMailbox) => void
}
type Provider = 'imap' | OAuthProvider

const isOutlookCode = (code?: null | string) =>
  /outlook|microsoft|office/i.test(code || '')

const providerName = (provider: Provider) =>
  provider === 'imap'
    ? 'IMAP'
    : provider === 'outlook'
      ? 'Microsoft 365'
      : 'Gmail'

const providerOf = (code?: null | string): Provider =>
  /imap/i.test(code || '') ? 'imap' : isOutlookCode(code) ? 'outlook' : 'gmail'

const emailKey = (email?: null | string) => (email || '').trim().toLowerCase()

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
 * "Mailboxes to watch" on the Gmail / Outlook step: one searchable list, one row per address. Mailboxes whose new
 * emails start a request in this workflow come first (with Remove), then those connected in Integrations (with Watch).
 * Every row can also be disconnected, which signs EZOFIS out of that mailbox for the whole organization.
 * A new mailbox is signed in from "Add mailbox" beside the title.
 */
export default function EmailMailboxesCard({
  workflowId,
  onDisconnected,
  onWatched,
}: Props) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [onlyWatching, setOnlyWatching] = useState(false)
  const [signingIn, setSigningIn] = useState<null | OAuthProvider>(null)
  // The step-by-step connect guide, opened by "Connect new" and by "Try again".
  const [guideProvider, setGuideProvider] = useState<null | OAuthProvider>(null)
  const [showImap, setShowImap] = useState(false)
  const [adding, setAdding] = useState(false)
  // The address waiting for "Disconnect?" to be confirmed.
  const [disconnecting, setDisconnecting] = useState<null | string>(null)
  const savedId = workflowId && workflowId !== 'new' ? workflowId : null
  const queryKey = ['email-intake', 'mailboxes', String(savedId)]

  const { data: mailboxes = [], isLoading } = useQuery({
    enabled: Boolean(savedId),
    queryKey,
    refetchOnWindowFocus: true,
    staleTime: 30 * 1000,
    queryFn: () => listEmailIntakeMailboxes(String(savedId)),
  })
  const { data: gmailConnections } = useQuery({
    ...getConnectionQueryOptions('gmail'),
    enabled: Boolean(savedId),
  })
  const { data: outlookConnections } = useQuery({
    ...getConnectionQueryOptions('outlook'),
    enabled: Boolean(savedId),
  })

  const { data: imapConnections } = useQuery({
    ...getConnectionQueryOptions('imap'),
    enabled: Boolean(savedId),
  })

  const refresh = () => queryClient.invalidateQueries({ queryKey })
  const onError = (error: unknown) =>
    showToast({
      message:
        error instanceof Error ? error.message : t`Something went wrong.`,
      variant: 'error',
    })

  // One row per address: the same account can be linked more than once.
  const linksOf = (mailbox: EmailIntakeMailbox) => {
    const key = emailKey(mailbox.externalAccountEmail)
    return key
      ? mailboxes.filter(
          (other) => emailKey(other.externalAccountEmail) === key,
        )
      : [mailbox]
  }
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
      if (isDisconnectedConnection(item)) continue
      seen.add(key)
      fromIntegrations.push({ connectorId: String(item.id), email, provider })
    }
  }
  collect(gmailConnections, 'gmail')
  collect(outlookConnections, 'outlook')
  collect(imapConnections, 'imap')

  const watch = useMutation({
    mutationFn: (mailbox: IntegrationMailbox) =>
      connectEmailIntakeMailbox(mailbox.connectorId, String(savedId)),
    onError,
    onSuccess: (_data, mailbox) => {
      onWatched?.(mailbox)
      void refresh()
    },
  })

  // A row stands for an address, so removing it removes every link of that address in this workflow.
  const removeLinks = async (links: EmailIntakeMailbox[], email: string) => {
    await Promise.all(
      links.map((link) => disconnectEmailIntakeMailbox(link.id)),
    )
    // Taken off the list now, so two quick removals don't each think the other mailbox is still watched.
    const left = queryClient.setQueryData<EmailIntakeMailbox[]>(
      queryKey,
      (current) =>
        current?.filter(
          (mailbox) => !links.some((link) => link.id === mailbox.id),
        ),
    )
    onDisconnected?.(
      links.map((link) => String(link.connectorId)),
      email,
      !left?.length,
    )
  }
  const remove = useMutation({
    mutationFn: (mailbox: EmailIntakeMailbox) =>
      removeLinks(linksOf(mailbox), mailbox.externalAccountEmail || ''),
    onError,
    onSettled: () => void refresh(),
  })

  // Disconnecting an address signs out every connection of it: one left over would keep it in the list.
  const disconnect = useMutation({
    mutationFn: async (email: string) => {
      const key = emailKey(email)
      const links = mailboxes.filter(
        (mailbox) => emailKey(mailbox.externalAccountEmail) === key,
      )
      const connectorIds = [
        gmailConnections,
        outlookConnections,
        imapConnections,
      ]
        .flatMap((list) => (Array.isArray(list) ? (list as Connection[]) : []))
        .filter(
          (item) =>
            item.id != null &&
            emailKey(item.externalAccountEmail || item.email) === key &&
            !isDisconnectedConnection(item),
        )
        .map((item) => String(item.id))
      // The watch goes first: turning off Outlook's alerts needs the sign-in.
      if (links.length) await removeLinks(links, email)
      await Promise.all(connectorIds.map(disconnectMailAccount))
      if (!links.length) onDisconnected?.(connectorIds, email, false)
    },
    onError,
    onSettled: () => {
      setDisconnecting(null)
      void refresh()
      void queryClient.invalidateQueries({ queryKey: ['connections'] })
    },
  })

  const signIn = async (provider: OAuthProvider) => {
    if (!savedId) return
    setSigningIn(provider)
    const error = await startMailIntakeSignIn(provider, savedId)
    setSigningIn(null)
    // The sign-in is in its own window now; its result shows in a popup here.
    if (!error) return setGuideProvider(null)
    const name = providerName(provider)
    onError(
      new Error(
        error === SIGN_IN_BLOCKED
          ? t`Allow pop-ups for this site, then try again.`
          : t`We couldn't start the ${name} sign-in. Please try again.`,
      ),
    )
  }

  const add = (provider: MailboxProvider) => {
    setAdding(false)
    setShowImap(provider === 'imap')
    if (provider !== 'imap') setGuideProvider(provider)
  }

  // "Try again" in the sign-in result popup reopens the guide on the provider that failed.
  useEffect(() => {
    const retry = (event: Event) => {
      const provider = (event as CustomEvent<{ provider?: OAuthProvider }>)
        .detail?.provider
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
        label: t`Alerts off`,
        text: t`Alerts off · connect again`,
        tone: 'text-orange-11',
      }
    if (mailbox.lastError)
      return {
        dot: 'bg-red-9',
        label: t`Needs attention`,
        text: t`Needs attention`,
        tone: 'text-red-11',
      }
    if (!mailbox.isEnabled)
      return {
        dot: 'bg-gray-8',
        label: t`Paused`,
        text: t`Paused`,
        tone: 'text-gray-10',
      }
    const ago = mailbox.lastPolledAtUtc
      ? timeAgo(mailbox.lastPolledAtUtc, i18n.locale)
      : ''
    const checked = ago ? t`checked ${ago}` : t`not checked yet`
    return {
      dot: 'bg-green-9',
      label: t`Watching`,
      text: t`Connected · ${checked}`,
      tone: 'text-green-11',
    }
  }

  const disconnectingEmail = disconnecting ?? ''
  const term = emailKey(search)
  const shownWatched = watched.filter((mailbox) =>
    emailKey(mailbox.externalAccountEmail).includes(term),
  )
  const shownAvailable = onlyWatching
    ? []
    : fromIntegrations.filter((mailbox) =>
        emailKey(mailbox.email).includes(term),
      )
  const filters = [
    { id: 'all', name: t`All` },
    { count: watched.length, id: 'watching', name: t`Watching` },
  ]

  return (
    <PanelCard
      description={t`Every new email in a watched mailbox can start a request.`}
      title={t`Mailboxes to watch`}
      action={
        savedId ? (
          <Popover
            opened={adding}
            position='bottom-end'
            width={320}
            target={
              <Button
                aria-expanded={adding}
                className='shrink-0 rounded-md font-semibold'
                color='primary'
                icon='lucide:plus'
                label={t`Add mailbox`}
                size='sm'
                suffixIcon='lucide:chevron-down'
                suffixIconClass='size-3.5'
                variant='subtle'
                onClick={() => setAdding((shown) => !shown)}
              />
            }
            onChange={setAdding}
          >
            <div className='flex flex-col p-1.5'>
              <MailboxProviderList onPick={add} />
            </div>
          </Popover>
        ) : undefined
      }
    >
      {!savedId ? (
        <p className='text-13 text-gray-10'>
          {t`Save the workflow first. Then add the mailboxes it should watch.`}
        </p>
      ) : isLoading ? (
        <p className='text-13 text-gray-10'>{t`Loading mailboxes...`}</p>
      ) : (
        <div className='overflow-hidden rounded-xl border border-gray-3'>
          <div className='flex flex-wrap items-center gap-2 px-3 py-2'>
            <InputText
              aria-label={t`Search mailboxes`}
              className='min-w-40 flex-1'
              leftSection={<Icon className='size-4' name='lucide:search' />}
              placeholder={t`Search mailboxes`}
              value={search}
              clearable
              onChange={setSearch}
            />
            <InputSegmentedControl
              className='w-52 shrink-0 [&_button]:whitespace-nowrap'
              options={filters}
              value={filters[onlyWatching ? 1 : 0]}
              onChange={(option) => setOnlyWatching(option.id === 'watching')}
            />
          </div>

          <div className='max-h-55 overflow-y-auto'>
            {shownWatched.map((mailbox) => {
              const provider = providerOf(mailbox.connectorProviderCode)
              const state = status(mailbox)
              return (
                <MailboxRow
                  email={mailbox.externalAccountEmail || t`Mailbox`}
                  key={mailbox.id}
                  provider={provider}
                  title={mailbox.lastError || state.text}
                >
                  <span
                    className={cn(
                      'flex shrink-0 items-center gap-1.5 text-12',
                      state.tone,
                    )}
                  >
                    <span className={cn('size-1.5 rounded-full', state.dot)} />
                    {state.label}
                  </span>
                  <Button
                    color='red'
                    label={t`Remove`}
                    size='sm'
                    variant='outline'
                    loading={
                      remove.isPending && remove.variables?.id === mailbox.id
                    }
                    onClick={() => remove.mutate(mailbox)}
                  />
                  {mailbox.externalAccountEmail && (
                    <DisconnectButton
                      email={mailbox.externalAccountEmail}
                      onClick={setDisconnecting}
                    />
                  )}
                </MailboxRow>
              )
            })}
            {shownAvailable.map((mailbox) => (
              <MailboxRow
                email={mailbox.email}
                key={mailbox.connectorId}
                provider={mailbox.provider}
              >
                <Button
                  label={t`Watch`}
                  size='sm'
                  loading={
                    watch.isPending &&
                    watch.variables?.connectorId === mailbox.connectorId
                  }
                  onClick={() => watch.mutate(mailbox)}
                />
                <DisconnectButton
                  email={mailbox.email}
                  onClick={setDisconnecting}
                />
              </MailboxRow>
            ))}
            {shownWatched.length + shownAvailable.length === 0 && (
              <p className='border-t border-gray-3 px-3 py-3 text-13 text-gray-10'>
                {term
                  ? t`No mailbox matches.`
                  : t`No mailbox yet. Connect one so new emails start requests.`}
              </p>
            )}
          </div>

          {showImap && (
            <ImapConnectForm
              onCancel={() => setShowImap(false)}
              onConnected={(mailbox) => {
                setShowImap(false)
                void queryClient.invalidateQueries({
                  queryKey: getConnectionQueryOptions('imap').queryKey,
                })
                watch.mutate({ ...mailbox, provider: 'imap' })
              }}
            />
          )}
        </div>
      )}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Disconnect`}
        description={t`EZOFIS signs out of ${disconnectingEmail} for your whole organization. Every workflow that uses it stops reading its emails. To use it again, connect it again.`}
        isConfirming={disconnect.isPending}
        opened={disconnecting !== null}
        title={t`Disconnect this mailbox?`}
        variant='danger'
        onCancel={() => setDisconnecting(null)}
        onConfirm={() => {
          if (disconnecting) disconnect.mutate(disconnecting)
        }}
      />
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
    </PanelCard>
  )
}

/** The provider's own icon, the same ones the canvas steps use. */
const providerIcon = (provider: Provider) =>
  provider === 'imap'
    ? 'lucide:server'
    : provider === 'outlook'
      ? 'vscode-icons:file-type-outlook'
      : 'logos:google-gmail'

function DisconnectButton({
  email,
  onClick,
}: {
  email: string
  onClick: (email: string) => void
}) {
  const { t } = useLingui()
  return (
    <IconButton
      ariaLabel={t`Disconnect ${email}`}
      color='gray'
      icon='lucide:unplug'
      size='sm'
      tooltip={t`Disconnect`}
      variant='ghost'
      onClick={() => onClick(email)}
    />
  )
}

function MailboxAvatar({ provider }: { provider: Provider }) {
  return (
    <span
      aria-label={providerName(provider)}
      className='flex size-6.5 shrink-0 items-center justify-center'
      role='img'
    >
      <Icon className='size-4.5' name={providerIcon(provider)} />
    </span>
  )
}

/** One slim mailbox row: provider icon, address, then its state and action. */
function MailboxRow({
  children,
  email,
  provider,
  title,
}: {
  children: ReactNode
  email: string
  provider: Provider
  title?: string
}) {
  return (
    <div
      className='animate-in fade-in flex h-11 items-center gap-2.5 border-t border-gray-3 px-3 transition-colors duration-150 hover:bg-gray-1'
      title={title}
    >
      <MailboxAvatar provider={provider} />
      <span className='min-w-0 flex-1 truncate text-13 font-semibold text-gray-13'>
        {email}
      </span>
      {children}
    </div>
  )
}

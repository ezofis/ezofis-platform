import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import connectorApi from '@/api/connector'
import {
  disconnectEmailIntakeMailbox,
  type EmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import workflowsApiV6 from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import {
  clearMailIntakeDone,
  peekMailIntakeDone,
  rememberMailIntakePending,
} from '@/lib/mailIntakeReturn'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import {
  isLinkingMailbox,
  onMailboxLinkChange,
} from '@/pages/workflows/utils/linkWorkflowMailbox'
import cn from '@/utils/cn'
import MailboxConnectGuide from './MailboxConnectGuide'
import { MAIL_INTAKE_RETRY_EVENT } from './MailIntakeReturnFlow'

interface Props {
  /** Provider picked first in the connect guide; the user can switch it there. */
  defaultProvider: 'gmail' | 'outlook'
  workflowId: string
  /** A mailbox was disconnected here (its connector id), so the node can drop it too. */
  onDisconnected?: (connectorId: string) => void
  onError: (error: unknown) => void
}

/**
 * Email watch › Mailbox › EZOFIS sign-in, built like the folder storage connection (Settings › Folders):
 * a field listing the connected mailboxes; Add mailbox opens the step-by-step guide, whose Connect button
 * sends this tab to the Google or Microsoft sign-in. /auth links the mailbox to this workflow and brings the
 * tab back here. New emails are then saved as .eml and start tickets by this workflow's email settings.
 */
export default function DirectMailboxPanel({
  defaultProvider,
  workflowId,
  onDisconnected,
  onError,
}: Props) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [provider, setProvider] = useState(defaultProvider)
  const [isConnecting, setIsConnecting] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const queryKey = ['email-intake', 'mailboxes', workflowId]

  const {
    data: mailboxes = [],
    isFetching,
    isLoading,
  } = useQuery({
    queryKey,
    refetchOnWindowFocus: true,
    // Loaded ahead when the builder opens; kept a while so reopening the node shows it at once.
    staleTime: 30 * 1000,
    queryFn: () => listEmailIntakeMailboxes(workflowId),
  })

  // The default mailbox may be linking right now (opening the node, Save, Activate): say so, and reload the list
  // by itself when it is done, so nobody has to press Refresh.
  const [linking, setLinking] = useState(() => isLinkingMailbox(workflowId))
  useEffect(() => {
    setLinking(isLinkingMailbox(workflowId))
    return onMailboxLinkChange(workflowId, () => {
      const now = isLinkingMailbox(workflowId)
      setLinking(now)
      if (!now) void queryClient.invalidateQueries({ queryKey })
    })
    // queryKey is rebuilt from workflowId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient, workflowId])

  const refresh = () => queryClient.invalidateQueries({ queryKey })

  // The same mailbox may also feed other workflows: each of them starts its own tickets for every email.
  const emails = mailboxes
    .map((mailbox) => mailbox.externalAccountEmail?.trim().toLowerCase())
    .filter((email): email is string => Boolean(email))
  const { data: alsoConnected = [] } = useQuery({
    enabled: emails.length > 0,
    queryKey: ['email-intake', 'also-connected', workflowId, emails.join(',')],
    staleTime: 60 * 1000,
    queryFn: async () => {
      const all = await listEmailIntakeMailboxes()
      const otherIds = [
        ...new Set(
          all
            .filter(
              (mailbox) =>
                mailbox.workflowId !== workflowId &&
                mailbox.isEnabled &&
                emails.includes(
                  mailbox.externalAccountEmail?.trim().toLowerCase() ?? '',
                ),
            )
            .map((mailbox) => mailbox.workflowId),
        ),
      ]
      return Promise.all(
        otherIds.map(async (id) => {
          const { data } = await workflowsApiV6.getWorkflowById(id, {
            skipCancellation: true,
          })
          return data?.name || id
        }),
      )
    },
  })

  const disconnect = useMutation({
    mutationFn: (mailboxId: string) => disconnectEmailIntakeMailbox(mailboxId),
    onError,
    onSuccess: (_data, mailboxId) => {
      const gone = mailboxes.find((mailbox) => mailbox.id === mailboxId)
      if (gone?.connectorId) onDisconnected?.(String(gone.connectorId))
      void refresh()
    },
  })

  const isOutlook = provider === 'outlook'
  const providerTitle = isOutlook ? 'Outlook' : 'Gmail'

  // Back from the sign-in: the builder already showed the popup and linked the mailbox. Pick the same
  // provider and refresh the list; "Try again" in that popup opens the connect guide here.
  useEffect(() => {
    const done = peekMailIntakeDone(workflowId)
    if (done && !done.linking) {
      clearMailIntakeDone()
      setProvider(done.provider)
      void queryClient.invalidateQueries({ queryKey })
    }
    const retry = () => setGuideOpen(true)
    window.addEventListener(MAIL_INTAKE_RETRY_EVENT, retry)
    return () => window.removeEventListener(MAIL_INTAKE_RETRY_EVENT, retry)
    // Runs once when the panel mounts for this workflow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowId])

  /** Sends this tab to the provider's sign-in; /auth links the mailbox and returns here. */
  const startSignIn = async () => {
    setIsConnecting(true)
    const response = await connectorApi.authorizeOAuth({
      name: `Email Intake ${providerTitle}`,
      providerCode: isOutlook ? 'OUTLOOK' : 'GMAIL',
      // MailOwl's own Gmail / Outlook app (catalog.EmailIntakeProviders), apart from other features.
      purpose: 'EmailIntake',
      // Come straight back to this workflow page (no in-between page); it reads the result from the URL.
      successRedirectUrl: `${window.location.origin}${window.location.pathname}${window.location.search}`,
    })
    if (response.error || !response.payload) {
      setIsConnecting(false)
      onError(
        new Error(
          response.error ||
            t`We couldn't start the ${providerTitle} sign-in. Please try again.`,
        ),
      )
      return
    }
    rememberMailIntakePending(
      workflowId,
      provider,
      useWorkflowStore.getState().selectedNode?.id,
    )
    window.location.assign(response.payload)
  }

  const withError = mailboxes.find((mailbox) => Boolean(mailbox.lastError))
  const errorEmail = withError?.externalAccountEmail || t`this mailbox`

  // Last step of the connect guide.
  const connectForm = (
    <div className='space-y-3'>
      <p className='text-13 text-gray-11'>
        {isOutlook
          ? t`You'll sign in with Microsoft, click Accept once, then come straight back here.`
          : t`You'll sign in with Google, click Allow, then come straight back here.`}
      </p>
      <div className='flex justify-end pt-1'>
        <Button
          icon='lucide:plug'
          label={t`Connect ${providerTitle}`}
          loading={isConnecting}
          size='sm'
          onClick={() => void startSignIn()}
        />
      </div>
    </div>
  )

  return (
    <div className='space-y-3 border-t border-gray-3/60 px-5 py-4'>
      <div className='flex items-center justify-between'>
        <span className='flex items-center gap-2 text-13 font-medium text-gray-12'>
          {t`Connected mailboxes`}
          {mailboxes.length > 0 ? (
            <span className='rounded-full bg-primary-3 px-2 py-0.5 text-11 font-semibold text-primary-10'>
              {mailboxes.length}
            </span>
          ) : null}
        </span>
        <button
          aria-label={t`Refresh`}
          className='rounded-md p-1 text-gray-9 hover:bg-gray-2 hover:text-gray-12'
          title={t`Refresh`}
          type='button'
          onClick={() => void refresh()}
        >
          <Icon
            className={cn('size-3.5', isFetching && 'animate-spin')}
            name='lucide:refresh-cw'
          />
        </button>
      </div>

      {isLoading ? (
        <div className='h-16 animate-pulse rounded-xl bg-gray-2' />
      ) : mailboxes.length === 0 && linking ? (
        <div className='flex items-center gap-3 rounded-xl border border-gray-3 bg-gray-1 px-4 py-4'>
          <Icon
            className='size-4 animate-spin text-primary-10'
            name='lucide:loader-2'
          />
          <span className='text-13 text-gray-11'>
            {t`Connecting your mailbox…`}
          </span>
        </div>
      ) : mailboxes.length === 0 ? (
        <div className='flex flex-col items-center gap-3 rounded-xl border border-dashed border-gray-4 bg-gray-1 px-4 py-6 text-center'>
          <span className='flex items-center gap-1.5'>
            <span className='flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm'>
              <Icon className='size-5' name='logos:google-gmail' />
            </span>
            <span className='flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm'>
              <Icon className='size-5' name='vscode-icons:file-type-outlook' />
            </span>
          </span>
          <span className='space-y-0.5'>
            <span className='block text-13 font-medium text-gray-12'>
              {t`No mailbox connected yet`}
            </span>
            <span className='block text-12 text-gray-10'>
              {t`Connect Gmail or Outlook and new emails start tickets here.`}
            </span>
          </span>
          <Button
            icon='lucide:plus'
            label={t`Add mailbox`}
            size='sm'
            onClick={() => setGuideOpen(true)}
          />
        </div>
      ) : (
        <>
          <div className='space-y-2'>
            {mailboxes.map((mailbox) => (
              <MailboxRow
                key={mailbox.id}
                mailbox={mailbox}
                disconnecting={
                  disconnect.isPending && disconnect.variables === mailbox.id
                }
                onDisconnect={() => disconnect.mutate(mailbox.id)}
              />
            ))}
          </div>
          <button
            className='flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-gray-4 px-3 py-2.5 text-13 font-medium text-primary-9 transition-colors hover:border-primary-7 hover:bg-primary-1'
            type='button'
            onClick={() => setGuideOpen(true)}
          >
            <Icon className='size-4' name='lucide:plus' />
            {t`Add mailbox`}
          </button>
        </>
      )}

      <MailboxConnectGuide
        connectStep={connectForm}
        opened={guideOpen}
        provider={provider}
        onClose={() => {
          if (!isConnecting) setGuideOpen(false)
        }}
        onProviderChange={isConnecting ? undefined : setProvider}
      />

      {withError ? (
        <div className='mt-2 space-y-1.5 rounded-lg border border-orange-6 bg-orange-2 p-3 text-13'>
          <p className='flex items-center gap-1.5 font-semibold text-gray-12'>
            <Icon
              className='size-4 shrink-0 text-orange-9'
              name='lucide:triangle-alert'
            />
            {t`Connected, but we can't read new emails`}
          </p>
          <p className='flex items-center gap-1.5 text-gray-11'>
            <Icon
              className='size-3.5 shrink-0 text-green-9'
              name='lucide:check'
            />
            {t`Signed in as ${errorEmail}`}
          </p>
          <p className='flex items-start gap-1.5 text-gray-11'>
            <Icon
              className='mt-0.5 size-3.5 shrink-0 text-red-9'
              name='lucide:x'
            />
            <span>{withError.lastError}</span>
          </p>
          <div className='flex justify-end gap-3 pt-0.5'>
            <button
              className='text-12 font-medium text-primary-9 hover:underline'
              type='button'
              onClick={() => {
                // Reconnect the same kind of mailbox that has the problem.
                setProvider(
                  withError.connectorProviderCode?.toUpperCase() === 'OUTLOOK'
                    ? 'outlook'
                    : 'gmail',
                )
                setGuideOpen(true)
              }}
            >
              {t`Connect again`}
            </button>
          </div>
        </div>
      ) : null}

      {alsoConnected.length > 0 ? (
        <div className='mt-2 flex items-start gap-1.5 rounded-lg border border-primary-6 bg-primary-1 p-3 text-13 text-gray-11'>
          <Icon
            className='mt-0.5 size-4 shrink-0 text-primary-9'
            name='lucide:info'
          />
          <span>
            {t`Also used by ${alsoConnected.join(', ')}. Each new email makes a ticket in each one.`}
          </span>
        </div>
      ) : null}
    </div>
  )
}

function MailboxRow({
  disconnecting,
  mailbox,
  onDisconnect,
}: {
  disconnecting: boolean
  mailbox: EmailIntakeMailbox
  onDisconnect: () => void
}) {
  const { t } = useLingui()
  const [confirming, setConfirming] = useState(false)
  const hasError = Boolean(mailbox.lastError)
  const label = mailbox.externalAccountEmail || t`Connected mailbox`
  const outlook = mailbox.connectorProviderCode?.toUpperCase() === 'OUTLOOK'
  const status = !mailbox.isEnabled ? 'off' : hasError ? 'error' : 'live'

  const lastCheck = mailbox.lastPolledAtUtc
    ? new Date(mailbox.lastPolledAtUtc)
    : null
  const lastCheckText = !lastCheck
    ? t`Waiting for the first email`
    : lastCheck.toDateString() === new Date().toDateString()
      ? t`Checked today at ${lastCheck.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : t`Checked ${lastCheck.toLocaleString([], { day: 'numeric', hour: '2-digit', minute: '2-digit', month: 'short' })}`

  return (
    <div
      className={cn(
        'group flex items-center gap-3 rounded-xl border bg-surface p-3 transition-colors',
        status === 'error'
          ? 'border-orange-6 bg-orange-1'
          : 'border-gray-3 hover:border-gray-4',
      )}
    >
      <span className='relative flex size-10 shrink-0 items-center justify-center rounded-xl bg-gray-2'>
        <Icon
          className='size-5'
          name={
            outlook ? 'vscode-icons:file-type-outlook' : 'logos:google-gmail'
          }
        />
        <span
          className={cn(
            'absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface',
            status === 'live'
              ? 'bg-green-9'
              : status === 'error'
                ? 'bg-orange-9'
                : 'bg-gray-7',
          )}
        />
      </span>

      <span className='min-w-0 flex-1'>
        <span
          className='block truncate text-13 font-medium text-gray-12'
          title={label}
        >
          {label}
        </span>
        <span className='flex items-center gap-1.5 text-12 text-gray-10'>
          <span
            className={cn(
              'font-medium',
              status === 'live'
                ? 'text-green-11'
                : status === 'error'
                  ? 'text-orange-11'
                  : 'text-gray-10',
            )}
          >
            {status === 'live'
              ? t`Live`
              : status === 'error'
                ? t`Needs attention`
                : t`Off`}
          </span>
          <span className='text-gray-7' aria-hidden>
            ·
          </span>
          <span className='truncate'>{lastCheckText}</span>
        </span>
      </span>

      {confirming ? (
        <span className='flex shrink-0 items-center gap-1'>
          <Button
            color='gray'
            label={t`Keep`}
            size='xs'
            variant='ghost'
            onClick={() => setConfirming(false)}
          />
          <Button
            color='red'
            label={t`Disconnect`}
            loading={disconnecting}
            size='xs'
            onClick={onDisconnect}
          />
        </span>
      ) : (
        <button
          aria-label={t`Disconnect ${label}`}
          className='shrink-0 rounded-lg p-1.5 text-gray-9 transition-colors hover:bg-red-2 hover:text-red-11'
          title={t`Disconnect`}
          type='button'
          onClick={() => setConfirming(true)}
        >
          <Icon className='size-4' name='lucide:unplug' />
        </button>
      )}
    </div>
  )
}

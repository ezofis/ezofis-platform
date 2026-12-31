import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useRef, useState } from 'react'
import { listEmailIntakeMailboxes } from '@/api/v6/emailIntake'
import {
  connectWatchFoxMailbox,
  deleteWatch,
  getWatchFoxTypes,
  getWorkflowWatches,
  isWatchFoxOutlook,
  pauseWatch,
  reconnectWatch,
  resumeWatch,
  updateWatchTypes,
  type WatchFoxLink,
  type WatchFoxProvider,
  type WatchFoxType,
  type WatchFoxWatch,
} from '@/api/v6/watchFox'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import showToast from '@/components/base/toast/showToast'
import {
  clearWatchFoxReturn,
  peekMailIntakeDone,
  peekWatchFoxReturn,
} from '@/lib/mailIntakeReturn'
import useDefaultSectionOpen from '@/pages/workflows/utils/useDefaultSectionOpen'
import cn from '@/utils/cn'
import DirectMailboxPanel from './DirectMailboxPanel'
import EmailTicketSettings from './EmailTicketSettings'
import { Caption, ChoicePill, SettingRow } from './EmailWatchParts'
import MailboxConnectGuide from './MailboxConnectGuide'
import WebhookOnlyPanel from './WebhookOnlyPanel'

type Mode = 'mailbox' | 'webhook'

interface Props {
  /** The mail node's own provider, used as the default choice. */
  defaultProvider: WatchFoxProvider
  workflowId: null | string
  /** The node already has an EZOFIS mailbox set (for example from the AP setup), even if it is not linked yet. */
  hasDirectConnection?: boolean
  /** An EZOFIS mailbox was disconnected (its connector id). */
  onMailboxDisconnected?: (
    connectorIds: string[],
    email: string,
    nothingLeft: boolean,
  ) => void
}

/**
 * Email watch for one workflow, as one card. Mailbox: connect an Outlook or Gmail mailbox,
 * choose which email types start it, and edit, pause or remove saved watches. Webhook only:
 * give a client's own tool the workflow's URL and key.
 */
export default function EmailWatchSection({
  defaultProvider,
  hasDirectConnection = false,
  workflowId,
  onMailboxDisconnected,
}: Props) {
  const { t } = useLingui()
  const bodyId = useId()
  const queryClient = useQueryClient()
  const defaultOpen = useDefaultSectionOpen()
  // Back from an EZOFIS sign-in for this workflow: reopen on that mailbox so its result shows.
  const [returnedFromSignIn] = useState(() =>
    workflowId ? peekMailIntakeDone(String(workflowId)) : null,
  )
  // Back from the WatchFox sign-in (its own tab): open on WatchFox and say how it went.
  const [watchFoxBack] = useState(() => peekWatchFoxReturn())
  const [isOpen, setIsOpen] = useState(
    defaultOpen || Boolean(returnedFromSignIn) || Boolean(watchFoxBack),
  )
  const [provider] = useState<WatchFoxProvider>(
    returnedFromSignIn?.provider ??
      (watchFoxBack?.provider
        ? isWatchFoxOutlook(watchFoxBack.provider)
          ? 'outlook'
          : 'gmail'
        : defaultProvider),
  )
  // Watch for: the connected mailboxes' types, or the types for the next mailbox.
  const [selectedTypes, setSelectedTypes] = useState<string[]>([])
  const [awaitingSignIn, setAwaitingSignIn] = useState(false)
  const [watchFoxGuideOpen, setWatchFoxGuideOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('mailbox')
  // WatchFox (hosted page) or EZOFIS sign-in (our Mail Connect page, whole emails as .eml).
  // EZOFIS Agent is the only choice for new mailboxes; WatchFox is offered only to workflows that already use it.
  const [via, setVia] = useState<'ezofis' | 'watchfox'>(
    watchFoxBack ? 'watchfox' : 'ezofis',
  )

  const watchesKey = ['watchfox', 'workflow-watches', workflowId]

  const watchFoxShown = useRef(false)
  useEffect(() => {
    if (!watchFoxBack || watchFoxShown.current) return
    watchFoxShown.current = true
    // Shown once: forget it so a later visit does not open the card again.
    clearWatchFoxReturn()
    showToast(
      watchFoxBack.succeeded
        ? {
            message: watchFoxBack.email
              ? t`${watchFoxBack.email} is connected through WatchFox.`
              : t`The mailbox is connected through WatchFox.`,
            variant: 'success',
          }
        : {
            message: t`The mailbox was not connected: ${watchFoxBack.error || 'the sign-in did not finish.'}`,
            variant: 'error',
          },
    )
    // Once, for the sign-in this tab came back from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { data: types = [] } = useQuery({
    enabled: isOpen && mode === 'mailbox',
    queryFn: getWatchFoxTypes,
    queryKey: ['watchfox', 'types'],
    staleTime: 5 * 60 * 1000,
  })

  const {
    data: watchData,
    isFetching,
    isLoading,
  } = useQuery({
    enabled: isOpen && mode === 'mailbox' && Boolean(workflowId),
    queryKey: watchesKey,
    // While the sign-in tab is open, look for the new mailbox every few seconds.
    refetchInterval: awaitingSignIn ? 5000 : false,
    refetchOnWindowFocus: true,
    queryFn: () => getWorkflowWatches(String(workflowId)),
  })

  const watches = watchData?.watches ?? []
  const refresh = () => queryClient.invalidateQueries({ queryKey: watchesKey })

  // EZOFIS Agent mailboxes of this workflow (same query as DirectMailboxPanel, so it is shared).
  const { data: agentMailboxes, isSuccess: agentLoaded } = useQuery({
    enabled: isOpen && mode === 'mailbox' && Boolean(workflowId),
    queryKey: ['email-intake', 'mailboxes', String(workflowId)],
    queryFn: () => listEmailIntakeMailboxes(String(workflowId)),
  })

  // Open on the way this workflow's mailboxes are actually connected, until the user picks one.
  const viaPicked = useRef(Boolean(returnedFromSignIn) || Boolean(watchFoxBack))
  const pickVia = (value: 'ezofis' | 'watchfox') => {
    viaPicked.current = true
    setVia(value)
  }
  useEffect(() => {
    if (viaPicked.current || !agentLoaded || !watchData) return
    const hasAgent = (agentMailboxes?.length ?? 0) > 0
    const hasWatchFox = watches.length > 0
    if (hasAgent && hasWatchFox) {
      viaPicked.current = true
    } else if (hasAgent) {
      viaPicked.current = true
      setVia('ezofis')
    } else if (hasWatchFox) {
      viaPicked.current = true
      setVia('watchfox')
    } else if (hasDirectConnection) {
      // Nothing linked yet, but the node already has an EZOFIS mailbox (it links on save): open on EZOFIS Agent.
      viaPicked.current = true
      setVia('ezofis')
    }
  }, [
    agentLoaded,
    agentMailboxes,
    hasDirectConnection,
    watchData,
    watches.length,
  ])

  const onError = (error: unknown) =>
    showToast({
      message:
        error instanceof Error ? error.message : t`Something went wrong.`,
      variant: 'error',
    })

  /** Opens the tab on the click itself so the browser does not block it. */
  const openSignIn = async (getLink: () => Promise<WatchFoxLink>) => {
    const tab = window.open('about:blank', '_blank')
    try {
      const link = await getLink()
      if (tab) tab.location.href = link.url
      else window.open(link.url, '_blank')
      setAwaitingSignIn(true)
    } catch (error) {
      tab?.close()
      onError(error)
    }
  }

  const connect = useMutation({
    mutationFn: () =>
      openSignIn(() =>
        connectWatchFoxMailbox({
          provider,
          types: selectedTypes,
          workflowId: String(workflowId),
        }),
      ),
  })

  // Watch for shows what the connected mailboxes really watch (read back from WatchFox when the list loads).
  const savedTypesKey = [...new Set(watches.flatMap((watch) => watch.types))]
    .sort()
    .join(',')
  useEffect(() => {
    if (savedTypesKey) setSelectedTypes(savedTypesKey.split(','))
  }, [savedTypesKey])

  const saveTypes = useMutation({
    mutationFn: (next: string[]) =>
      Promise.all(watches.map((watch) => updateWatchTypes(watch.id, next))),
    onError: (error) => {
      onError(error)
      void refresh()
    },
    onSuccess: () => void refresh(),
  })

  /** With a mailbox connected, a change is saved to WatchFox at once; otherwise it is used for the next one. */
  const toggleType = (id: string) => {
    const next = selectedTypes.includes(id)
      ? selectedTypes.filter((item) => item !== id)
      : [...selectedTypes, id]
    if (watches.length > 0 && next.length === 0) {
      onError(
        new Error(t`Keep at least one type while a mailbox is connected.`),
      )
      return
    }
    setSelectedTypes(next)
    if (watches.length > 0) saveTypes.mutate(next)
  }

  const modeOptions = [
    { icon: 'lucide:mail', id: 'mailbox', name: t`A mailbox` },
    { icon: 'lucide:webhook', id: 'webhook', name: t`Webhook only` },
  ]

  const openWatchFoxGuide = () => setWatchFoxGuideOpen(true)

  const typeCount = selectedTypes.length
  const summary =
    typeCount === 1 ? t`1 type selected` : t`${typeCount} types selected`

  return (
    <section className='@container overflow-hidden rounded-[22px] border border-gray-3 bg-surface shadow-[0_18px_40px_-24px_var(--color-gray-a6)]'>
      <button
        aria-controls={bodyId}
        aria-expanded={isOpen}
        className='flex w-full items-center gap-3 px-5 py-4 text-left transition-colors duration-200 hover:bg-gray-1'
        type='button'
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className='flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary-3 text-primary-9'>
          <Icon className='size-4.5' name='lucide:mail' />
        </span>
        <span className='min-w-0 flex-1'>
          <span className='block text-[15px] font-semibold tracking-tight text-gray-12'>
            {t`Email intake`}
          </span>
          <span className='block truncate text-12 text-gray-10'>
            {t`Turn incoming emails into tickets.`}
          </span>
        </span>
        <Icon
          name='lucide:chevron-down'
          className={cn(
            'size-4 shrink-0 text-gray-9 transition-transform duration-300',
            isOpen && 'rotate-180',
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {isOpen && (
          <motion.div
            animate={{ height: 'auto', opacity: 1 }}
            className='overflow-hidden'
            exit={{ height: 0, opacity: 0 }}
            id={bodyId}
            initial={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
          >
            <div className='border-t border-gray-3/60'>
              {!workflowId ? (
                <p className='px-5 py-6 text-12 text-gray-10'>
                  {t`Save the workflow first. Each workflow gets its own email intake.`}
                </p>
              ) : (
                <>
                  <div className='space-y-2 px-5 pt-5'>
                    <Caption>{t`Get emails from`}</Caption>
                    <InputSegmentedControl
                      options={modeOptions}
                      value={
                        modeOptions.find((option) => option.id === mode) ??
                        modeOptions[0]
                      }
                      onChange={(option) => setMode(option.id as Mode)}
                    />
                  </div>

                  {mode === 'webhook' ? (
                    <>
                      <EmailTicketSettings
                        workflowId={workflowId}
                        onError={onError}
                      />
                      <WebhookOnlyPanel
                        workflowId={workflowId}
                        onError={onError}
                      />
                    </>
                  ) : (
                    <>
                      {watches.length > 0 ? (
                        <div className='divide-y divide-gray-3/60'>
                          <SettingRow
                            hint={t`Pick how we read the mailbox.`}
                            label={t`Connect using`}
                          >
                            <div className='grid grid-cols-2 gap-2'>
                              <ChoicePill
                                active={via === 'watchfox'}
                                description={t`External service reads the mailbox.`}
                                icon='lucide:radar'
                                label={t`WatchFox`}
                                onClick={() => pickVia('watchfox')}
                              />
                              <ChoicePill
                                active={via === 'ezofis'}
                                badge={t`Built-in`}
                                description={t`Reads the mailbox directly. No outside access.`}
                                icon='lucide:sparkles'
                                label={t`EZOFIS Agent`}
                                onClick={() => pickVia('ezofis')}
                              />
                            </div>
                          </SettingRow>
                        </div>
                      ) : null}

                      {via === 'watchfox' && (
                        <div className='divide-y divide-gray-3/60 border-t border-gray-3/60'>
                          <SettingRow
                            label={t`Watch for`}
                            hint={
                              watches.length > 0
                                ? t`Emails WatchFox catches for this workflow.`
                                : t`Emails WatchFox should catch for this workflow.`
                            }
                          >
                            <TypeChips
                              selected={selectedTypes}
                              types={types}
                              onToggle={toggleType}
                            />
                          </SettingRow>
                        </div>
                      )}

                      <EmailTicketSettings
                        showAttachmentTypes={via !== 'watchfox'}
                        workflowId={workflowId}
                        onError={onError}
                      />

                      {via === 'ezofis' ? (
                        <DirectMailboxPanel
                          defaultProvider={provider}
                          workflowId={workflowId}
                          onDisconnected={onMailboxDisconnected}
                          onError={onError}
                        />
                      ) : (
                        <>
                          <div className='space-y-3 border-t border-gray-3/60 px-5 py-4'>
                            <div className='flex items-center justify-between'>
                              <span className='flex items-center gap-2 text-13 font-medium text-gray-12'>
                                {t`Connected mailboxes`}
                                {watches.length > 0 ? (
                                  <span className='rounded-full bg-primary-3 px-2 py-0.5 text-11 font-semibold text-primary-10'>
                                    {watches.length}
                                  </span>
                                ) : null}
                              </span>
                              <button
                                aria-label={t`Refresh`}
                                className='rounded-md p-1 text-gray-9 hover:bg-gray-2 hover:text-gray-12'
                                title={t`Refresh`}
                                type='button'
                                onClick={() => {
                                  setAwaitingSignIn(false)
                                  void refresh()
                                }}
                              >
                                <Icon
                                  name='lucide:refresh-cw'
                                  className={cn(
                                    'size-3.5',
                                    isFetching && 'animate-spin',
                                  )}
                                />
                              </button>
                            </div>

                            {isLoading ? (
                              <div className='h-16 animate-pulse rounded-xl bg-gray-2' />
                            ) : watches.length === 0 ? (
                              <div className='flex flex-col items-center gap-3 rounded-xl border border-dashed border-gray-4 bg-gray-1 px-4 py-6 text-center'>
                                <span className='flex items-center gap-1.5'>
                                  <span className='flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm'>
                                    <Icon
                                      className='size-5'
                                      name='logos:google-gmail'
                                    />
                                  </span>
                                  <span className='flex size-10 items-center justify-center rounded-xl bg-surface shadow-sm'>
                                    <Icon
                                      className='size-5'
                                      name='vscode-icons:file-type-outlook'
                                    />
                                  </span>
                                </span>
                                <span className='space-y-0.5'>
                                  <span className='block text-13 font-medium text-gray-12'>
                                    {t`No mailbox connected yet`}
                                  </span>
                                  <span className='block text-12 text-gray-10'>
                                    {typeCount === 0
                                      ? t`Choose at least one type under Watch for, then add a mailbox.`
                                      : t`Connect Gmail or Outlook through WatchFox. ${summary}.`}
                                  </span>
                                </span>
                                <Button
                                  icon='lucide:plus'
                                  label={t`Add mailbox`}
                                  size='sm'
                                  onClick={openWatchFoxGuide}
                                />
                              </div>
                            ) : (
                              <>
                                <div className='space-y-2'>
                                  {watches.map((watch) => (
                                    <WatchRow
                                      key={watch.id}
                                      openSignIn={openSignIn}
                                      types={types}
                                      watch={watch}
                                      onChanged={refresh}
                                      onError={onError}
                                    />
                                  ))}
                                </div>
                                <button
                                  className='flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-gray-4 px-3 py-2.5 text-13 font-medium text-primary-9 transition-colors hover:border-primary-7 hover:bg-primary-1 disabled:cursor-not-allowed disabled:opacity-50'
                                  type='button'
                                  onClick={openWatchFoxGuide}
                                >
                                  <Icon className='size-4' name='lucide:plus' />
                                  {t`Add mailbox`}
                                </button>
                              </>
                            )}
                          </div>

                          <MailboxConnectGuide
                            opened={watchFoxGuideOpen}
                            provider={provider}
                            service='watchfox'
                            connectStep={
                              <div className='space-y-3'>
                                <p className='text-13 text-gray-11'>
                                  {t`WatchFox opens in a new tab. Sign in there, then come back: the mailbox shows up here by itself.`}
                                </p>
                                <div className='flex items-center justify-end gap-3 pt-1'>
                                  {typeCount === 0 ? (
                                    <span className='mr-auto text-12 text-red-11'>
                                      {t`Choose at least one type under Watch for first.`}
                                    </span>
                                  ) : (
                                    <span className='mr-auto text-12 text-gray-10'>
                                      {summary}
                                    </span>
                                  )}
                                  <Button
                                    disabled={typeCount === 0}
                                    icon='lucide:plug'
                                    loading={connect.isPending}
                                    size='sm'
                                    suffixIcon='lucide:arrow-up-right'
                                    label={
                                      provider === 'gmail'
                                        ? t`Connect Gmail`
                                        : t`Connect Outlook`
                                    }
                                    onClick={() => {
                                      connect.mutate()
                                      setWatchFoxGuideOpen(false)
                                    }}
                                  />
                                </div>
                              </div>
                            }
                            onClose={() => setWatchFoxGuideOpen(false)}
                          />
                        </>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  )
}

export function TypeChips({
  selected,
  types,
  onToggle,
}: {
  selected: string[]
  types: WatchFoxType[]
  onToggle: (id: string) => void
}) {
  return (
    <div className='flex flex-wrap gap-2'>
      {types.map((type) => {
        const active = selected.includes(type.id)
        return (
          <button
            aria-pressed={active}
            key={type.id}
            type='button'
            className={cn(
              'flex items-center gap-1 rounded-full border px-3 py-1 text-[12.5px] transition-colors duration-200 active:scale-[0.98]',
              active
                ? 'border-primary-9/45 bg-primary-3 text-primary-10'
                : 'border-gray-3 bg-surface text-gray-10 hover:border-gray-4 hover:text-gray-12',
            )}
            onClick={() => onToggle(type.id)}
          >
            {active && <Icon className='size-3' name='lucide:check' />}
            {type.label}
            {type.custom && (
              <Icon className='size-3 text-gray-8' name='lucide:sparkles' />
            )}
          </button>
        )
      })}
    </div>
  )
}

/**
 * One WatchFox mailbox, in the same card design as MailOwl's: logo tile with a status dot, the address, then
 * "Live · Invoices" and the actions (pause or resume, reconnect when needed, disconnect with a confirm).
 * Types are changed in Watch for above.
 */
function WatchRow({
  openSignIn,
  types,
  watch,
  onChanged,
  onError,
}: {
  types: WatchFoxType[]
  watch: WatchFoxWatch
  onChanged: () => Promise<void>
  onError: (error: unknown) => void
  openSignIn: (getLink: () => Promise<WatchFoxLink>) => Promise<void>
}) {
  const { t } = useLingui()
  const [confirming, setConfirming] = useState(false)

  const action = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onError,
    onSuccess: () => onChanged(),
  })

  const outlook = isWatchFoxOutlook(watch.provider)
  const label =
    watch.mailboxEmail || (outlook ? t`Outlook mailbox` : t`Gmail mailbox`)
  const tone =
    watch.status === 'active'
      ? 'live'
      : watch.status === 'paused'
        ? 'off'
        : watch.status === 'pending'
          ? 'pending'
          : 'error'
  const statusText =
    tone === 'live'
      ? t`Live`
      : tone === 'off'
        ? t`Paused`
        : tone === 'pending'
          ? t`Connecting`
          : t`Needs attention`
  const typeText = watch.types
    .map((id) => types.find((type) => type.id === id)?.label ?? id)
    .join(', ')

  return (
    <div
      className={cn(
        'rounded-xl border bg-surface p-3 transition-colors',
        tone === 'error'
          ? 'border-orange-6 bg-orange-1'
          : 'border-gray-3 hover:border-gray-4',
      )}
    >
      <div className='flex items-center gap-3'>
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
              tone === 'live'
                ? 'bg-green-9'
                : tone === 'error'
                  ? 'bg-orange-9'
                  : tone === 'pending'
                    ? 'bg-primary-9'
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
                tone === 'live'
                  ? 'text-green-11'
                  : tone === 'error'
                    ? 'text-orange-11'
                    : tone === 'pending'
                      ? 'text-primary-11'
                      : 'text-gray-10',
              )}
            >
              {statusText}
            </span>
            {typeText ? (
              <>
                <span className='text-gray-7' aria-hidden>
                  ·
                </span>
                <span className='truncate'>{typeText}</span>
              </>
            ) : null}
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
              loading={action.isPending}
              size='xs'
              onClick={() => action.mutate(() => deleteWatch(watch.id))}
            />
          </span>
        ) : (
          <span className='flex shrink-0 items-center gap-0.5'>
            {watch.status === 'paused' ? (
              <IconButton
                ariaLabel={t`Resume`}
                icon='lucide:play'
                loading={action.isPending}
                size='sm'
                title={t`Resume and check missed mail`}
                variant='ghost'
                onClick={() => action.mutate(() => resumeWatch(watch.id))}
              />
            ) : watch.status === 'active' ? (
              <IconButton
                ariaLabel={t`Pause`}
                icon='lucide:pause'
                loading={action.isPending}
                size='sm'
                title={t`Pause`}
                variant='ghost'
                onClick={() => action.mutate(() => pauseWatch(watch.id))}
              />
            ) : null}
            <button
              aria-label={t`Disconnect ${label}`}
              className='rounded-lg p-1.5 text-gray-9 transition-colors hover:bg-red-2 hover:text-red-11'
              title={t`Disconnect`}
              type='button'
              onClick={() => setConfirming(true)}
            >
              <Icon className='size-4' name='lucide:unplug' />
            </button>
          </span>
        )}
      </div>

      {watch.status === 'needs_attention' ||
      (watch.lastError && watch.status !== 'active') ? (
        <div className='mt-2 flex items-center gap-2'>
          {watch.lastError ? (
            <p className='min-w-0 flex-1 text-12 text-orange-11'>
              {watch.lastError}
            </p>
          ) : (
            <span className='flex-1' />
          )}
          {watch.status === 'needs_attention' ? (
            <button
              className='shrink-0 text-12 font-medium text-primary-9 hover:underline'
              type='button'
              onClick={() => void openSignIn(() => reconnectWatch(watch.id))}
            >
              {t`Connect again`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

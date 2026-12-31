import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import connectorApi from '@/api/connector'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import emailIngestApi from '@/api/emailIngest'
import { getWorkflowQueryOptions } from '@/api/workflow/queries'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Input from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'
import { clearNodeMailbox } from '@/pages/workflows/utils/clearNodeMailbox'
import { forgetSavedMailbox } from '@/pages/workflows/utils/forgetSavedMailbox'
import { isDisconnectedConnection } from '@/pages/workflows/utils/isDisconnectedConnection'
import { linkWorkflowMailbox } from '@/pages/workflows/utils/linkWorkflowMailbox'
import {
  getNodeToolType,
  NODE_TOOL_TYPE,
} from '@/pages/workflows/utils/nodeToolTypes'
import {
  openWorkflowOAuthAuthorize,
  parseOAuthConnectionSuccess,
} from '@/pages/workflows/utils/oauthAuthorize'
import useDefaultSectionOpen from '@/pages/workflows/utils/useDefaultSectionOpen'
import cn from '@/utils/cn'
import type { PanelChrome } from '../panel-shell/types'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'
import EmailPanelShell from './EmailPanelShell'
import EmailWatchSection from './EmailWatchSection'

/** Hides the "Trigger Conditions" section on the Gmail/Outlook trigger node. */
const SHOW_TRIGGER_CONDITIONS = false

const domainNameOptions: Option[] = [
  { id: 1, name: 'example.com' },
  { id: 2, name: 'gmail.com' },
  { id: 3, name: 'outlook.com' },
]

export default function EmailSettingsPanel({
  chrome,
  node: initialNode,
}: {
  /** Draw the step in the tabbed panel shell. */
  chrome?: PanelChrome
  node: Node
}) {
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const queryClient = useQueryClient()
  const { t } = useLingui()

  // Find matching node in the live nodes array to ensure reactivity
  const currentNode =
    liveNodes.find((n) => n.id === initialNode?.id) || initialNode
  const nodeData = (currentNode?.data || {}) as any

  const defaultOpen = useDefaultSectionOpen()
  const [openBasic, setOpenBasic] = useState(defaultOpen)
  const [openTrigger, setOpenTrigger] = useState(defaultOpen)

  // Connection States
  const [isConnectionOpen, setIsConnectionOpen] = useState(false)
  const [isCreatingConnection, setIsCreatingConnection] = useState(false)
  const [newConnectionName, setNewConnectionName] = useState('')
  const [isConnecting, setIsConnecting] = useState(false)
  const [isPolling, setIsPolling] = useState(false)
  const [connectionOptions] = useState<{ label: string; value: string }[]>([])
  const [pendingConnectionName, setPendingConnectionName] = useState<
    string | null
  >(null)

  const toolType = getNodeToolType(currentNode.data)
  const provider = toolType === NODE_TOOL_TYPE.OUTLOOK ? 'outlook' : 'gmail'
  const workflowId = useWorkflowStore((state) => state.workflowId)

  // Fetch connections from API
  const { data: apiConnections } = useQuery(getConnectionQueryOptions(provider))

  const allConnectionOptions = useMemo(() => {
    const options: { label: string; value: string }[] = []
    const seenValues = new Set<string>()

    // 1. Add current connection first if it exists
    if (nodeData.connection && nodeData.connectionLabel) {
      const val = String(nodeData.connection)
      options.push({
        label: nodeData.connectionLabel,
        value: val,
      })
      seenValues.add(val)
    }

    // 2. Add local/manual connections (from success events)
    connectionOptions.forEach((opt) => {
      const val = String(opt.value)
      if (!seenValues.has(val)) {
        options.push(opt)
        seenValues.add(val)
      }
    })

    // 3. Add API connections. Every sign-in makes a connection named "Email Intake Gmail", so list them by
    // address, once per address.
    const seenLabels = new Set(options.map((o) => o.label.trim().toLowerCase()))
    if (apiConnections && Array.isArray(apiConnections)) {
      apiConnections.forEach((item: any) => {
        const val = String(item.id ?? '')
        if (!val || seenValues.has(val) || isDisconnectedConnection(item))
          return
        const label =
          item.externalAccountEmail || item.email || item.name || val
        const key = String(label).trim().toLowerCase()
        if (seenLabels.has(key)) return
        options.push({ label, value: val })
        seenValues.add(val)
        seenLabels.add(key)
      })
    }

    return options
  }, [
    nodeData.connection,
    nodeData.connectionLabel,
    connectionOptions,
    apiConnections,
  ])

  // Handle selecting a newly created connection once it appears in apiConnections
  useEffect(() => {
    if (
      pendingConnectionName &&
      apiConnections &&
      Array.isArray(apiConnections)
    ) {
      const found = apiConnections.find(
        (c: any) => c.name === pendingConnectionName,
      )
      if (found) {
        const label =
          found.externalAccountEmail || found.name || pendingConnectionName
        updateNodeData('connection', String(found.id))
        updateNodeData('connectorId', String(found.id))
        updateNodeData('connectionLabel', label)
        updateNodeData('externalAccountEmail', found.externalAccountEmail || '')
        updateNodeData('account', found.externalAccountEmail || found.name)
        setPendingConnectionName(null)
        setIsConnecting(false)
        setIsCreatingConnection(false)
        setIsConnectionOpen(false)
        setNewConnectionName('')
      }
    }
  }, [apiConnections, pendingConnectionName])

  // Trigger States
  const [mailSubjectEnabled, setMailSubjectEnabled] = useState(
    nodeData.mailSubjectEnabled ?? false,
  )
  const [mailSubjectToMonitor, setMailSubjectToMonitor] = useState(
    nodeData.mailSubjectToMonitor || '',
  )
  const [hasAttachmentEnabled, setHasAttachmentEnabled] = useState(
    nodeData.hasAttachmentEnabled ?? false,
  )
  const [mailContentEnabled, setMailContentEnabled] = useState(
    nodeData.mailContentEnabled ?? false,
  )
  const [mailContentToMonitor, setMailContentToMonitor] = useState(
    nodeData.mailContentToMonitor || '',
  )
  const [fromMailAddressEnabled, setFromMailAddressEnabled] = useState(
    nodeData.fromMailAddressEnabled ?? false,
  )
  const [fromMailAddresses, setFromMailAddresses] = useState<Option[]>(
    nodeData.fromMailAddresses || [],
  )
  const [fromDomainNameEnabled, setFromDomainNameEnabled] = useState(
    nodeData.fromDomainNameEnabled ?? false,
  )
  const [fromDomainName, setFromDomainName] = useState<Option | null>(
    nodeData.fromDomainName || null,
  )

  const updateNodeData = (key: string, value: any) => {
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === currentNode?.id
          ? { ...n, data: { ...n.data, [key]: value } }
          : n,
      ),
    )
  }

  // A Gmail / Outlook node with no mailbox yet starts on the mailbox already connected in this account (for example the
  // one picked in the AP setup). It happens once per node (connectionDefaulted), so a mailbox the user clears stays clear.
  useEffect(() => {
    if (nodeData.connection || nodeData.connectorId) return
    if (nodeData.connectionDefaulted) return
    if (!Array.isArray(apiConnections) || apiConnections.length === 0) return
    type Conn = {
      email?: string
      externalAccountEmail?: string
      id?: number | string | null
      name?: string
    }
    const first = (apiConnections as Conn[]).find(
      (item) => item?.id != null && !isDisconnectedConnection(item),
    )
    if (!first) return
    const id = String(first.id)
    const email = first.externalAccountEmail || first.email || ''
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === currentNode?.id
          ? {
              ...n,
              data: {
                ...n.data,
                account: email || first.name || '',
                connection: id,
                connectionDefaulted: true,
                connectionLabel: email || first.name || id,
                connectorId: id,
                externalAccountEmail: email,
                // No connector in mailInitiate: the mailbox is linked below as an Email intake mailbox (as "Add
                // mailbox" does), and the older "start by email" link would block that.
                mailInitiate: {
                  ...(n.data?.mailInitiate as
                    Record<string, unknown> | undefined),
                  connectorType: provider.toUpperCase(),
                },
              },
            }
          : n,
      ),
    )
  }, [
    apiConnections,
    currentNode?.id,
    nodeData.connection,
    nodeData.connectionDefaulted,
    nodeData.connectorId,
    provider,
    setNodes,
  ])

  // The node's mailbox reads mail: when the saved workflow has no mailbox yet, link it as an Email intake mailbox (as
  // "Add mailbox" does), so it shows under Connected mailboxes. An AP workflow linked the older way is switched over.
  // Once per mailbox and node (intakeLinked), so a mailbox disconnected in Connected mailboxes is not linked again.
  const isApWorkflow = liveNodes.some(
    (n) => getNodeToolType(n.data) === NODE_TOOL_TYPE.AP_AGENT,
  )
  useEffect(() => {
    if (!workflowId || String(workflowId) === 'new') return
    const connectorId = String(
      nodeData.connectorId || nodeData.connection || '',
    )
    if (!connectorId || nodeData.intakeLinked === connectorId) return
    const id = String(workflowId)
    let cancelled = false
    void linkWorkflowMailbox({ connectorId, isApWorkflow, workflowId: id })
      .then((result) => {
        if (cancelled || result !== 'linked') return
        updateNodeData('intakeLinked', connectorId)
        void queryClient.invalidateQueries({
          queryKey: ['email-intake', 'mailboxes', id],
        })
      })
      .catch((err) => console.warn('Could not link the mailbox:', err))
    return () => {
      cancelled = true
    }
    // updateNodeData is recreated every render; the ids above decide when to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isApWorkflow,
    nodeData.connection,
    nodeData.connectorId,
    nodeData.intakeLinked,
    queryClient,
    workflowId,
  ])

  // Connection Success Listener — same payload as AP onboarding
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (!event.data || typeof event.data !== 'object') return
      const data = event.data
      const isOAuthSuccess =
        data.type === 'CONNECTION_SUCCESS' ||
        data.type === 'CONNECTOR_OAUTH_SUCCESS' ||
        data.connectorOAuth === 'success' ||
        Boolean(data.connectorId) ||
        Boolean(data.connector)

      if (!isOAuthSuccess) return

      const { connector, connectorId, email, label } =
        parseOAuthConnectionSuccess(data)

      if (connectorId) {
        updateNodeData('connection', connectorId)
        updateNodeData('connectorId', connectorId)
        updateNodeData('connectionLabel', label || newConnectionName)
        updateNodeData('externalAccountEmail', email)
        updateNodeData('account', email || connector)
        updateNodeData('mailInitiate', {
          ...nodeData.mailInitiate,
          connectorId: connectorId,
          connectorType: provider.toUpperCase(),
        })
        if (provider === 'gmail') {
          void connectorApi.enableGmailPush(connectorId).catch(console.error)
        }
        setIsConnecting(false)
        setIsCreatingConnection(false)
        setIsConnectionOpen(false)
        setNewConnectionName('')
        setPendingConnectionName(null)
      } else if (connector) {
        setPendingConnectionName(connector)
      }

      queryClient.invalidateQueries({ queryKey: ['connections', provider] })
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [currentNode?.id, newConnectionName, provider, queryClient])

  const handleManualPoll = async () => {
    const targetConnectorId = nodeData.connectorId || nodeData.connection
    if (!targetConnectorId || isPolling) return
    setIsPolling(true)
    try {
      const mailboxesRes = await emailIngestApi.getMailboxes()
      const matchingMailbox = mailboxesRes.payload?.find(
        (m) =>
          String(m.connectorId).toLowerCase() ===
          String(targetConnectorId).toLowerCase(),
      )

      if (!matchingMailbox) {
        showToast({
          message:
            'Mailbox is not yet registered for this workflow. Please save the workflow first.',
          variant: 'default',
        })
        return
      }

      const pollRes = await emailIngestApi.pollMailbox(matchingMailbox.id)
      if (pollRes.error) {
        showToast({
          message: `Poll failed: ${pollRes.error}`,
          variant: 'error',
        })
      } else {
        const info = pollRes.payload
        showToast({
          message: `Manual check complete: ${info?.messagesScanned ?? 0} scanned, ${info?.attachmentsStarted ?? 0} started.`,
          variant: 'success',
        })
      }
    } catch (err: any) {
      showToast({
        message: `Error checking mailbox: ${err?.message || err}`,
        variant: 'error',
      })
    } finally {
      setIsPolling(false)
    }
  }

  const handleConnect = async () => {
    if (!newConnectionName.trim() || isConnecting) return
    setIsConnecting(true)
    const { error } = await openWorkflowOAuthAuthorize(
      provider,
      newConnectionName.trim(),
    )
    if (error) {
      showToast({ message: error, variant: 'error' })
      setIsConnecting(false)
    }
  }

  const isTrigger =
    currentNode.data.type === 'trigger' ||
    toolType === NODE_TOOL_TYPE.GMAIL ||
    toolType === NODE_TOOL_TYPE.OUTLOOK

  const connectionSetup = (
    <div className='space-y-4 pt-1'>
      <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
        <div className='space-y-1.5'>
          <label className='flex items-center gap-1 text-[13px] font-medium text-gray-11'>
            Connection <span className='text-red-11'>*</span>
          </label>
          <div className='relative'>
            <button
              className={cn(
                'flex h-10 w-full items-center justify-between rounded-md border bg-surface px-3 text-sm transition-all duration-200 outline-none focus:border-primary-9 focus:ring-2 focus:ring-primary-4',
                isConnectionOpen
                  ? 'border-primary-9 ring-2 ring-primary-4'
                  : 'border-gray-3 hover:border-primary-5',
              )}
              onClick={() => setIsConnectionOpen(!isConnectionOpen)}
            >
              <span
                className={
                  !nodeData.connection
                    ? 'text-gray-9'
                    : 'font-normal text-gray-13'
                }
              >
                {allConnectionOptions.find(
                  (o) => o.value === String(nodeData.connection),
                )?.label ||
                  nodeData.connectionLabel ||
                  'Select a connection'}
              </span>
              <Icon
                className='pointer-events-none h-4 w-4 text-gray-7'
                name='lucide:chevrons-up-down'
              />
            </button>

            {isConnectionOpen && (
              <>
                <div
                  className='fixed inset-0 z-40'
                  onClick={() => {
                    setIsConnectionOpen(false)
                    setIsCreatingConnection(false)
                    setNewConnectionName('')
                  }}
                />
                <div className='animate-in fade-in zoom-in-95 absolute top-full left-0 z-50 mt-1 flex w-full flex-col overflow-hidden rounded-lg border border-gray-3 bg-surface p-1 shadow-xl duration-100'>
                  {!isCreatingConnection ? (
                    <>
                      <div className='flex max-h-64 flex-col overflow-y-auto'>
                        {allConnectionOptions.map((option) => (
                          <button
                            key={option.value}
                            type='button'
                            className={cn(
                              'flex min-h-9 w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-13 font-normal transition-colors',
                              String(nodeData.connection) === option.value
                                ? 'bg-primary-1 font-normal text-primary-9'
                                : 'text-gray-12 hover:bg-gray-2',
                            )}
                            onClick={() => {
                              updateNodeData('connection', option.value)
                              updateNodeData('connectorId', option.value)
                              updateNodeData('connectionLabel', option.label)
                              updateNodeData('mailInitiate', {
                                ...nodeData.mailInitiate,
                                connectorId: option.value,
                                connectorType: provider.toUpperCase(),
                              })
                              if (provider === 'gmail') {
                                void connectorApi
                                  .enableGmailPush(option.value)
                                  .catch(console.error)
                              }
                              setIsConnectionOpen(false)
                            }}
                          >
                            <Icon
                              className={cn(
                                'size-4 shrink-0',
                                provider === 'gmail'
                                  ? 'text-green-10'
                                  : 'text-blue-10',
                              )}
                              name={
                                provider === 'gmail'
                                  ? 'brand:gmail'
                                  : 'brand:outlook'
                              }
                            />
                            <span className='truncate text-13 font-normal'>
                              {option.label}
                            </span>
                          </button>
                        ))}
                      </div>

                      {allConnectionOptions.length > 0 && (
                        <div className='my-1 h-px bg-gray-2' />
                      )}

                      <button
                        className='flex min-h-9 w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-13 font-normal text-primary-9 transition-colors hover:bg-primary-1'
                        type='button'
                        onClick={() => setIsCreatingConnection(true)}
                      >
                        <Icon className='size-4 shrink-0' name='lucide:plus' />
                        <span>Create Connection</span>
                      </button>
                    </>
                  ) : (
                    <div className='space-y-3 p-3'>
                      <div className='flex flex-col gap-1.5'>
                        <label className='text-xs font-medium text-gray-11'>
                          Connection Name
                        </label>
                        <input
                          className='w-full rounded-md border border-gray-3 px-2 py-1.5 text-sm focus:border-primary-9 focus:ring-2 focus:ring-primary-4 focus:outline-none'
                          type='text'
                          value={newConnectionName}
                          autoFocus
                          placeholder={
                            provider === 'gmail'
                              ? 'e.g. My Gmail Connection'
                              : 'e.g. My Outlook Connection'
                          }
                          onChange={(e) => setNewConnectionName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleConnect()
                          }}
                        />
                      </div>
                      <div className='flex items-center justify-end gap-2'>
                        <Button
                          className='text-gray-10 hover:bg-gray-2 hover:text-gray-13'
                          size='md'
                          variant='ghost'
                          onClick={() => setIsCreatingConnection(false)}
                        >
                          Cancel
                        </Button>
                        <Button
                          className='flex items-center justify-center gap-2'
                          color='primary'
                          disabled={!newConnectionName.trim() || isConnecting}
                          size='md'
                          onClick={handleConnect}
                        >
                          {isConnecting && (
                            <Icon
                              className='h-3 w-3 animate-spin'
                              name='lucide:loader-2'
                            />
                          )}
                          {isConnecting ? 'Connecting...' : 'Connect'}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
          {provider === 'gmail' && nodeData.connectorId && (
            <div className='flex items-center justify-between rounded-lg border border-gray-3 bg-gray-1 p-2.5'>
              <div className='flex items-center gap-2'>
                <span className='relative flex h-2 w-2'>
                  <span className='absolute inline-flex h-full w-full animate-ping rounded-full bg-green-9 opacity-75' />
                  <span className='relative inline-flex h-2 w-2 rounded-full bg-green-10' />
                </span>
                <div className='flex flex-col'>
                  <span className='text-xs font-medium text-gray-12'>
                    Gmail Push Active
                  </span>
                  <span className='text-[11px] text-gray-9'>
                    Syncs new inbox attachments
                  </span>
                </div>
              </div>
              <Button
                className='flex items-center gap-1.5'
                color='gray'
                disabled={isPolling}
                size='sm'
                variant='outline'
                onClick={handleManualPoll}
              >
                <Icon
                  className={cn('size-3.5', isPolling && 'animate-spin')}
                  name='lucide:refresh-cw'
                />
                <span className='text-xs'>Check Now</span>
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  )

  const triggerConditions = (
    <>
      {/* Trigger Conditions is hidden for now; flip SHOW_TRIGGER_CONDITIONS to bring it back. */}
      {SHOW_TRIGGER_CONDITIONS && isTrigger && (
        <SettingsSection
          icon='lucide:filter'
          isOpen={openTrigger}
          title='Trigger Conditions'
          variant='premium'
          onToggle={() => setOpenTrigger(!openTrigger)}
        >
          <div className='flex flex-col gap-2.5 py-1'>
            <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2.5'>
                  <Icon
                    className='h-4 w-4 stroke-[2] text-purple-10'
                    name='lucide:type'
                  />
                  <div className='flex flex-col space-y-1'>
                    <span className='text-13 font-medium text-gray-12'>
                      Mail Subject
                    </span>
                    <span className='text-11 leading-tight text-gray-9'>
                      To check the mail subject
                    </span>
                  </div>
                </div>
                <InputSwitch
                  checked={mailSubjectEnabled}
                  onChange={(checked) => {
                    setMailSubjectEnabled(checked)
                    updateNodeData('mailSubjectEnabled', checked)
                  }}
                />
              </div>
              {mailSubjectEnabled && (
                <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
                  <div className='space-y-1.5 pt-1'>
                    <div className='text-12 font-medium text-gray-12'>
                      Mail Subject To Monitor
                    </div>
                    <Input
                      className='bg-surface'
                      placeholder='Enter subject to monitor...'
                      value={mailSubjectToMonitor}
                      onChange={(val) => {
                        setMailSubjectToMonitor(val)
                        updateNodeData('mailSubjectToMonitor', val)
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className='rounded-xl bg-surface p-4 shadow-sm'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2.5'>
                  <Icon
                    className='h-4 w-4 stroke-[2] text-blue-10'
                    name='lucide:paperclip'
                  />
                  <div className='flex flex-col space-y-1'>
                    <span className='text-13 font-medium text-gray-12'>
                      Has Attachment
                    </span>
                    <span className='text-11 leading-tight text-gray-9'>
                      To check the attachment included
                    </span>
                  </div>
                </div>
                <InputSwitch
                  checked={hasAttachmentEnabled}
                  onChange={(checked) => {
                    setHasAttachmentEnabled(checked)
                    updateNodeData('hasAttachmentEnabled', checked)
                  }}
                />
              </div>
            </div>

            <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2.5'>
                  <Icon
                    className='h-4 w-4 stroke-[2] text-yellow-10'
                    name='lucide:file-text'
                  />
                  <div className='flex flex-col space-y-1'>
                    <span className='text-13 font-medium text-gray-12'>
                      Mail Content
                    </span>
                    <span className='text-11 leading-tight text-gray-9'>
                      To check the mail Content
                    </span>
                  </div>
                </div>
                <InputSwitch
                  checked={mailContentEnabled}
                  onChange={(checked) => {
                    setMailContentEnabled(checked)
                    updateNodeData('mailContentEnabled', checked)
                  }}
                />
              </div>
              {mailContentEnabled && (
                <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
                  <div className='space-y-1.5 pt-1'>
                    <div className='text-12 font-medium text-gray-12'>
                      Specific Mail Content To Monitor
                    </div>
                    <Input
                      className='bg-surface'
                      placeholder='Enter content to monitor...'
                      value={mailContentToMonitor}
                      onChange={(val) => {
                        setMailContentToMonitor(val)
                        updateNodeData('mailContentToMonitor', val)
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2.5'>
                  <Icon
                    className='h-4 w-4 stroke-[2] text-red-10'
                    name='lucide:mail'
                  />
                  <div className='flex flex-col space-y-1'>
                    <span className='text-13 font-medium text-gray-12'>
                      From Mail Address
                    </span>
                    <span className='text-11 leading-tight text-gray-9'>
                      To check specify the from email address
                    </span>
                  </div>
                </div>
                <InputSwitch
                  checked={fromMailAddressEnabled}
                  onChange={(checked) => {
                    setFromMailAddressEnabled(checked)
                    updateNodeData('fromMailAddressEnabled', checked)
                  }}
                />
              </div>
              {fromMailAddressEnabled && (
                <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
                  <div className='space-y-1.5 pt-1'>
                    <div className='text-12 font-medium text-gray-12'>
                      Sender Email Addresses
                    </div>
                    <InputSelectMultiple
                      className='bg-surface'
                      options={[]}
                      placeholder='Add email address...'
                      value={fromMailAddresses}
                      creatable
                      searchable
                      onChange={(vals) => {
                        setFromMailAddresses(vals)
                        updateNodeData('fromMailAddresses', vals)
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2.5'>
                  <Icon
                    className='h-4 w-4 stroke-[2] text-green-10'
                    name='lucide:globe'
                  />
                  <div className='flex flex-col space-y-1'>
                    <span className='text-13 font-medium text-gray-12'>
                      From Domain Name
                    </span>
                    <span className='text-11 leading-tight text-gray-9'>
                      To check specify the from Domain Name
                    </span>
                  </div>
                </div>
                <InputSwitch
                  checked={fromDomainNameEnabled}
                  onChange={(checked) => {
                    setFromDomainNameEnabled(checked)
                    updateNodeData('fromDomainNameEnabled', checked)
                  }}
                />
              </div>
              {fromDomainNameEnabled && (
                <div className='animate-in fade-in slide-in-from-top-1 duration-200'>
                  <div className='space-y-1.5 pt-1'>
                    <div className='text-12 font-medium text-gray-12'>
                      Sender Domains
                    </div>
                    <InputSelect
                      className='bg-surface'
                      options={domainNameOptions}
                      placeholder='Select or add domain...'
                      value={fromDomainName}
                      creatable
                      searchable
                      onChange={(val) => {
                        setFromDomainName(val)
                        updateNodeData('fromDomainName', val)
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </SettingsSection>
      )}
    </>
  )

  // The removal is immediate, so the saved workflow drops the mailbox now, saved by the user or not.
  const forgetMailboxInSavedWorkflow = async (
    id: string,
    connectorIds: string[],
    nothingLeft: boolean,
  ) => {
    try {
      if (!(await forgetSavedMailbox(id, connectorIds, nothingLeft))) return
      // Not refetched now: that would reload the canvas over unsaved edits.
      await queryClient.invalidateQueries({
        queryKey: getWorkflowQueryOptions(id).queryKey,
        refetchType: 'none',
      })
    } catch (error) {
      console.warn('Could not save the mailbox removal:', error)
      showToast({
        message: t`The mailbox was removed. Save the workflow so it stays removed.`,
        variant: 'error',
      })
    }
  }

  /** Disconnected means disconnected: drop it from the node too, so Save and reopening don't link it again. */
  const dropMailboxFromNode = (
    connectorIds: string[],
    email: string,
    nothingLeft: boolean,
  ) => {
    const current = String(nodeData.connectorId || nodeData.connection || '')
    // The step may hold another connection (sign-in) of the same address.
    const sameAddress =
      Boolean(email) &&
      Array.isArray(apiConnections) &&
      (
        apiConnections as {
          email?: string
          externalAccountEmail?: string
          id?: number | string | null
        }[]
      ).some(
        (item) =>
          String(item.id) === current &&
          (item.externalAccountEmail || item.email || '').toLowerCase() ===
            email.toLowerCase(),
      )
    // A step on another mailbox keeps it while the workflow still watches one. With none left it is cleared too:
    // saving or reopening would start watching the step's mailbox.
    const stepKept =
      !nothingLeft && current && !connectorIds.includes(current) && !sameAddress
    if (workflowId && String(workflowId) !== 'new') {
      const removed =
        sameAddress && current ? [...connectorIds, current] : connectorIds
      void forgetMailboxInSavedWorkflow(
        String(workflowId),
        removed,
        nothingLeft,
      )
    }
    if (stepKept) return
    setNodes((nodes) =>
      nodes.map((n) =>
        n.id === currentNode?.id ? { ...n, data: clearNodeMailbox(n.data) } : n,
      ),
    )
  }

  const watchSection = (
    <>
      {isTrigger && (
        <EmailWatchSection
          defaultProvider={provider}
          workflowId={workflowId ? String(workflowId) : null}
          hasDirectConnection={Boolean(
            nodeData.connectorId || nodeData.connection,
          )}
          onMailboxDisconnected={dropMailboxFromNode}
        />
      )}
    </>
  )

  if (chrome) {
    return (
      <EmailPanelShell
        chrome={chrome}
        node={currentNode as Node}
        workflowId={workflowId ? String(workflowId) : null}
        onMailboxDisconnected={dropMailboxFromNode}
        onMailboxWatched={(mailbox) => {
          // The step keeps one mailbox of its own (sent to the API as mailInitiate): use the first one watched.
          if (nodeData.connectorId || nodeData.connection) return
          updateNodeData('connection', mailbox.connectorId)
          updateNodeData('connectorId', mailbox.connectorId)
          updateNodeData('connectionLabel', mailbox.email)
          updateNodeData('externalAccountEmail', mailbox.email)
          updateNodeData('account', mailbox.email)
          updateNodeData('intakeLinked', mailbox.connectorId)
        }}
      />
    )
  }

  return (
    <div className='flex h-full flex-col overflow-hidden bg-surface font-inter text-gray-12'>
      <div className='flex-1 space-y-1 overflow-y-auto px-4 pt-2 pb-4'>
        <SettingsSection
          icon='lucide:settings-2'
          isOpen={openBasic}
          title='Basic Setup'
          variant='premium'
          onToggle={() => setOpenBasic(!openBasic)}
        >
          {connectionSetup}
        </SettingsSection>

        {triggerConditions}

        {watchSection}

        <ConnectionsRouting node={currentNode as any} />
      </div>
    </div>
  )
}

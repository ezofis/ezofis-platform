import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  cancelSignInTab,
  type ConnectorOAuthResult,
  openSignInTab,
  prepareSignInTab,
  rememberConnectorOAuthReturn,
  sendSignInTab,
  takeConnectorOAuthResult,
  watchSignInTabResults,
} from '@/lib/connectorOAuthReturn'
import {
  describeStorageCheckError,
  type StorageCheckIssue,
} from '@/lib/storageCheckReason'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import StorageConnectGuide, {
  type StorageGuideProvider,
} from './StorageConnectGuide'

export type CloudStorageOption = {
  connectorType: string
  description: string
  /** Brand icon name (Iconify) when there is no logo image, e.g. GCP. */
  icon?: string
  id: string
  logo?: string
  oauthProvider: string
  storageProviderCode: string
  subtitle: string
  title: string
}

type ConnectionItem = {
  label: string
  needsReconnect: boolean
  value: string
}

type Props = {
  connectorId: string | null
  connectorLabel: string | null
  error?: string
  option: CloudStorageOption
  required?: boolean
  /** Runs right before this tab leaves for the provider's sign-in, e.g. to save a wizard's in-memory state. */
  onBeforeSignIn?: () => void
  onConnectorChange: (
    connectorId: string | null,
    connectorLabel: string | null,
  ) => void
}

/** Connector statuses that need a new sign-in before the folder can read or write files. */
const RECONNECT_STATUSES = new Set(['NEEDSREAUTH', 'REVOKED', 'ERROR'])

const buildConnectionName = (provider: string) => {
  const now = new Date()
  const day = now.getDate().toString().padStart(2, '0')
  const month = now.toLocaleString('default', { month: 'short' })
  const year = now.getFullYear()
  const hours = now.getHours().toString().padStart(2, '0')
  const minutes = now.getMinutes().toString().padStart(2, '0')

  return `${provider}-${day}${month}${year}-${hours}${minutes}`
}

/** OAuth provider code the API knows for a storage option (ONE_DRIVE in the UI is ONEDRIVE in the API). */
const toOAuthProviderCode = (
  option: CloudStorageOption,
): Extract<OAuthProviderCode, StorageGuideProvider> => {
  const code = option.storageProviderCode.toUpperCase().replace(/[\s-]+/g, '_')
  if (code === 'ONE_DRIVE' || code === 'ONEDRIVE') return 'ONEDRIVE'
  if (code === 'GOOGLE_DRIVE' || code === 'GOOGLEDRIVE') return 'GOOGLE_DRIVE'
  return 'GCP'
}

const isGcpOption = (option: CloudStorageOption) =>
  toOAuthProviderCode(option) === 'GCP'

/** Checks the pasted / uploaded file is a Google service-account key; returns an error or null. */
const validateServiceAccountKey = (text: string): string | null => {
  try {
    const key = JSON.parse(text)
    if (
      !key ||
      typeof key !== 'object' ||
      typeof key.client_email !== 'string' ||
      typeof key.private_key !== 'string'
    ) {
      return 'missing'
    }
    return null
  } catch {
    return 'invalid'
  }
}

export default function FolderStorageConnectorPanel({
  connectorId,
  connectorLabel,
  error,
  option,
  required,
  onBeforeSignIn,
  onConnectorChange,
}: Props) {
  const { t } = useLingui()
  const session = authUserStore((state) => state.session)
  const queryClient = useQueryClient()
  const [isOpen, setIsOpen] = useState(false)
  const [openUpward, setOpenUpward] = useState(false)
  const [isCreatingConnection, setIsCreatingConnection] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const [newConnectionName, setNewConnectionName] = useState('')
  const [pendingConnectionName, setPendingConnectionName] = useState<
    string | null
  >(null)
  const [pendingConnectorId, setPendingConnectorId] = useState<string | null>(
    null,
  )
  // GCP Storage: a bucket, reached by default through the user's own Google sign-in (EZOFIS acts as them, so only
  // buckets their account can open). Advanced: EZOFIS's service account, or the customer's own key file.
  const [gcpBucket, setGcpBucket] = useState('')
  const [gcpKeyText, setGcpKeyText] = useState('')
  const [gcpKeyFileName, setGcpKeyFileName] = useState('')
  const [gcpError, setGcpError] = useState('')
  // Back from Google sign-in for GCP: signed in, but the bucket can't be used. Shown under the field (one message)
  // instead of a "connected" toast followed by an error.
  const [gcpSignInIssue, setGcpSignInIssue] = useState<{
    bucket?: string
    email?: string
    issue: StorageCheckIssue
    raw: string
  } | null>(null)
  const [gcpMode, setGcpMode] = useState<'ezofis' | 'key' | 'signin'>('signin')
  const [gcpShowAdvanced, setGcpShowAdvanced] = useState(false)

  const isGcp = isGcpOption(option)
  const optionTitle = option.title

  const { data: gcpAccount } = useQuery({
    enabled: isGcp,
    queryKey: ['storage', 'gcp-ezofis-account'],
    staleTime: 10 * 60 * 1000,
    queryFn: () => connectorApi.getGcpEzofisAccount(),
  })
  const gcpEzofisEmail = gcpAccount?.available ? gcpAccount.email || null : null
  const gcpOwnKey = gcpMode === 'key'
  const gcpUsesEzofis = gcpMode === 'ezofis' && Boolean(gcpEzofisEmail)

  const { data: apiConnections, isLoading } = useQuery(
    getConnectionQueryOptions(option.connectorType),
  )

  const connectionOptions = useMemo(() => {
    const options: ConnectionItem[] = []
    const seen = new Set<string>()

    if (Array.isArray(apiConnections)) {
      apiConnections.forEach(
        (item: {
          id: string | number
          name: string
          oAuthStatus?: string
          OAuthStatus?: string
        }) => {
          const value = String(item.id || '').trim()
          const label = String(item.name || '').trim()
          if (!value || !label || seen.has(value)) return
          const status = String(
            item.oAuthStatus ?? item.OAuthStatus ?? '',
          ).toUpperCase()
          options.push({
            label,
            needsReconnect: RECONNECT_STATUSES.has(status),
            value,
          })
          seen.add(value)
        },
      )
    }

    if (connectorId && connectorLabel && !seen.has(connectorId)) {
      options.unshift({
        label: connectorLabel,
        needsReconnect: false,
        value: connectorId,
      })
    }

    return options
  }, [apiConnections, connectorId, connectorLabel])

  const selected = connectionOptions.find((item) => item.value === connectorId)
  const selectedLabel = selected?.label || connectorLabel || ''

  const resetForm = () => {
    setIsCreatingConnection(false)
    setIsConnecting(false)
    setNewConnectionName('')
    setPendingConnectionName(null)
    setPendingConnectorId(null)
    setGcpBucket('')
    setGcpKeyText('')
    setGcpKeyFileName('')
    setGcpError('')
    setGcpMode('signin')
    setGcpShowAdvanced(false)
  }

  useEffect(() => {
    setIsOpen(false)
    resetForm()
  }, [option.connectorType])

  // Outcome of a sign-in (new tab, or this tab when the browser blocked the new one): select the new
  // connection, or say why not.
  const handleSignInResult = (result: ConnectorOAuthResult) => {
    setIsConnecting(false)
    if (result.succeeded && result.connectorId) {
      const connectorIdBack = result.connectorId
      const nameBack = result.connectorName || optionTitle
      void queryClient.invalidateQueries({
        queryKey: ['connections', option.connectorType],
      })
      if (!isGcp) {
        onConnectorChange(connectorIdBack, nameBack)
        showToast({
          message: t`${optionTitle} connected successfully.`,
          variant: 'success',
        })
        return
      }
      // GCP via Google sign-in: the account is connected; prove it can write to the bucket before using it.
      // /auth normally ran that check already (storageCheckError set when it failed); test here only if it didn't.
      void (async () => {
        let why = result.storageCheckError
        if (why === undefined) {
          const check = await connectorApi.testStorageConnection(
            'GCP',
            connectorIdBack,
          )
          if (check.error || !check.payload?.succeeded)
            why = check.payload?.error || check.error || 'Unknown error'
        }
        if (why !== undefined) {
          setGcpSignInIssue({
            bucket: result.bucket,
            email: result.externalAccountEmail,
            ...describeStorageCheckError(why),
          })
          return
        }
        setGcpSignInIssue(null)
        onConnectorChange(connectorIdBack, nameBack)
        showToast({
          message: t`${optionTitle} connected successfully.`,
          variant: 'success',
        })
      })()
      return
    }

    const reason = result.error || ''
    showToast({
      message: reason
        ? t`${optionTitle} connection failed: ${reason}`
        : t`${optionTitle} connection failed. Please try again.`,
      variant: 'error',
    })
  }
  // Latest handler for the listeners below, which are set up once per storage option.
  const handleSignInResultRef = useRef(handleSignInResult)
  useEffect(() => {
    handleSignInResultRef.current = handleSignInResult
  })

  // Back from a same-tab sign-in (the browser blocked the new tab): read the result once on mount.
  // A new-tab sign-in reports back while this page stays open.
  useEffect(() => {
    const result = takeConnectorOAuthResult(option.connectorType)
    if (result) handleSignInResultRef.current(result)
    return watchSignInTabResults(option.connectorType, (tabResult) =>
      handleSignInResultRef.current(tabResult),
    )
  }, [option.connectorType])

  // After a popup sign-in (older flow) reports success, select the new (or reconnected) connector once listed.
  useEffect(() => {
    if (
      (!pendingConnectorId && !pendingConnectionName) ||
      !Array.isArray(apiConnections)
    )
      return

    const found = apiConnections.find(
      (item: { id: string | number; name: string }) =>
        (pendingConnectorId && String(item.id) === pendingConnectorId) ||
        (!pendingConnectorId && item.name === pendingConnectionName),
    )
    if (!found) return

    onConnectorChange(String(found.id), found.name)
    setIsOpen(false)
    resetForm()
    showToast({
      message: t`${optionTitle} connected successfully.`,
      variant: 'success',
    })
  }, [
    apiConnections,
    onConnectorChange,
    option.title,
    pendingConnectionName,
    pendingConnectorId,
    t,
  ])

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return
      if (event.data?.type !== 'CONNECTION_SUCCESS') return

      if (event.data.connectorId) {
        setPendingConnectorId(String(event.data.connectorId))
      } else {
        const connectorName =
          event.data.connector ||
          event.data.connectorName ||
          pendingConnectionName
        if (connectorName) setPendingConnectionName(String(connectorName))
      }

      void queryClient.invalidateQueries({
        queryKey: ['connections', option.connectorType],
      })
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [option.connectorType, pendingConnectionName, queryClient])

  /** OneDrive / Google Drive: sign in through the EZOFIS API (new connector, or reconnect an existing one). */
  const startSignIn = async (
    connectionName: string,
    existingConnectorId?: string,
    configJson?: string,
  ) => {
    if (!session?.tenantId) {
      showToast({
        message: t`We couldn't connect to the service. Please try again or contact your administrator.`,
        variant: 'error',
      })
      return
    }

    let bucket: string | undefined
    try {
      bucket = configJson
        ? (JSON.parse(configJson) as { bucket?: string }).bucket
        : undefined
    } catch {
      bucket = undefined
    }

    // Sign in in a new tab (opened now, while the click still counts, or the browser blocks it). This page
    // stays as it is; /auth in that tab hands the result back (see watchSignInTabResults above).
    const tab = openSignInTab()
    const signIn = tab ? prepareSignInTab(option.connectorType, bucket) : null

    setIsConnecting(true)
    const resp = await connectorApi.authorizeOAuth({
      configJson,
      connectorId: existingConnectorId,
      name: connectionName,
      providerCode: toOAuthProviderCode(option),
      successRedirectUrl:
        signIn?.successRedirectUrl ?? `${window.location.origin}/auth`,
    })

    if (resp.error || !resp.payload) {
      if (signIn) cancelSignInTab(tab, signIn.id)
      setIsConnecting(false)
      showToast({
        message: t`We couldn't start the ${optionTitle} sign-in. Please try again or contact your administrator.`,
        variant: 'error',
      })
      return
    }

    if (signIn && sendSignInTab(tab, resp.payload)) {
      // Close the connect guide; the connection is selected here when the new tab reports back.
      setIsOpen(false)
      resetForm()
      showToast({
        message: t`Finish the ${optionTitle} sign-in in the new tab. This page updates when you're done.`,
        variant: 'info',
      })
      return
    }

    // The browser blocked the new tab: sign in in this tab. /auth comes back here; the effect above
    // selects the new connection.
    if (signIn) cancelSignInTab(tab, signIn.id)
    onBeforeSignIn?.()
    rememberConnectorOAuthReturn(option.connectorType, bucket)
    window.location.assign(resp.payload)
  }

  const handleAuthorize = async () => {
    const connectionName =
      newConnectionName.trim() || buildConnectionName(option.oauthProvider)
    setNewConnectionName(connectionName)
    await startSignIn(connectionName)
  }

  const handleReconnect = async (item: ConnectionItem) => {
    if (isGcp) {
      showToast({
        message: t`Add a new GCP connection with a valid service-account key.`,
        variant: 'error',
      })
      return
    }
    await startSignIn(item.label, item.value)
  }

  const handleGcpKeyFile = async (file: File | undefined) => {
    setGcpError('')
    if (!file) return
    const text = await file.text()
    setGcpKeyText(text)
    setGcpKeyFileName(file.name)
  }

  /** GCP Storage: save the connector (the key is encrypted by the API), then prove it can write to the bucket. */
  const handleGcpConnect = async () => {
    const name =
      newConnectionName.trim() || buildConnectionName(option.oauthProvider)
    const bucket = gcpBucket.trim()
    if (!bucket) {
      setGcpError(t`Enter the bucket name.`)
      return
    }
    const keyError = gcpOwnKey ? validateServiceAccountKey(gcpKeyText) : null
    if (keyError) {
      setGcpError(
        keyError === 'missing'
          ? t`The key file needs client_email and private_key. Download a JSON key for the service account.`
          : t`The key file is not valid JSON.`,
      )
      return
    }

    setGcpError('')

    // Default: sign in with Google; the bucket is saved on the connection with the sign-in, and the bucket test
    // runs when the browser comes back (see the effect above).
    if (!gcpOwnKey && !gcpUsesEzofis) {
      await startSignIn(name, undefined, JSON.stringify({ bucket }))
      return
    }

    setIsConnecting(true)
    const created = await connectorApi.addConnector({
      configJson: JSON.stringify(
        gcpOwnKey
          ? { bucket, serviceAccountKey: gcpKeyText }
          : { auth: 'ezofis', bucket },
      ),
      name,
      providerCode: 'GCP',
    })
    const newId = String(
      created.payload?.id ?? created.payload?.data?.id ?? '',
    ).trim()

    if (created.error || !newId) {
      setIsConnecting(false)
      setGcpError(t`We couldn't save the GCP connection. Please try again.`)
      return
    }

    const check = await connectorApi.testStorageConnection('GCP', newId)
    setIsConnecting(false)
    void queryClient.invalidateQueries({
      queryKey: ['connections', option.connectorType],
    })

    if (check.error || !check.payload?.succeeded) {
      const reason = check.payload?.error || check.error
      setGcpError(
        gcpOwnKey
          ? t`EZOFIS could not write to this bucket: ${reason}`
          : t`EZOFIS could not write to this bucket. Check that ${gcpEzofisEmail} has the Storage Object Admin role on it. (${reason})`,
      )
      return
    }

    onConnectorChange(newId, name)
    setIsOpen(false)
    resetForm()
    showToast({
      message: t`${optionTitle} connected successfully.`,
      variant: 'success',
    })
  }

  const closeDropdown = () => {
    setIsOpen(false)
  }

  // Last step of the setup guide: name the connection (and, for GCP, the bucket and key), then connect.
  const connectForm = (
    <div className='space-y-3'>
      <InputText
        label={t`Connection name`}
        placeholder={option.title}
        value={newConnectionName}
        onChange={setNewConnectionName}
      />
      {isGcp ? (
        <>
          <InputText
            label={t`Bucket`}
            placeholder='my-company-documents'
            value={gcpBucket}
            onChange={setGcpBucket}
          />
          <button
            className='flex items-center gap-1 text-13 font-medium text-primary-9 hover:underline'
            type='button'
            onClick={() => {
              setGcpShowAdvanced((value) => !value)
              if (gcpShowAdvanced) setGcpMode('signin')
            }}
          >
            <Icon
              className='size-4'
              name={
                gcpShowAdvanced ? 'lucide:chevron-up' : 'lucide:chevron-down'
              }
            />
            {t`Other ways to connect`}
          </button>
          {gcpShowAdvanced ? (
            <div className='space-y-2 rounded-lg border border-gray-3 p-3 text-13'>
              {(
                [
                  ['signin', t`Sign in with Google (recommended)`],
                  ...(gcpEzofisEmail
                    ? [['ezofis', t`Give EZOFIS's service account access`]]
                    : []),
                  ['key', t`Use my own service-account key`],
                ] as Array<[typeof gcpMode, string]>
              ).map(([mode, label]) => (
                <label
                  className='flex items-center gap-2 text-gray-12'
                  key={mode}
                >
                  <input
                    checked={gcpMode === mode}
                    name='gcp-connect-mode'
                    type='radio'
                    onChange={() => setGcpMode(mode)}
                  />
                  {label}
                </label>
              ))}
              {gcpUsesEzofis ? (
                <p className='text-12 text-gray-10'>
                  {t`On the bucket's Permissions tab, grant ${gcpEzofisEmail} the Storage Object Admin role, then click Test and connect.`}
                </p>
              ) : null}
            </div>
          ) : null}
          {gcpOwnKey ? (
            <div className='space-y-1'>
              <label className='text-13 font-medium text-gray-11'>
                {t`Service-account key (JSON)`}
              </label>
              <input
                accept='application/json,.json'
                className='block w-full text-13 text-gray-11 file:mr-3 file:rounded-md file:border file:border-gray-3 file:bg-surface file:px-3 file:py-1.5 file:text-13'
                type='file'
                onChange={(e) => void handleGcpKeyFile(e.target.files?.[0])}
              />
              <p className='text-12 text-gray-9'>
                {gcpKeyFileName ||
                  t`A key for a service account with Storage Object Admin on this bucket.`}
              </p>
            </div>
          ) : null}
          {gcpError ? <p className='text-13 text-red-11'>{gcpError}</p> : null}
        </>
      ) : (
        <p className='text-13 text-gray-11'>
          {t`Connect opens the ${optionTitle} sign-in in a new tab. After you allow access, this page selects the new connection.`}
        </p>
      )}
      <div className='flex justify-end pt-1'>
        <Button
          icon='lucide:plug'
          loading={isConnecting}
          size='sm'
          label={
            isGcp && (gcpOwnKey || gcpUsesEzofis)
              ? t`Test and connect`
              : isGcp
                ? t`Sign in with Google`
                : t`Connect ${optionTitle}`
          }
          onClick={isGcp ? handleGcpConnect : handleAuthorize}
        />
      </div>
    </div>
  )

  return (
    <div className='space-y-1.5'>
      <label className='mb-2 flex items-center gap-1 text-13 font-medium text-gray-11'>
        {t`Connector`}
        {required ? <span className='text-red-11'>*</span> : null}
      </label>
      <div className='relative'>
        <button
          type='button'
          className={cn(
            'flex h-9 w-full items-center justify-between rounded-md border bg-surface px-3 text-13 font-medium transition outline-none',
            error
              ? 'border-red-8 ring-2 ring-red-5'
              : isOpen
                ? 'border-primary-9 ring-2 ring-primary-4'
                : 'border-gray-3 hover:border-primary-5',
          )}
          onClick={(event) => {
            // Open upward when the list would not fit below the field (it is about 300px tall).
            const rect = event.currentTarget.getBoundingClientRect()
            setOpenUpward(
              window.innerHeight - rect.bottom < 300 && rect.top > 300,
            )
            setIsOpen((open) => !open)
          }}
        >
          <span
            className={cn(
              'truncate',
              selectedLabel ? 'text-gray-12' : 'font-normal text-gray-8',
            )}
          >
            {selectedLabel ||
              (isLoading ? t`Loading...` : t`Select ${optionTitle} connector`)}
          </span>
          <Icon
            className='size-4 shrink-0 text-gray-8'
            name='lucide:chevrons-up-down'
          />
        </button>

        {isOpen ? (
          <>
            <div className='fixed inset-0 z-40' onClick={closeDropdown} />
            <div
              className={cn(
                'absolute left-0 z-50 flex w-full flex-col overflow-hidden rounded-lg border border-gray-3 bg-surface shadow-lg',
                openUpward ? 'bottom-full mb-1' : 'top-full mt-1',
              )}
            >
              {/* The list scrolls on its own (about five rows); Add connection stays visible below it. */}
              <div className='max-h-56 overflow-y-auto py-1'>
                {connectionOptions.length === 0 ? (
                  <p className='px-3 py-2 text-13 text-gray-10'>
                    {t`No ${optionTitle} connections yet.`}
                  </p>
                ) : null}
                {connectionOptions.map((item) => (
                  <div
                    key={item.value}
                    className={cn(
                      'flex items-center gap-2 px-3 py-2 text-sm transition-colors',
                      connectorId === item.value
                        ? 'bg-primary-1 font-medium text-primary-9'
                        : 'text-gray-13 hover:bg-gray-2',
                    )}
                  >
                    <button
                      className='flex min-w-0 flex-1 items-center gap-2 truncate text-left'
                      title={item.label}
                      type='button'
                      onClick={() => {
                        setGcpSignInIssue(null)
                        onConnectorChange(item.value, item.label)
                        closeDropdown()
                      }}
                    >
                      <Icon
                        name='lucide:check'
                        className={cn(
                          'size-4 shrink-0',
                          connectorId === item.value
                            ? 'text-primary-9'
                            : 'invisible',
                        )}
                      />
                      <span className='truncate'>{item.label}</span>
                      {item.needsReconnect ? (
                        <span className='ml-2 text-12 font-normal text-red-11'>
                          {t`Sign-in expired`}
                        </span>
                      ) : null}
                    </button>
                    {item.needsReconnect && !isGcp ? (
                      <button
                        className='shrink-0 text-12 font-medium text-primary-9 hover:underline'
                        type='button'
                        onClick={() => void handleReconnect(item)}
                      >
                        {t`Reconnect`}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>

              <div className='border-t border-gray-3 py-1'>
                <button
                  className='flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-primary-9 transition-colors hover:bg-primary-1'
                  type='button'
                  onClick={() => {
                    resetForm()
                    setNewConnectionName(
                      buildConnectionName(option.oauthProvider),
                    )
                    setIsCreatingConnection(true)
                    closeDropdown()
                  }}
                >
                  <Icon className='size-4' name='lucide:plus' />
                  {t`Add connection`}
                </button>
              </div>
            </div>
          </>
        ) : null}
      </div>
      <StorageConnectGuide
        connectStep={connectForm}
        icon={option.icon}
        logo={option.logo}
        opened={isCreatingConnection}
        provider={toOAuthProviderCode(option)}
        title={optionTitle}
        onClose={() => {
          if (!isConnecting) resetForm()
        }}
      />
      {gcpSignInIssue ? (
        <div className='mt-2 space-y-1.5 rounded-lg border border-orange-6 bg-orange-2 p-3 text-13'>
          <p className='flex items-center gap-1.5 font-semibold text-gray-12'>
            <Icon
              className='size-4 shrink-0 text-orange-9'
              name='lucide:triangle-alert'
            />
            {gcpSignInIssue.issue === 'not-found'
              ? t`Signed in, but the bucket was not found`
              : gcpSignInIssue.issue === 'access'
                ? t`Signed in, but no access to the bucket`
                : t`Signed in, but the bucket can't be used`}
          </p>
          <p className='flex items-center gap-1.5 text-gray-11'>
            <Icon
              className='size-3.5 shrink-0 text-green-9'
              name='lucide:check'
            />
            {gcpSignInIssue.email
              ? t`Signed in as ${gcpSignInIssue.email}`
              : t`Google sign-in worked`}
          </p>
          <p className='flex items-start gap-1.5 text-gray-11'>
            <Icon
              className='mt-0.5 size-3.5 shrink-0 text-red-9'
              name='lucide:x'
            />
            <span>
              {gcpSignInIssue.issue === 'not-found'
                ? t`Bucket ${gcpSignInIssue.bucket ?? ''} doesn't exist. Check the name, then add the connection again.`
                : gcpSignInIssue.issue === 'access'
                  ? t`This account can't add files to bucket ${gcpSignInIssue.bucket ?? ''}. Give it the Storage Object Admin role, then add the connection again.`
                  : t`EZOFIS couldn't save a test file to bucket ${gcpSignInIssue.bucket ?? ''}: ${gcpSignInIssue.raw}`}
            </span>
          </p>
          <div className='flex justify-end gap-3 pt-0.5'>
            <button
              className='text-12 font-medium text-gray-10 hover:underline'
              type='button'
              onClick={() => setGcpSignInIssue(null)}
            >
              {t`Dismiss`}
            </button>
            <button
              className='text-12 font-medium text-primary-9 hover:underline'
              type='button'
              onClick={() => {
                setGcpSignInIssue(null)
                resetForm()
                setNewConnectionName(buildConnectionName(option.oauthProvider))
                setIsCreatingConnection(true)
              }}
            >
              {t`Try again`}
            </button>
          </div>
        </div>
      ) : null}
      {selected?.needsReconnect ? (
        <p className='mt-2 text-13 text-red-11'>
          {t`The ${optionTitle} sign-in for this connector has expired. Reconnect it to keep using this folder.`}
        </p>
      ) : null}
      {error ? <p className='mt-2 text-13 text-red-11'>{error}</p> : null}
    </div>
  )
}

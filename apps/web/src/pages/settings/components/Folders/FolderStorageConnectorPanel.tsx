import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import { getConnectionQueryOptions } from '@/api/connectorQueries'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  rememberConnectorOAuthReturn,
  takeConnectorOAuthResult,
} from '@/lib/connectorOAuthReturn'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import StorageConnectGuide, {
  type StorageGuideProvider,
} from './StorageConnectGuide'

export type CloudStorageOption = {
  connectorType: string
  description: string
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
  // GCP Storage: bucket + service-account key instead of a sign-in popup.
  const [gcpBucket, setGcpBucket] = useState('')
  const [gcpPrefix, setGcpPrefix] = useState('')
  const [gcpKeyText, setGcpKeyText] = useState('')
  const [gcpKeyFileName, setGcpKeyFileName] = useState('')
  const [gcpError, setGcpError] = useState('')
  // EZOFIS's own service account: the customer grants its email on the bucket, no key file. Their own key is the
  // advanced option, and the only one when this server has no EZOFIS account set up.
  const [gcpUseOwnKey, setGcpUseOwnKey] = useState(false)

  const isGcp = isGcpOption(option)
  const optionTitle = option.title

  const { data: gcpAccount } = useQuery({
    enabled: isGcp,
    queryKey: ['storage', 'gcp-ezofis-account'],
    staleTime: 10 * 60 * 1000,
    queryFn: () => connectorApi.getGcpEzofisAccount(),
  })
  const gcpEzofisEmail = gcpAccount?.available ? gcpAccount.email || null : null
  const gcpOwnKey = gcpUseOwnKey || !gcpEzofisEmail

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
    setGcpPrefix('')
    setGcpKeyText('')
    setGcpKeyFileName('')
    setGcpError('')
    setGcpUseOwnKey(false)
  }

  useEffect(() => {
    setIsOpen(false)
    resetForm()
  }, [option.connectorType])

  // Back from the provider's sign-in (same tab, see startSignIn): select the new connection, or say why not.
  useEffect(() => {
    const result = takeConnectorOAuthResult(option.connectorType)
    if (!result) return

    if (result.succeeded && result.connectorId) {
      void queryClient.invalidateQueries({
        queryKey: ['connections', option.connectorType],
      })
      onConnectorChange(result.connectorId, result.connectorName || optionTitle)
      showToast({
        message: t`${optionTitle} connected successfully.`,
        variant: 'success',
      })
      return
    }

    const reason = result.error || ''
    showToast({
      message: reason
        ? t`${optionTitle} connection failed: ${reason}`
        : t`${optionTitle} connection failed. Please try again.`,
      variant: 'error',
    })
    // Runs once when the panel mounts for this storage option.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  ) => {
    if (!session?.tenantId) {
      showToast({
        message: t`We couldn't connect to the service. Please try again or contact your administrator.`,
        variant: 'error',
      })
      return
    }

    setIsConnecting(true)
    const resp = await connectorApi.authorizeOAuth({
      connectorId: existingConnectorId,
      name: connectionName,
      providerCode: toOAuthProviderCode(option),
      successRedirectUrl: `${window.location.origin}/auth`,
    })

    if (resp.error || !resp.payload) {
      setIsConnecting(false)
      showToast({
        message: t`We couldn't start the ${optionTitle} sign-in. Please try again or contact your administrator.`,
        variant: 'error',
      })
      return
    }

    // Sign in in this same tab. A popup loses its link to this page after Microsoft/Google sign-in, so it
    // could not report back. /auth returns here; the wizard keeps its step and fields in sessionStorage,
    // and the effect above selects the new connection.
    rememberConnectorOAuthReturn(option.connectorType)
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
    setIsConnecting(true)
    const created = await connectorApi.addConnector({
      configJson: JSON.stringify(
        gcpOwnKey
          ? {
              bucket,
              prefix: gcpPrefix.trim() || undefined,
              serviceAccountKey: gcpKeyText,
            }
          : { auth: 'ezofis', bucket, prefix: gcpPrefix.trim() || undefined },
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
          <InputText
            label={t`Folder prefix (optional)`}
            placeholder='ezofis'
            value={gcpPrefix}
            onChange={setGcpPrefix}
          />
          {gcpEzofisEmail ? (
            <label className='flex items-start gap-2 text-13 text-gray-11'>
              <input
                checked={gcpUseOwnKey}
                className='mt-0.5'
                type='checkbox'
                onChange={(e) => setGcpUseOwnKey(e.target.checked)}
              />
              <span>
                {t`Advanced: use my own service-account key instead of the EZOFIS account`}
              </span>
            </label>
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
          ) : (
            <p className='text-12 text-gray-9'>
              {t`EZOFIS connects with its own account, ${gcpEzofisEmail}. Make sure you gave it Storage Object Admin on this bucket.`}
            </p>
          )}
          {gcpError ? <p className='text-13 text-red-11'>{gcpError}</p> : null}
        </>
      ) : (
        <p className='text-13 text-gray-11'>
          {t`Connect opens the ${optionTitle} sign-in in this tab. After you allow access you come back to this page with the connection selected.`}
        </p>
      )}
      <div className='flex justify-end pt-1'>
        <Button
          icon='lucide:plug'
          label={isGcp ? t`Test and connect` : t`Connect ${optionTitle}`}
          loading={isConnecting}
          size='sm'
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
        gcpEzofisEmail={isGcp ? gcpEzofisEmail : null}
        logo={option.logo}
        opened={isCreatingConnection}
        provider={toOAuthProviderCode(option)}
        title={optionTitle}
        onClose={() => {
          if (!isConnecting) resetForm()
        }}
      />
      {selected?.needsReconnect ? (
        <p className='mt-2 text-13 text-red-11'>
          {t`The ${optionTitle} sign-in for this connector has expired. Reconnect it to keep using this folder.`}
        </p>
      ) : null}
      {error ? <p className='mt-2 text-13 text-red-11'>{error}</p> : null}
    </div>
  )
}

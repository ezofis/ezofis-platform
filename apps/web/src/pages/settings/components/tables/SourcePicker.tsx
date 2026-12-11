import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiBaseUrl } from '@/api/axios'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import {
  type DataTableProvider,
  type DataTableSource,
  type DataTableSourceType,
  FILE_SOURCES,
  listConnectorFiles,
  listDataTableProviders,
  listSourceConnectors,
  renameConnector,
} from '@/api/v6/dataTables'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import showToast from '@/components/base/toast/showToast'
import {
  cancelSignInTab,
  openSignInTab,
  prepareSignInTab,
  sendSignInTab,
  watchSignInTabResults,
} from '@/lib/connectorOAuthReturn'
import cn from '@/utils/cn'
import {
  emptySource,
  isByHandSource,
  PROVIDER_ICONS,
  SOURCE_META,
  SYNC_INTERVALS,
  syncOptionId,
} from './tableHelpers'

export const useDataTableProviders = () =>
  useQuery({
    queryFn: listDataTableProviders,
    queryKey: ['data-table-providers'],
    staleTime: 10 * 60_000,
  })

/** What is still missing before the source can be read, or null when it is complete. */
export const sourceMissing = (
  source: DataTableSource,
): MessageDescriptor | null => {
  if (isByHandSource(source.type)) return null
  // A Google Sheet can be read through its share link, with no connection.
  if (source.type === 'GOOGLE_SHEETS')
    return source.filePath ? null : msg`Paste the link of the Google Sheet.`
  if (!source.connectorId) return msg`Choose a connection.`
  if (FILE_SOURCES.includes(source.type) && !source.filePath)
    return msg`Choose the Excel or CSV file to read from.`
  return null
}

/**
 * Picks where data comes from: every connection type is listed; the ones
 * tables can read today are clickable, the rest show "Coming soon". Then the
 * connection, and the file (OneDrive, Dropbox) or record type (QuickBooks,
 * SAP).
 */
export default function SourcePicker({
  allowManual,
  hideTypes = false,
  showErrors,
  showSchedule,
  source,
  upload,
  onChange,
}: {
  allowManual: boolean
  /** The source's type is already chosen: shows its settings only. */
  hideTypes?: boolean
  showErrors: boolean
  showSchedule: boolean
  source: DataTableSource
  /** Adds an "Excel / CSV file" card first; the caller shows the upload controls when it is chosen. */
  upload?: { selected: boolean; onSelect: () => void }
  onChange: (source: DataTableSource) => void
}) {
  const { i18n, t } = useLingui()
  const providersQuery = useDataTableProviders()
  const isManual = isByHandSource(source.type)
  const isFile = FILE_SOURCES.includes(source.type)
  const provider = providersQuery.data?.find((p) => p.code === source.type)

  const connectorsQuery = useQuery({
    enabled: !isManual,
    queryKey: ['data-table-connectors', source.type],
    staleTime: 60_000,
    queryFn: () => listSourceConnectors(source.type),
  })
  const connectorOptions: Option[] = (connectorsQuery.data || []).map(
    (item) => ({
      // The signed-in account tells connections with the same name apart.
      description: item.connected
        ? item.email || undefined
        : [item.email, t`Not signed in. Use Add connection to sign in again.`]
            .filter(Boolean)
            .join(' · '),
      disabled: !item.connected,
      id: item.id,
      name: item.name || item.id,
    }),
  )

  const [isConnecting, setIsConnecting] = useState(false)
  // Google Sheets: read a sheet shared by link (no sign-in) or through a Google connection.
  const [sheetsLinkMode, setSheetsLinkMode] = useState(
    () => !(source.type === 'GOOGLE_SHEETS' && source.connectorId),
  )
  const sheetsByLink = source.type === 'GOOGLE_SHEETS' && sheetsLinkMode
  const sheetsModeOptions = [
    { icon: 'lucide:link', id: 'LINK', name: t`Shared link (no sign-in)` },
    { icon: 'lucide:log-in', id: 'SIGNIN', name: t`Google sign-in` },
  ]
  const [renameValue, setRenameValue] = useState<null | string>(null)
  const [isRenaming, setIsRenaming] = useState(false)
  const selectedConnector = (connectorsQuery.data || []).find(
    (item) => item.id === source.connectorId,
  )

  const saveRename = async () => {
    const name = renameValue?.trim()
    if (!selectedConnector || !name) return
    setIsRenaming(true)
    try {
      await renameConnector(selectedConnector.id, name)
      await connectorsQuery.refetch()
      setRenameValue(null)
      showToast({ message: t`Connection renamed.`, variant: 'success' })
    } catch (error) {
      showToast({ message: (error as Error).message, variant: 'error' })
    } finally {
      setIsRenaming(false)
    }
  }
  const sourceRef = useRef(source)
  sourceRef.current = source
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  // A sign-in finished in the other tab: reload the list and select the new connection.
  useEffect(() => {
    if (isManual) return
    return watchSignInTabResults(source.type, (result) => {
      setIsConnecting(false)
      if (!result.succeeded) {
        showToast({
          message: result.error || t`The sign-in did not finish.`,
          variant: 'error',
        })
        return
      }
      void connectorsQuery.refetch().then(() => {
        if (result.connectorId)
          onChangeRef.current({
            ...sourceRef.current,
            connectorId: result.connectorId,
          })
      })
      showToast({ message: t`Connection added.`, variant: 'success' })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.type, isManual])

  const addConnection = async () => {
    const tab = openSignInTab()
    if (!tab) {
      showToast({
        message: t`Allow pop-ups for this site, then click Add connection again.`,
        variant: 'error',
      })
      return
    }
    const signIn = prepareSignInTab(source.type)
    setIsConnecting(true)
    const label = provider?.name || source.type
    const response = await connectorApi.authorizeOAuth({
      name: label,
      providerCode: source.type as OAuthProviderCode,
      successRedirectUrl: signIn.successRedirectUrl,
    })
    if (
      response.error ||
      !response.payload ||
      !sendSignInTab(tab, response.payload)
    ) {
      cancelSignInTab(tab, signIn.id)
      setIsConnecting(false)
      showToast({
        message: response.error || t`Could not start the sign-in.`,
        variant: 'error',
      })
      return
    }
    showToast({
      message: t`Finish signing in in the new tab. This list updates when you're done.`,
      variant: 'info',
    })
  }

  // Pick the first signed-in connection when none (or a not-signed-in one) is chosen.
  const firstConnected = connectorsQuery.data?.find((item) => item.connected)
  const chosen = connectorsQuery.data?.find(
    (item) => item.id === source.connectorId,
  )
  useEffect(() => {
    if (sheetsByLink) return
    if (firstConnected && (!chosen || !chosen.connected))
      onChange({ ...source, connectorId: firstConnected.id })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstConnected?.id, chosen?.id, chosen?.connected, sheetsByLink])

  const entityOptions: Option[] = (provider?.entities || []).map((e) => ({
    id: e.id,
    name: e.label,
  }))
  const intervalOptions: Option[] = SYNC_INTERVALS.map((item) => ({
    id: item.id,
    name: i18n._(item.label),
  }))
  const sourceLabel = provider?.name || source.type

  const pick = (code: string, entities: DataTableProvider['entities']) =>
    onChange({
      ...emptySource(),
      entity: entities[0]?.id ?? null,
      syncIntervalMinutes: isByHandSource(code) || !showSchedule ? 0 : 1440,
      type: code as DataTableSourceType,
    })

  const cards: Array<{
    available: boolean
    code: string
    description: string
    entities: DataTableProvider['entities']
    name: string
  }> = [
    ...(allowManual
      ? [
          {
            available: true,
            code: 'MANUAL',
            description: i18n._(SOURCE_META.MANUAL.description),
            entities: [],
            name: i18n._(SOURCE_META.MANUAL.label),
          },
          {
            available: true,
            code: 'SLA',
            description: i18n._(SOURCE_META.SLA.description),
            entities: [],
            name: i18n._(SOURCE_META.SLA.label),
          },
        ]
      : []),
    ...(upload
      ? [
          {
            available: true,
            code: 'UPLOAD',
            description: t`Upload an Excel (.xlsx) or CSV file from your computer.`,
            entities: [],
            name: t`Excel / CSV file`,
          },
        ]
      : []),
    // Only sources tables can read today; "Coming soon" types are not listed.
    ...(providersQuery.data || [])
      .filter((p) => p.available)
      .map((p) => ({
        available: p.available,
        code: p.code,
        description:
          p.code in SOURCE_META
            ? i18n._(SOURCE_META[p.code as DataTableSourceType].description)
            : p.kind === 'FILE'
              ? t`Excel and CSV files`
              : t`Business records`,
        entities: p.entities,
        name: p.name,
      })),
  ]

  return (
    <div className='flex flex-col gap-5'>
      <div className={hideTypes ? 'hidden' : undefined}>
        <p className='mb-2 text-13 font-medium text-gray-12'>
          {allowManual ? t`Select Source` : t`Import from`}{' '}
          <span className='text-red-11'>*</span>
        </p>
        {providersQuery.isLoading ? (
          <p className='text-13 text-gray-11'>{t`Loading connection types…`}</p>
        ) : (
          <div className='grid gap-3 sm:grid-cols-2'>
            {cards.map((card) => {
              const selected =
                card.code === 'UPLOAD'
                  ? Boolean(upload?.selected)
                  : !upload?.selected && source.type === card.code
              // Green tick only once it's ready: Manual and file upload always are,
              // a connection type only after a connection is chosen. Until then the
              // selected card is shown in the primary colour.
              const connected =
                selected &&
                (isByHandSource(card.code) ||
                  card.code === 'UPLOAD' ||
                  (card.code === 'GOOGLE_SHEETS' && sheetsByLink
                    ? Boolean(source.filePath)
                    : Boolean(source.connectorId)))
              return (
                <button
                  aria-pressed={selected}
                  disabled={!card.available}
                  key={card.code}
                  type='button'
                  className={cn(
                    'relative flex items-center gap-4 rounded-xl border p-4 text-left transition-all',
                    card.available
                      ? 'active:scale-[0.99]'
                      : 'cursor-not-allowed bg-surface opacity-60',
                    connected
                      ? 'border-green-8 bg-green-2 ring-2 ring-green-4'
                      : selected
                        ? 'border-primary-8 bg-primary-2 ring-2 ring-primary-4'
                        : card.available
                          ? 'border-gray-4 bg-surface hover:border-primary-7 hover:bg-primary-2'
                          : 'border-gray-4',
                  )}
                  onClick={() =>
                    card.code === 'UPLOAD'
                      ? upload?.onSelect()
                      : pick(card.code, card.entities)
                  }
                >
                  <span className='flex size-12 shrink-0 items-center justify-center rounded-xl border border-gray-3 bg-surface shadow-xs'>
                    <Icon
                      className={cn('size-6', !card.available && 'grayscale')}
                      name={
                        card.code === 'UPLOAD'
                          ? 'vscode-icons:file-type-excel'
                          : isByHandSource(card.code)
                            ? SOURCE_META[card.code as 'MANUAL' | 'SLA'].icon
                            : PROVIDER_ICONS[card.code] || 'lucide:plug'
                      }
                    />
                  </span>
                  <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
                    <span className='flex items-center gap-2'>
                      <span className='truncate text-14 font-semibold text-gray-12'>
                        {card.name}
                      </span>
                      {!card.available ? (
                        <span className='shrink-0 rounded-full bg-gray-3 px-2 py-0.5 text-11 font-medium text-gray-11'>
                          {t`Coming soon`}
                        </span>
                      ) : null}
                    </span>
                    <span className='line-clamp-2 text-12 text-gray-11'>
                      {card.description}
                    </span>
                  </span>
                  {connected ? (
                    <span className='flex size-6 shrink-0 items-center justify-center rounded-full bg-green-9 text-white'>
                      <Icon className='size-4' name='lucide:check' />
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {source.type === 'GOOGLE_SHEETS' && !upload?.selected ? (
        <InputSegmentedControl
          label={t`How to read the sheet`}
          options={sheetsModeOptions}
          value={sheetsModeOptions[sheetsLinkMode ? 0 : 1]}
          onChange={(option) => {
            const byLink = option.id === 'LINK'
            setSheetsLinkMode(byLink)
            setRenameValue(null)
            if (byLink) onChange({ ...source, connectorId: null })
          }}
        />
      ) : null}

      {!isManual && !upload?.selected ? (
        <div className='grid gap-4 md:grid-cols-2'>
          {sheetsByLink ? null : (
            <div>
              <InputSelect
                label={t`Connection`}
                loading={connectorsQuery.isLoading}
                options={connectorOptions}
                required
                searchable
                dropdownFooter={
                  <button
                    className='flex h-8 w-full items-center gap-2 rounded px-2 text-13 font-medium text-primary-11 transition-colors hover:bg-gray-4 active:bg-gray-5 disabled:opacity-60'
                    disabled={isConnecting}
                    type='button'
                    onClick={() => void addConnection()}
                  >
                    <Icon
                      className='size-4'
                      name={
                        isConnecting ? 'lucide:loader-circle' : 'lucide:plus'
                      }
                    />
                    {isConnecting ? t`Waiting for sign-in…` : t`Add connection`}
                  </button>
                }
                error={
                  showErrors && !source.connectorId
                    ? t`Choose a connection.`
                    : ''
                }
                placeholder={
                  !connectorsQuery.isLoading && !firstConnected
                    ? t`No ${sourceLabel} connection yet: add one`
                    : t`Choose a connection…`
                }
                value={
                  connectorOptions.find(
                    (option) => option.id === source.connectorId,
                  ) || null
                }
                onChange={(option) => {
                  setRenameValue(null)
                  onChange({
                    ...source,
                    connectorId: option ? String(option.id) : null,
                    filePath: null,
                    sheetName: null,
                  })
                }}
              />
              {selectedConnector && renameValue === null ? (
                <div className='mt-1 flex items-center gap-2 text-12 text-gray-11'>
                  {selectedConnector.email ? (
                    <span className='min-w-0 truncate'>
                      {selectedConnector.email}
                    </span>
                  ) : null}
                  <button
                    className='shrink-0 cursor-pointer font-medium text-primary-11 hover:underline'
                    type='button'
                    onClick={() => setRenameValue(selectedConnector.name)}
                  >
                    {t`Rename`}
                  </button>
                </div>
              ) : null}
              {selectedConnector && renameValue !== null ? (
                <div className='mt-2 flex items-center gap-1'>
                  <div className='min-w-0 flex-1'>
                    <InputText
                      placeholder={t`e.g. Sales team sheets`}
                      value={renameValue}
                      autoFocus
                      onChange={setRenameValue}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void saveRename()
                        if (event.key === 'Escape') setRenameValue(null)
                      }}
                    />
                  </div>
                  <IconButton
                    disabled={!renameValue.trim() || isRenaming}
                    icon={isRenaming ? 'lucide:loader-circle' : 'lucide:check'}
                    tooltip={t`Save name`}
                    onClick={() => void saveRename()}
                  />
                  <IconButton
                    icon='lucide:x'
                    tooltip={t`Cancel`}
                    onClick={() => setRenameValue(null)}
                  />
                </div>
              ) : null}
            </div>
          )}
          {!isFile && entityOptions.length > 0 ? (
            <InputSelect
              label={t`Records`}
              options={entityOptions}
              required
              value={
                entityOptions.find((option) => option.id === source.entity) ||
                entityOptions[0]
              }
              onChange={(option) =>
                onChange({
                  ...source,
                  entity: option ? String(option.id) : null,
                })
              }
            />
          ) : null}
          {showSchedule ? (
            <InputSelect
              label={t`Auto sync from ${sourceLabel}`}
              options={intervalOptions}
              value={
                intervalOptions.find(
                  (option) => option.id === syncOptionId(source),
                ) || null
              }
              onChange={(option) =>
                onChange({
                  ...source,
                  ...(option?.id === 'NEW'
                    ? { syncIntervalMinutes: 5, syncMode: 'NEW' }
                    : {
                        syncIntervalMinutes: Number(option?.id ?? 0),
                        syncMode: 'REPLACE',
                      }),
                })
              }
            />
          ) : null}
        </div>
      ) : null}

      {showSchedule &&
      source.type === 'QUICKBOOKS' &&
      syncOptionId(source) === 'NEW' ? (
        <WebhookUrl />
      ) : null}

      {source.type === 'GOOGLE_SHEETS' &&
      (sheetsByLink || source.connectorId) &&
      !upload?.selected ? (
        <InputText
          label={t`Google Sheet link`}
          placeholder='https://docs.google.com/spreadsheets/d/…'
          value={source.filePath || ''}
          required
          description={
            sheetsByLink
              ? t`In Google Sheets click Share and set General access to "Anyone with the link" (Viewer). The tab in the link is read, or the first tab.`
              : t`The first tab is read. The signed-in Google account must be able to open the sheet.`
          }
          error={
            showErrors && !source.filePath?.trim()
              ? t`Paste the link of the Google Sheet.`
              : ''
          }
          onChange={(value) =>
            onChange({
              ...source,
              filePath: value.trim() || null,
              sheetName: null,
            })
          }
        />
      ) : null}

      {isFile &&
      source.type !== 'GOOGLE_SHEETS' &&
      source.connectorId &&
      !upload?.selected ? (
        <FilePicker
          connectorId={source.connectorId}
          filePath={source.filePath}
          showErrors={showErrors}
          sourceLabel={sourceLabel}
          sourceType={source.type}
          onChange={(filePath) =>
            // Only the first sheet is read.
            onChange({ ...source, filePath, sheetName: null })
          }
        />
      ) : null}
    </div>
  )
}

function FilePicker({
  connectorId,
  filePath,
  showErrors,
  sourceLabel,
  sourceType,
  onChange,
}: {
  connectorId: string
  filePath: null | string
  showErrors: boolean
  sourceLabel: string
  sourceType: string
  onChange: (filePath: null | string, sheetName: null | string) => void
}) {
  const { t } = useLingui()
  const [folder, setFolder] = useState('')
  const filesQuery = useQuery({
    queryKey: ['data-table-files', connectorId, folder],
    staleTime: 30_000,
    queryFn: () => listConnectorFiles(connectorId, folder),
  })
  const entries = useMemo(
    () =>
      (filesQuery.data || [])
        .filter(
          (entry) =>
            entry.isFolder || /\.(xlsx|csv)$/i.test(entry.name || entry.path),
        )
        .sort((a, b) =>
          a.isFolder === b.isFolder
            ? a.name.localeCompare(b.name)
            : a.isFolder
              ? -1
              : 1,
        ),
    [filesQuery.data],
  )
  const crumbs = folder.split('/').filter(Boolean)

  return (
    <div className='flex flex-col gap-3'>
      <div className='rounded-xl border border-gray-4 bg-surface'>
        <div className='flex flex-wrap items-center gap-1 border-b border-gray-3 px-3 py-2 text-13'>
          <Icon
            className='size-4'
            name={PROVIDER_ICONS[sourceType] || 'lucide:cloud'}
          />
          <button
            className='rounded px-1 font-medium text-gray-12 transition-colors hover:bg-gray-3 active:bg-gray-4'
            type='button'
            onClick={() => setFolder('')}
          >
            {sourceLabel}
          </button>
          {crumbs.map((crumb, index) => (
            <span className='flex items-center gap-1' key={`${crumb}-${index}`}>
              <Icon
                className='size-3 text-gray-9'
                name='lucide:chevron-right'
              />
              <button
                className='rounded px-1 text-gray-11 transition-colors hover:bg-gray-3 active:bg-gray-4'
                type='button'
                onClick={() => setFolder(crumbs.slice(0, index + 1).join('/'))}
              >
                {crumb}
              </button>
            </span>
          ))}
        </div>
        <div className='max-h-64 overflow-y-auto'>
          {filesQuery.isLoading ? (
            <p className='px-4 py-6 text-center text-13 text-gray-11'>
              {t`Loading files…`}
            </p>
          ) : filesQuery.isError ? (
            <p className='px-4 py-6 text-center text-13 text-red-11'>
              {filesQuery.error instanceof Error
                ? filesQuery.error.message
                : t`Could not list files.`}
            </p>
          ) : entries.length === 0 ? (
            <p className='px-4 py-6 text-center text-13 text-gray-11'>
              {t`No folders, Excel or CSV files here.`}
            </p>
          ) : (
            entries.map((entry) => {
              const selected = !entry.isFolder && entry.path === filePath
              return (
                <button
                  key={entry.path}
                  type='button'
                  className={cn(
                    'flex w-full items-center gap-2 px-4 py-2 text-left text-13 transition-colors hover:bg-gray-2 active:bg-gray-3',
                    selected && 'bg-primary-2 text-primary-11',
                  )}
                  onClick={() =>
                    entry.isFolder
                      ? setFolder(entry.path)
                      : onChange(entry.path, null)
                  }
                >
                  <Icon
                    className='size-4 shrink-0 text-gray-10'
                    name={
                      entry.isFolder
                        ? 'lucide:folder'
                        : /\.csv$/i.test(entry.name)
                          ? 'lucide:file-text'
                          : 'lucide:file-spreadsheet'
                    }
                  />
                  <span className='flex-1 truncate'>{entry.name}</span>
                  {selected ? (
                    <Icon className='size-4' name='lucide:circle-check' />
                  ) : null}
                </button>
              )
            })
          )}
        </div>
      </div>
      {showErrors && !filePath ? (
        <p className='text-12 text-red-11'>
          {t`Choose the Excel or CSV file to read from.`}
        </p>
      ) : null}
      {filePath ? (
        <InputText
          description={t`The first sheet is used.`}
          label={t`Selected file`}
          value={filePath}
          readOnly
          onChange={() => {}}
        />
      ) : null}
    </div>
  )
}

/**
 * QuickBooks "When new records are added": the URL to paste into the Intuit app's Webhooks tab, so
 * QuickBooks tells us about new and changed records right away (the 5-minute check stays as a backup).
 */
function WebhookUrl() {
  const { t } = useLingui()
  const url = new URL(
    `${getV6ApiBaseUrl().replace(/\/$/, '')}/data-tables/webhooks/quickbooks`,
    window.location.origin,
  ).href
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      showToast({ message: t`Webhook URL copied`, variant: 'success' })
    } catch {
      showToast({ message: t`Could not copy the URL`, variant: 'error' })
    }
  }
  return (
    <InputText
      description={t`Paste it in your Intuit developer app under Webhooks, so new QuickBooks records arrive right away.`}
      label={t`Webhook URL`}
      rightSectionPointerEvents='auto'
      value={url}
      readOnly
      rightSection={
        <IconButton
          ariaLabel={t`Copy webhook URL`}
          color='gray'
          icon='lucide:copy'
          size='sm'
          tooltip={t`Copy`}
          variant='ghost'
          onClick={() => void copy()}
        />
      }
      onChange={() => {}}
    />
  )
}

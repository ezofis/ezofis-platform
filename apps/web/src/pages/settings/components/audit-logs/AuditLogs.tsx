import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useDebouncedValue } from '@mantine/hooks'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import {
  type AuditEnvironment,
  type AuditEventQuery,
  type AuditEventRow,
  type AuditStatus,
  type AuditView,
  exportAuditLogs,
  getAuditCounts,
  getAuditEvents,
} from '@/api/v6/auditLogs'
import Button from '@/components/base/button/Button'
import EmptyState from '@/components/base/EmptyState'
import Table from '@/components/base/table/Table'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import CustomFilter from '@/components/common/CustomFilter'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { parseFilterValues, pickSingleFilterValue } from '@/utils/filterUtils'
import SettingsPageHeader from '../SettingsPageHeader'
import AuditEventDialog, { ResultChip } from './AuditEventDialog'
import {
  CATEGORY_ICONS,
  CATEGORY_VALUES,
  eventTitle,
  eventTone,
  initials,
  targetLabel,
} from './auditLabels'
import { ArchiveRequestPanel, RetentionDialog } from './AuditRetention'
import { useCategoryLabels } from './useAuditLabels'

type Props = {
  status: AuditStatus
  onBack?: () => void
}

type Range = '24h' | '7d' | '30d' | '90d' | '12m' | 'older'

const RANGE_HOURS: Record<Exclude<Range, 'older'>, number> = {
  '7d': 24 * 7,
  '12m': 24 * 365,
  '24h': 24,
  '30d': 24 * 30,
  '90d': 24 * 90,
}

/**
 * Settings › Audit & Logs: every action by people, AI agents and the system, read from the customer's log database.
 * Newest first, 50 at a time ("Show more"), filters on top, a popup per entry. Months past the live period are in the
 * archive: "Request archived logs" asks Ezofis support for them.
 */
/** Time filter options, shortest first. */
const RANGE_ORDER: Range[] = ['24h', '7d', '30d', '90d', '12m', 'older']

export default function AuditLogs({ status, onBack }: Props) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const [view, setView] = useState<AuditView>('all')
  // A link from Monitoring (?agent=AP Agent) opens the list for that agent.
  const [filters, setFilters] = useState<Record<string, string>>(() => {
    const agent = new URLSearchParams(globalThis.location?.search ?? '').get(
      'agent',
    )
    const initial: Record<string, string> = agent ? { agent } : {}
    return initial
  })
  const [search, setSearch] = useState('')
  const [debouncedSearch] = useDebouncedValue(search, 350)
  const [range, setRange] = useState<Range>('7d')
  const [environment, setEnvironment] = useState<AuditEnvironment>(
    status.environment ?? 'app',
  )
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const [exporting, setExporting] = useState(false)

  const [refreshKey, setRefreshKey] = useState(0)
  // Everything but the quick view: switching tabs keeps the same window, so the tab numbers stay put.
  const baseQuery = useMemo<Omit<AuditEventQuery, 'view'>>(() => {
    const to = new Date()
    const hours = range === 'older' ? 24 : RANGE_HOURS[range]
    const from = new Date(to.getTime() - hours * 3600_000)
    return {
      actorType: filters.actorType || undefined,
      agent: filters.agent || undefined,
      category: filters.category || undefined,
      environment,
      from: from.toISOString(),
      result: filters.result || undefined,
      search: debouncedSearch,
      severity: filters.severity || undefined,
      to: to.toISOString(),
    }
    // `to` is "now" when the filters change; Refresh moves it on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, debouncedSearch, range, environment, refreshKey])
  const query = useMemo<AuditEventQuery>(
    () => ({ ...baseQuery, view }),
    [baseQuery, view],
  )

  const events = useInfiniteQuery({
    enabled: range !== 'older',
    initialPageParam: null as string | null,
    queryKey: ['audit-logs', 'events', query],
    queryFn: ({ pageParam, signal }) =>
      getAuditEvents(query, pageParam, signal),
    getNextPageParam: (last) => last.nextCursor,
  })
  const counts = useQuery({
    enabled: range !== 'older',
    queryKey: ['audit-logs', 'counts', baseQuery],
    staleTime: 30_000,
    queryFn: ({ signal }) => getAuditCounts(baseQuery, signal),
  })
  const rows: AuditEventRow[] = useMemo(
    () => events.data?.pages.flatMap((p) => p.items) ?? [],
    [events.data],
  )

  const viewTabs: Array<{ icon: string; id: AuditView; label: string }> = [
    { icon: 'lucide:list', id: 'all', label: t`All activity` },
    { icon: 'lucide:sparkles', id: 'ai', label: t`AI agents` },
    { icon: 'lucide:shield', id: 'security', label: t`Sign-in & security` },
    { icon: 'lucide:pencil', id: 'changes', label: t`Changes` },
    {
      icon: 'lucide:triangle-alert',
      id: 'attention',
      label: t`Needs attention`,
    },
  ]

  const categoryLabels = useCategoryLabels()

  const rangeLabels: Record<Range, string> = {
    '7d': t`Last 7 days`,
    '12m': t`Last 12 months`,
    '24h': t`Last 24 hours`,
    '30d': t`Last 30 days`,
    '90d': t`Last 90 days`,
    'older': t`Older (archived)`,
  }

  const defaultEnv: AuditEnvironment = status.environment ?? 'app'
  // CustomFilter has no option groups: built-in agents first, then Agent Builder ones, each marked.
  const kindLabel = (kind: string | null) =>
    kind === 'builtin'
      ? t`Built-in`
      : kind === 'builder'
        ? t`Agent Builder`
        : null
  const agentOptions = [...status.agents]
    .sort(
      (a, b) =>
        Number(b.kind === 'builtin') - Number(a.kind === 'builtin') ||
        a.name.localeCompare(b.name),
    )
    .map((a) => {
      const kind = kindLabel(a.kind)
      return { label: kind ? `${a.name} (${kind})` : a.name, value: a.name }
    })
  const anyFilter =
    Object.values(filters).some(Boolean) ||
    Boolean(search) ||
    range !== '7d' ||
    environment !== defaultEnv

  const handleExport = async () => {
    setExporting(true)
    try {
      await exportAuditLogs(query)
    } catch {
      showToast({
        message: t`Export failed. Try a shorter time range.`,
        variant: 'error',
      })
    } finally {
      setExporting(false)
    }
  }

  const shown = rows.length
  const appLive =
    status.retention.find(
      (r) => r.table === 'events' && r.environment === environment,
    )?.liveMonths ?? 12

  return (
    <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
      <section className='flex min-h-0 flex-1 flex-col overflow-hidden'>
        <SettingsPageHeader
          title={t`Audit & Logs`}
          actions={
            <div className='flex items-center gap-2'>
              <Button
                color='gray'
                icon='lucide:activity'
                label={t`Open Live Monitoring`}
                size='md'
                variant='outline'
                onClick={() => void navigate({ to: '/monitoring' })}
              />
              <Button
                color='gray'
                icon='lucide:archive'
                label={t`Retention`}
                size='md'
                variant='outline'
                onClick={() => setRetentionOpen(true)}
              />
              <Button
                color='primary'
                disabled={range === 'older' || rows.length === 0}
                icon='lucide:download'
                label={t`Export`}
                loading={exporting}
                size='md'
                variant='solid'
                onClick={handleExport}
              />
            </div>
          }
          leading={
            <p className='text-13 text-gray-10'>
              {t`Every action by people, AI agents and the system: who did what, when, why, and what changed.`}
            </p>
          }
          onBack={onBack}
        />

        <div className='flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-4 py-4'>
          {/* quick views */}
          <Tabs
            value={view}
            onChange={(v) => {
              if (!v) return
              setView(v as AuditView)
              setOpenIndex(null)
            }}
          >
            {viewTabs.map((v) => {
              const n = counts.data?.[v.id]
              return (
                <Tab
                  icon={v.icon}
                  key={v.id}
                  value={v.id}
                  label={
                    <span className='inline-flex items-center gap-1.5'>
                      {v.label}
                      {n !== undefined && range !== 'older' ? (
                        <span
                          className={cn(
                            'rounded-full px-1.5 text-11 leading-[18px] font-semibold',
                            view === v.id
                              ? 'bg-primary-3 text-primary-11'
                              : 'bg-gray-3 text-gray-11',
                          )}
                        >
                          {n.toLocaleString()}
                        </span>
                      ) : null}
                    </span>
                  }
                />
              )
            })}
          </Tabs>

          <CustomFilter
            activeFilters={{ ...filters, environment, range }}
            searchPlaceholder={t`Search event, person or record`}
            searchQuery={search}
            showReset={anyFilter}
            actionButtons={[
              {
                color: 'gray',
                disabled: events.isFetching,
                icon: 'tabler:refresh',
                id: 'refresh',
                isIconButton: true,
                tooltip: t`Refresh`,
                variant: 'outline',
                onClick: () => setRefreshKey((k) => k + 1),
              },
            ]}
            filters={[
              {
                id: 'category',
                label: t`Category`,
                options: CATEGORY_VALUES.map((c) => ({
                  label: categoryLabels[c] ?? c,
                  value: c,
                })),
              },
              {
                id: 'severity',
                label: t`Severity`,
                options: [
                  { label: t`Info`, value: 'info' },
                  { label: t`Warning`, value: 'warning' },
                  { label: t`Error`, value: 'error' },
                  { label: t`Critical`, value: 'critical' },
                ],
              },
              {
                id: 'actorType',
                label: t`Done by`,
                options: [
                  { label: t`People`, value: 'user' },
                  { label: t`AI agents`, value: 'agent' },
                  { label: t`System`, value: 'system' },
                  { label: t`API keys`, value: 'api_key' },
                ],
              },
              {
                id: 'agent',
                label: t`Agent`,
                options: agentOptions,
              },
            ]}
            moreFilters={[
              {
                id: 'range',
                label: t`Time`,
                options: RANGE_ORDER.map((r) => ({
                  label: rangeLabels[r],
                  value: r,
                })),
              },
              {
                id: 'result',
                label: t`Result`,
                options: [
                  { label: t`Done`, value: 'success' },
                  { label: t`Sent for review`, value: 'review' },
                  { label: t`Failed`, value: 'failed' },
                  { label: t`Denied`, value: 'denied' },
                ],
              },
              {
                id: 'environment',
                label: t`Environment`,
                options: [
                  { label: t`App`, value: 'app' },
                  { label: t`Sandbox`, value: 'sandbox' },
                ],
              },
            ]}
            onFilterChange={(id, value) => {
              setOpenIndex(null)
              const current =
                id === 'range'
                  ? range
                  : id === 'environment'
                    ? environment
                    : (filters[id] ?? '')
              const first = pickSingleFilterValue(value, current)
              if (id === 'range') setRange((first as Range) || '7d')
              else if (id === 'environment')
                setEnvironment((first as AuditEnvironment) || defaultEnv)
              else if (id === 'category')
                setFilters((prev) => ({
                  ...prev,
                  category: parseFilterValues(value).join(','),
                }))
              else setFilters((prev) => ({ ...prev, [id]: first }))
            }}
            onReset={() => {
              setFilters({})
              setSearch('')
              setRange('7d')
              setEnvironment(defaultEnv)
              setOpenIndex(null)
            }}
            onSearchChange={(v) => {
              setOpenIndex(null)
              setSearch(v)
            }}
          />

          {range === 'older' ? (
            <ArchiveRequestPanel
              environment={environment}
              liveMonths={appLive}
            />
          ) : (
            <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
              <div className='min-h-0 flex-1 overflow-auto rounded-[10px] border border-gray-3'>
                <Table>
                  <thead>
                    <tr>
                      {[
                        t`Event`,
                        t`Done by`,
                        t`Category`,
                        t`On`,
                        t`Result`,
                        t`Date`,
                      ].map((h, i) => (
                        <th
                          key={h}
                          className={cn(
                            'sticky top-0 z-[1] border-b border-gray-3 bg-gray-2 px-3 py-2 text-left text-12 font-semibold whitespace-nowrap text-gray-10',
                            (i === 2 || i === 3) && 'max-lg:hidden',
                          )}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {events.isLoading ? (
                      <tr>
                        <td
                          className='py-12 text-center text-gray-9'
                          colSpan={6}
                        >
                          {t`Loading…`}
                        </td>
                      </tr>
                    ) : events.isError ? (
                      <tr>
                        <td
                          className='py-12 text-center text-red-11'
                          colSpan={6}
                        >
                          {t`The logs could not be loaded. Try again.`}
                        </td>
                      </tr>
                    ) : rows.length === 0 ? (
                      <tr>
                        <td className='py-8' colSpan={6}>
                          <EmptyState
                            description={t`Try another time range or fewer filters.`}
                            icon='lucide:shield'
                            title={t`No logs found`}
                          />
                        </td>
                      </tr>
                    ) : (
                      rows.map((e, i) => (
                        <tr
                          key={e.id}
                          className={cn(
                            'cursor-pointer [&>td]:border-b [&>td]:border-gray-3 [&>td]:px-3 [&>td]:py-2.5 hover:[&>td]:bg-gray-2',
                            openIndex === i && '[&>td]:bg-primary-2',
                          )}
                          onClick={() => setOpenIndex(i)}
                        >
                          <td className='max-w-[420px]'>
                            <div className='truncate font-semibold text-gray-13'>
                              {eventTitle(e)}
                            </div>
                          </td>
                          <td>
                            <Who row={e} />
                          </td>
                          <td className='max-lg:hidden'>
                            <div className='flex items-center gap-1.5 whitespace-nowrap text-gray-12'>
                              <Icon
                                className='text-gray-10'
                                width={14}
                                icon={
                                  CATEGORY_ICONS[e.category] ?? 'lucide:circle'
                                }
                              />
                              {categoryLabels[e.category] ?? e.category}
                            </div>
                          </td>
                          <td className='max-w-[220px] max-lg:hidden'>
                            <span
                              className={cn(
                                'block truncate',
                                e.targetType === 'ticket' && targetLabel(e)
                                  ? 'font-medium text-primary-11'
                                  : 'text-gray-12',
                              )}
                            >
                              {targetLabel(e) ?? '-'}
                            </span>
                          </td>
                          <td>
                            <ResultChip result={e.result} tone={eventTone(e)} />
                          </td>
                          <td className='text-12 whitespace-nowrap text-gray-10'>
                            {formatDatetime(e.createdAt, 'datetime')}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </Table>
              </div>
              <div className='mt-3 flex shrink-0 items-center justify-between gap-3 text-12 text-gray-10'>
                <span>
                  {rows.length > 0
                    ? events.hasNextPage
                      ? t`${shown} shown, more available`
                      : t`${shown} shown`
                    : ''}
                </span>
                {events.hasNextPage ? (
                  <Button
                    color='gray'
                    label={t`Show more`}
                    loading={events.isFetchingNextPage}
                    size='sm'
                    variant='outline'
                    onClick={() => events.fetchNextPage()}
                  />
                ) : null}
              </div>
            </div>
          )}
        </div>
      </section>

      <AuditEventDialog
        environment={environment}
        events={rows}
        index={openIndex}
        onClose={() => setOpenIndex(null)}
        onIndexChange={(i) => {
          setOpenIndex(i)
          if (
            i >= rows.length - 2 &&
            events.hasNextPage &&
            !events.isFetchingNextPage
          )
            events.fetchNextPage()
        }}
      />
      <RetentionDialog
        opened={retentionOpen}
        retention={status.retention}
        onClose={() => setRetentionOpen(false)}
      />
    </main>
  )
}

function Who({ row }: { row: AuditEventRow }) {
  const { t } = useLingui()
  const isAgent = row.actorType === 'agent'
  const isPerson = row.actorType === 'user'
  const name =
    row.actorName || row.actorEmail || (isAgent ? row.agent : null) || t`System`
  return (
    <div className='flex min-w-0 items-center gap-2'>
      <span
        className={cn(
          'grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full text-11 font-semibold',
          isPerson && 'bg-blue-3 text-blue-11',
          isAgent && 'bg-primary-3 text-primary-11',
          !isPerson &&
            !isAgent &&
            'border border-gray-3 bg-gray-2 text-gray-10',
        )}
      >
        {isAgent ? (
          <AiBrandIcon className='h-[14px] w-[14px]' />
        ) : isPerson ? (
          initials(name)
        ) : (
          <Icon icon='lucide:cpu' width={13} />
        )}
      </span>
      <div className='min-w-0'>
        <div className='truncate font-medium text-gray-13'>{name}</div>
        {isPerson && row.actorEmail && row.actorEmail !== name ? (
          <div className='truncate text-11 text-gray-9'>{row.actorEmail}</div>
        ) : isAgent ? (
          <div className='truncate text-11 text-gray-9'>{t`AI agent`}</div>
        ) : null}
      </div>
    </div>
  )
}

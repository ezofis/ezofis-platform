import { useLingui } from '@lingui/react/macro'
import { useClickOutside } from '@mantine/hooks'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import dayjs from 'dayjs'
import { motion, useReducedMotion } from 'motion/react'
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import workflowsApiV6, { type AllWorkflowsInboxGroup } from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Skeleton from '@/components/base/Skeleton'
import Tooltip from '@/components/base/Tooltip'
import ApSetupButton from '@/features/sandbox/ApSetupButton'
import { useApSetupOffer } from '@/features/sandbox/firstSetupActions'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import {
  getRowProcessId,
  SubProcessListContext,
  subWorkflowApi,
  subWorkflowKeys,
} from '@/features/sub-workflow'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import {
  extractWorkflowGeneral,
  isAccountsPayableWorkflow,
} from '@/pages/requests/utils/workflow.utils'
import { getDefaultShortName } from '@/pages/workflows/utils/workflowShortName'
import cn from '@/utils/cn'
import { parseUtcDate } from '@/utils/utcDate'
import {
  ALL_WORKFLOWS_INBOX_KEY,
  countOverdue,
  useAllWorkflowsInbox,
} from '../hooks/useAllWorkflowsInbox'
import { transformProcess } from '../hooks/useInboxData'
import { inboxQueue, type InboxQueueEntry } from '../utils/inboxQueue'
import { isStartedFromDocument } from '../utils/newRequestAccess'
import { loadOverviewWorkflow } from '../utils/requestOverviewLoader'
import { workflowDotClass } from '../utils/workflowColors'
import { GridRowItem } from './GridView'
import WorkflowSwitcher from './WorkflowSwitcher'

type AllWorkflowsInboxProps = {
  /**
   * Open the first workflow when nothing is waiting anywhere. Off when the
   * user picked All Workflows themselves (they then see the empty page).
   */
  redirectWhenEmpty?: boolean
  /**
   * Options for the workflow dropdown when it lists more than the inbox
   * workflows (e.g. Procurement, which has no inbox of its own).
   */
  switcherWorkflows?: Option[]
  workflows: Option[]
  onNewRequest: (workflow: Option) => void
  /** `queue` is the listed requests in screen order, for previous and next. */
  onOpenRequest: (
    workflowId: string,
    row: Record<string, any>,
    queue: InboxQueueEntry[],
  ) => void
  onOpenWorkflow: (workflow: Option) => void
}

const noop = () => undefined

/** When the row landed in the user's inbox. */
const receivedAt = (row: Record<string, any>) =>
  parseUtcDate(
    row.transactionCreatedAt ||
      row.createdAtUtc ||
      row.createdAt ||
      row.raisedAt ||
      row.startedAtUtc,
  )

const isReceivedToday = (row: Record<string, any>) => {
  const date = receivedAt(row)
  return Boolean(date && dayjs(date).isSame(dayjs(), 'day'))
}

const searchText = (row: Record<string, any>) =>
  [
    row.requestNo,
    row.referenceNumber,
    row.stage,
    row.stageName,
    row.transactionCreatedByEmail,
    row.createdByEmail,
    row.createdByName,
    typeof row.formData === 'string'
      ? row.formData
      : JSON.stringify(row.formData || ''),
  ]
    .join(' ')
    .toLowerCase()

/**
 * Requests landing page: everything waiting on the user, across every
 * workflow, grouped by workflow (GET /Workflows/inbox/all-workflows). Each
 * group splits into "New today" and "Earlier — not yet actioned"; a row opens
 * the request in its workflow.
 */
export default function AllWorkflowsInbox({
  redirectWhenEmpty = true,
  switcherWorkflows,
  workflows,
  onNewRequest,
  onOpenRequest,
  onOpenWorkflow,
}: AllWorkflowsInboxProps) {
  const { t } = useLingui()
  const isGuestShare = useIsGuestShare()
  const viewOnly = useIsViewOnly()
  const offerAp = useApSetupOffer()
  const reduceMotion = useReducedMotion()
  const queryClient = useQueryClient()
  const inbox = useAllWorkflowsInbox()
  // Only the first workflow starts open; the user opens the others.
  const [expanded, setExpanded] = useState<Set<string> | null>(null)
  const [query, setQuery] = useState('')
  // "New today" / "Earlier" sections the user folded, as `${workflowId}:${tone}`
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(
    () => new Set(),
  )
  const toggleSection = (key: string) =>
    setCollapsedSections((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const deferredQuery = useDeferredValue(query)
  const [searchExpanded, setSearchExpanded] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchRef = useClickOutside(() => {
    if (!query) setSearchExpanded(false)
  })
  const openSearch = () => {
    setSearchExpanded(true)
    window.setTimeout(() => searchInputRef.current?.focus(), 50)
  }

  const groups = useMemo(() => inbox.data?.workflows || [], [inbox.data])
  const newRequestWorkflows = workflows.filter(
    (workflow) => !isStartedFromDocument(workflow.name),
  )
  const expandedIds = useMemo(
    () =>
      expanded ?? new Set(groups[0]?.workflowId ? [groups[0].workflowId] : []),
    [expanded, groups],
  )

  // Nothing waiting in any workflow: go straight to the first workflow.
  const autoOpenedRef = useRef(false)
  useEffect(() => {
    if (
      !redirectWhenEmpty ||
      autoOpenedRef.current ||
      !inbox.isSuccess ||
      !workflows.length
    ) {
      return
    }
    if ((inbox.data?.totalCount ?? 0) > 0 || groups.length > 0) return
    autoOpenedRef.current = true
    onOpenWorkflow(workflows[0])
  }, [
    groups.length,
    inbox.data,
    inbox.isSuccess,
    onOpenWorkflow,
    redirectWhenEmpty,
    workflows,
  ])

  // "Open <short name>" uses each workflow's Short Name setting
  // (settings.general.shortName), else the first word of its name.
  const settingsQueries = useQueries({
    queries: groups.map((group) => ({
      enabled: Boolean(group.workflowId),

      queryKey: ['workflow-short-name', group.workflowId],

      retry: 2,

      staleTime: 5 * 60_000,
      queryFn: async () => {
        const res = await workflowsApiV6.getWorkflowById(group.workflowId, {
          skipCancellation: true,
        })

        if (res.error || !res.data) {
          throw new Error(res.error || 'Failed to fetch workflow')
        }

        const general = extractWorkflowGeneral(res.data)

        return String(general?.shortName ?? '').trim()
      },

      retryDelay: (attempt: any) => Math.min(1000 * 2 ** attempt, 5000),
    })),
  })
  const shortNameFor = (group: AllWorkflowsInboxGroup, index: number) =>
    settingsQueries[index]?.data ||
    getDefaultShortName(group.workflowName) ||
    group.workflowName
  const optionFor = (group: AllWorkflowsInboxGroup): Option =>
    workflows.find(
      (workflow) => String(workflow.id) === String(group.workflowId),
    ) || { id: group.workflowId, name: group.workflowName }

  // Workflow detail per open group, so cards show the same stage colors and
  // preview fields as the single-workflow list.
  const openGroupIds = groups
    .map((group) => group.workflowId)
    .filter((id) => expandedIds.has(id))
  const detailQueries = useQueries({
    queries: openGroupIds.map((workflowId) => ({
      queryKey: ['overview-workflow', workflowId],
      staleTime: 5 * 60_000,
      queryFn: () => loadOverviewWorkflow(workflowId),
    })),
  })
  const detailById = new Map(
    openGroupIds.map((id, index) => [
      id,
      detailQueries[index]?.data?.selectedWorkflow ?? null,
    ]),
  )
  // Until the detail loads, cards can't tell which field is the title (e.g.
  // the invoice number for Accounts Payable), so they show a placeholder
  // instead of flashing the REQ number.
  const detailLoadingIds = new Set(
    openGroupIds.filter((_, index) => detailQueries[index]?.isLoading),
  )

  // Sub-processes for rows in open groups, matching GridView's lookup
  const subProcessQueries = useQueries({
    queries: openGroupIds.map((workflowId) => {
      const group = groups.find((g) => g.workflowId === workflowId)
      const detail = detailById.get(workflowId)
      const isAp = isAccountsPayableWorkflow(detail)
      const processIds = isAp
        ? []
        : (group?.items ?? [])
            .map((row) => getRowProcessId(row))
            .filter(Boolean)
      return {
        enabled: Boolean(workflowId) && processIds.length > 0,
        queryKey: subWorkflowKeys.byRows(workflowId, processIds),
        staleTime: 15_000,
        queryFn: () =>
          subWorkflowApi.getSubProcessesForRows(workflowId, processIds),
      }
    }),
  })

  const subProcessesByParent = useMemo(() => {
    const combined: Record<string, any[]> = {}
    for (const q of subProcessQueries) {
      if (q.data) {
        Object.assign(combined, q.data)
      }
    }
    return combined
  }, [subProcessQueries])

  const needle = deferredQuery.trim().toLowerCase()
  const filteredGroups = useMemo(
    () =>
      groups
        .map((group) => ({
          group,
          rows: needle
            ? group.items.filter((row) => searchText(row).includes(needle))
            : group.items,
        }))
        .filter(({ rows }) => !needle || rows.length > 0),
    [groups, needle],
  )

  const toggle = (workflowId: string) =>
    setExpanded(() => {
      const next = new Set(expandedIds)
      if (next.has(workflowId)) next.delete(workflowId)
      else next.add(workflowId)
      return next
    })

  const totalCount = inbox.data?.totalCount ?? 0
  const openRow = (workflowId: string, raw: Record<string, any>) =>
    onOpenRequest(
      workflowId,
      raw,
      inboxQueue(
        filteredGroups.map(({ group, rows }) => ({
          rows,
          workflowId: group.workflowId,
        })),
        isReceivedToday,
      ),
    )

  return (
    <SubProcessListContext.Provider value={subProcessesByParent}>
      <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
        {/* Tabs + workflow switcher + New */}
        <div className='flex flex-wrap items-center justify-between gap-4 border-b border-gray-3 px-4'>
          <div className='-mb-px flex items-center gap-6'>
            <span className='border-b-2 border-primary-9 py-3.5 text-14 font-medium text-gray-13'>
              {inbox.isLoading ? t`My Inbox` : t`My Inbox (${totalCount})`}
            </span>
          </div>
          <div className='flex items-center gap-2 py-2'>
            {/* Search + refresh, before the workflow switcher */}
            {/* Same collapsible search as the Requests table: an icon that
              opens into a box and folds back when left empty. */}
            <div
              aria-label={t`Search requests`}
              ref={searchRef}
              role='search'
              className={cn(
                'flex h-9 items-center overflow-hidden rounded-lg border border-gray-4 bg-surface transition-all duration-300 select-none',
                searchExpanded
                  ? 'focus-within:border-primary w-72 justify-start pr-1 max-sm:w-48'
                  : 'w-9 cursor-pointer justify-center text-gray-11 hover:border-primary-7 hover:text-gray-12 active:scale-95',
              )}
              onClick={openSearch}
            >
              <div
                className={cn(
                  'flex h-full shrink-0 items-center justify-center self-stretch',
                  searchExpanded
                    ? 'w-7 bg-primary-4 text-primary-11'
                    : 'text-gray-11',
                )}
              >
                <Icon className='size-4 shrink-0' name='lucide:search' />
              </div>
              <div
                className={cn(
                  'flex h-full min-w-0 items-center transition-[width] duration-300',
                  searchExpanded
                    ? 'w-full flex-1'
                    : 'w-0 flex-none overflow-hidden',
                )}
              >
                <input
                  placeholder={t`Search`}
                  ref={searchInputRef}
                  type='text'
                  value={query}
                  className={cn(
                    'h-full w-full min-w-0 border-0 bg-transparent pr-2 pl-2 text-13 font-medium text-gray-12 outline-0 placeholder:text-gray-9',
                    searchExpanded
                      ? 'opacity-100'
                      : 'pointer-events-none opacity-0',
                  )}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setQuery('')
                      setSearchExpanded(false)
                    }
                  }}
                />
              </div>
              {searchExpanded && query ? (
                <button
                  aria-label={t`Clear search`}
                  className='flex size-6 shrink-0 items-center justify-center rounded text-gray-9 transition-colors hover:bg-gray-4 hover:text-gray-12 active:scale-90'
                  type='button'
                  onClick={(event) => {
                    event.stopPropagation()
                    setQuery('')
                    searchInputRef.current?.focus()
                  }}
                >
                  <Icon className='size-3.5' name='lucide:x' />
                </button>
              ) : null}
            </div>
            <Tooltip content={t`Refresh`} position='bottom'>
              <button
                aria-label={t`Refresh`}
                className='flex size-9 items-center justify-center rounded-lg border border-gray-4 bg-surface text-gray-11 transition-colors hover:border-primary-7 active:scale-95 disabled:opacity-60'
                disabled={inbox.isFetching}
                type='button'
                onClick={() =>
                  void queryClient.invalidateQueries({
                    queryKey: ALL_WORKFLOWS_INBOX_KEY,
                  })
                }
              >
                <Icon
                  className={cn('size-4', inbox.isFetching && 'animate-spin')}
                  name='tabler:refresh'
                />
              </button>
            </Tooltip>
            <WorkflowSwitcher
              value={null}
              workflows={switcherWorkflows ?? workflows}
              isAllWorkflows
              onSelect={onOpenWorkflow}
              onSelectAll={() => undefined}
            />
            {offerAp && !isGuestShare && <ApSetupButton size='lg' />}
            {!isGuestShare && (
              <Menu
                position='bottom-end'
                width={260}
                withinPortal
                target={
                  <Button
                    data-view-only={viewOnly || undefined}
                    disabled={!newRequestWorkflows.length || viewOnly}
                    icon='tabler:plus'
                    label={t`New`}
                    size='lg'
                  />
                }
              >
                <p className='px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-gray-9 uppercase'>
                  {t`New request in`}
                </p>
                {newRequestWorkflows.map((workflow) => (
                  <MenuItem
                    key={workflow.id}
                    label={String(workflow.name || '')}
                    leftSection={
                      <span
                        className={cn(
                          'size-2 rounded-full',
                          workflowDotClass(workflow.id),
                        )}
                      />
                    }
                    onClick={() => onNewRequest(workflow)}
                  />
                ))}
              </Menu>
            )}
          </div>
        </div>

        <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-10'>
          {inbox.isLoading ? (
            <div aria-busy='true' className='flex flex-col gap-4'>
              {[0, 1, 2].map((index) => (
                <div
                  className='rounded-xl border border-gray-3 bg-surface p-4'
                  key={index}
                >
                  <div className='flex items-center gap-3'>
                    <Skeleton className='size-2.5 rounded-full' />
                    <Skeleton className='h-4 w-44' />
                    <Skeleton className='h-4 w-8 rounded-full' />
                  </div>
                  <div className='mt-4 space-y-2'>
                    <Skeleton className='h-16 w-full rounded-xl' />
                    <Skeleton className='h-16 w-full rounded-xl' />
                  </div>
                </div>
              ))}
            </div>
          ) : inbox.isError ? (
            <div className='flex flex-col items-center gap-3 rounded-xl border border-gray-3 bg-surface px-6 py-12 text-center'>
              <span className='flex size-12 items-center justify-center rounded-full bg-red-2 text-red-11'>
                <Icon className='size-5' name='tabler:alert-triangle' />
              </span>
              <p className='text-14 font-semibold text-gray-13'>
                {t`We couldn't load your inbox.`}
              </p>
              <Button
                icon='tabler:refresh'
                label={t`Retry`}
                size='sm'
                variant='outline'
                onClick={() => void inbox.refetch()}
              />
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className='flex flex-col items-center gap-2 rounded-xl border border-gray-3 bg-surface px-6 py-14 text-center'>
              <span className='flex size-12 items-center justify-center rounded-full bg-green-2 text-green-11'>
                <Icon className='size-6' name='tabler:checks' />
              </span>
              <p className='text-15 font-semibold text-gray-13'>
                {needle ? t`No requests match` : t`You're all caught up`}
              </p>
              <p className='text-13 text-gray-10'>
                {needle
                  ? t`Try a different search.`
                  : t`Nothing is waiting on you in any workflow.`}
              </p>
            </div>
          ) : (
            <div className='flex flex-col gap-4'>
              {filteredGroups.map(({ group, rows }, groupIndex) => {
                const isCollapsed = !expandedIds.has(group.workflowId)
                const sourceIndex = groups.indexOf(group)
                const overdueCount = countOverdue(group)
                const option = optionFor(group)
                const detail = detailById.get(group.workflowId) ?? null
                const cards = rows.map((raw, index) => ({
                  raw,
                  row: transformProcess(raw, 'Inbox', index, 'Inbox', detail),
                }))
                const today = cards.filter(({ raw }) => isReceivedToday(raw))
                const earlier = cards.filter((card) => !today.includes(card))
                const rowIndexOf = (raw: Record<string, any>) =>
                  group.items.indexOf(raw)
                return (
                  <motion.section
                    animate={{ opacity: 1, y: 0 }}
                    className='overflow-hidden rounded-xl border border-gray-3 bg-surface'
                    initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                    key={group.workflowId}
                    transition={{
                      delay: reduceMotion ? 0 : Math.min(groupIndex, 6) * 0.04,
                      duration: 0.2,
                    }}
                  >
                    <div
                      aria-expanded={!isCollapsed}
                      role='button'
                      tabIndex={0}
                      className={cn(
                        'group/head flex cursor-pointer items-center gap-2.5 px-4 py-3 transition-colors select-none hover:bg-gray-1',
                        !isCollapsed && 'border-b border-gray-3',
                      )}
                      onClick={() => toggle(group.workflowId)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          toggle(group.workflowId)
                        }
                      }}
                    >
                      <Icon
                        name='tabler:chevron-down'
                        className={cn(
                          'size-4 shrink-0 text-gray-9 transition-transform duration-200 group-hover/head:text-gray-12',
                          isCollapsed
                            ? '-rotate-90 group-hover/head:translate-x-0.5'
                            : 'group-hover/head:translate-y-0.5',
                        )}
                      />
                      <span
                        className={cn(
                          'size-2.5 shrink-0 rounded-full',
                          workflowDotClass(group.workflowId),
                        )}
                      />
                      <button
                        className='truncate text-15 font-semibold text-gray-13 underline-offset-2 transition-colors hover:text-blue-11 hover:underline active:text-blue-12'
                        type='button'
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenWorkflow(option)
                        }}
                      >
                        {group.workflowName || option.name}
                      </button>
                      {/* The total only adds information when both "new today"
                        and "earlier" show; with just one, it repeats that number. */}
                      {group.newTodayCount > 0 && overdueCount > 0 ? (
                        <span className='rounded-full bg-gray-3 px-2 py-0.5 text-12 font-semibold text-gray-11'>
                          {group.totalCount}
                        </span>
                      ) : null}
                      {group.newTodayCount > 0 ? (
                        <span className='rounded-md bg-primary-2 px-2 py-0.5 text-12 font-semibold text-primary-11'>
                          {t`${group.newTodayCount} new today`}
                        </span>
                      ) : null}
                      {overdueCount > 0 ? (
                        <span className='rounded-md bg-orange-2 px-2 py-0.5 text-12 font-semibold text-orange-11'>
                          {t`${overdueCount} earlier`}
                        </span>
                      ) : null}
                      <button
                        className='group/open ml-auto flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-13 font-semibold text-primary-11 underline-offset-2 transition-colors hover:bg-primary-2 hover:text-blue-11 hover:underline active:scale-95'
                        type='button'
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenWorkflow(option)
                        }}
                      >
                        {t`${shortNameFor(group, sourceIndex)}`}
                        <Icon
                          className='size-4 transition-transform duration-200 group-hover/open:translate-x-1'
                          name='tabler:chevron-right'
                        />
                      </button>
                    </div>
                    {isCollapsed ? null : (
                      <div className='flex flex-col gap-3 bg-gray-1 px-3 pt-3 pb-3'>
                        {(
                          [
                            {
                              icon: 'tabler:inbox',
                              list: today,
                              title: t`New today`,
                              tone: 'new',
                            },
                            {
                              icon: 'tabler:hourglass-high',
                              list: earlier,
                              title: t`Earlier — not yet actioned`,
                              tone: 'earlier',
                            },
                          ] as const
                        ).map(({ icon, list, title, tone }) => {
                          if (!list.length) return null
                          const sectionKey = `${group.workflowId}:${tone}`
                          const sectionOpen = !collapsedSections.has(sectionKey)
                          return (
                            <div
                              key={tone}
                              className={cn(
                                'overflow-hidden rounded-lg border-l-2 px-2 pb-2',
                                !sectionOpen && 'pb-0',
                                tone === 'new'
                                  ? 'border-primary-5 bg-primary-1/50'
                                  : 'border-orange-5 bg-orange-1/50',
                              )}
                            >
                              <button
                                aria-expanded={sectionOpen}
                                type='button'
                                className={cn(
                                  // Bleeds over the section padding so the hover
                                  // fills the full width.
                                  'group/section -mx-2 flex w-[calc(100%+1rem)] items-center gap-2 px-3 py-2 text-left transition-colors duration-200',
                                  sectionOpen && 'mb-1',
                                  tone === 'new'
                                    ? 'hover:bg-primary-2 active:bg-primary-3'
                                    : 'hover:bg-orange-2 active:bg-orange-3',
                                )}
                                onClick={() => toggleSection(sectionKey)}
                              >
                                <span
                                  className={cn(
                                    'flex size-6 items-center justify-center rounded-md',
                                    tone === 'new'
                                      ? 'bg-primary-3 text-primary-11'
                                      : 'bg-orange-3 text-orange-11',
                                  )}
                                >
                                  <Icon className='size-3.5' name={icon} />
                                </span>
                                <p
                                  className={cn(
                                    'text-12 font-semibold tracking-wide uppercase',
                                    tone === 'new'
                                      ? 'text-primary-11'
                                      : 'text-orange-11',
                                  )}
                                >
                                  {title}
                                </p>
                                <span
                                  className={cn(
                                    'rounded-full px-1.5 py-px text-[11px] font-bold tabular-nums',
                                    tone === 'new'
                                      ? 'bg-primary-3 text-primary-11'
                                      : 'bg-orange-3 text-orange-11',
                                  )}
                                >
                                  {list.length}
                                </span>
                                <Icon
                                  name='tabler:chevron-down'
                                  className={cn(
                                    'ml-auto size-4 shrink-0 text-gray-9 transition-transform duration-300 ease-out group-hover/section:text-gray-12',
                                    sectionOpen
                                      ? 'group-hover/section:translate-y-0.5'
                                      : '-rotate-90 group-hover/section:translate-x-0.5',
                                  )}
                                />
                              </button>
                              {sectionOpen ? (
                                <div className='animate-in fade-in flex flex-col gap-2 duration-200'>
                                  {list.map(({ raw, row }) => (
                                    <GridRowItem
                                      activeTab='Inbox'
                                      hasSelectionActive={false}
                                      index={rowIndexOf(raw)}
                                      isSelected={false}
                                      row={row}
                                      selectable={false}
                                      toggleRowSelection={noop}
                                      workflow={detail}
                                      isWorkflowLoading={detailLoadingIds.has(
                                        group.workflowId,
                                      )}
                                      key={String(
                                        raw.transactionId ||
                                          raw.workflowInstanceId ||
                                          raw.processId ||
                                          raw.id,
                                      )}
                                      onRowClick={() =>
                                        openRow(group.workflowId, raw)
                                      }
                                    />
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          )
                        })}
                        {!needle && group.items.length < group.totalCount ? (
                          <div className='mt-2 flex justify-end'>
                            <button
                              className='group/more flex items-center gap-1 rounded-md px-2 py-1 text-13 font-semibold text-primary-11 transition-colors hover:bg-primary-2 active:scale-95'
                              type='button'
                              onClick={() => onOpenWorkflow(option)}
                            >
                              {t`Show more`}
                              <Icon
                                className='size-4 transition-transform duration-200 group-hover/more:translate-x-1'
                                name='tabler:arrow-right'
                              />
                            </button>
                          </div>
                        ) : null}
                      </div>
                    )}
                  </motion.section>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </SubProcessListContext.Provider>
  )
}

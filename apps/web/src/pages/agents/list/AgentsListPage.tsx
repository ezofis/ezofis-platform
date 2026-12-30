import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import type { ItemGroup } from '@/types/item'
import { getAgentsOverview } from '@/api/v6/agentLifecycle'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import TableExport from '@/components/base/data-table/actions/TableExport'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import EmptyState from '@/components/base/EmptyState'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import Skeleton from '@/components/base/Skeleton'
import Title from '@/components/base/Title'
import CustomFilter from '@/components/common/CustomFilter'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import useModuleTabsTopbarStore from '@/components/common/templates/useModuleTabsTopbarStore'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import useSettingsOriginBreadcrumbs from '@/pages/settings/hooks/useSettingsOriginBreadcrumbs'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { isGuideDismissed, rememberGuideDismissed } from '../guide/guideModel'
import useAgentGuide from '../guide/useAgentGuide'
import useGuideDismissKey from '../guide/useGuideDismissKey'
import useAgentsModule from '../useAgentsModule'
import {
  agentDisplayStatus,
  agentType,
  columnsWithData,
  displayStatusColor,
  filterAgents,
  formatReviewRate,
  sortAgents,
} from './agentListModel'
import useWorkflowCopiesOf, { type ListedCopy } from './useWorkflowCopiesOf'

const STORAGE_KEY = 'agents-list-table'

const AgentsListPage = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  useSettingsOriginBreadcrumbs(t`Agents`)
  const { can, isLoading: moduleLoading, visible } = useAgentsModule()
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)

  const list = useQuery({
    enabled: visible,
    queryFn: getAgentsOverview,
    queryKey: ['agents-overview'],
    retry: false,
  })
  const guide = useAgentGuide()
  const guideKey = useGuideDismissKey()
  const startGuide = () => {
    rememberGuideDismissed(guideKey, false) // asking for it again undoes "Don't show again"
    guide.start()
  }

  // A first-time person (no agents yet, may create) gets the guide once, unless they said not to show it again.
  const offered = useRef(false)
  const isEmpty = list.data?.length === 0
  const canCreate = can('create')
  // Trial ended (view only): the create buttons show, disabled; nothing is offered automatically.
  const viewOnly = useIsViewOnly()
  useEffect(() => {
    if (offered.current || !isEmpty || !canCreate || viewOnly) return
    offered.current = true
    if (!guide.open && !isGuideDismissed(guideKey)) guide.start()
  }, [canCreate, guide, guideKey, isEmpty])

  const { searchState, sortState, setSearchState, ...restState } =
    useDataTableState({ storageKey: STORAGE_KEY })

  const statusLabels = {
    archived: t`Archived`,
    attention: t`Needs attention`,
    draft: t`Draft`,
    live: t`Live`,
    unpublished: t`Unpublished changes`,
  }
  const typeLabels = { custom: t`Custom`, ezofis: t`EZOFIS` }

  const all = useMemo(() => list.data ?? [], [list.data])
  const present = useMemo(() => columnsWithData(all), [all])

  const filtered = useMemo(
    () =>
      sortAgents(
        filterAgents(all, activeFilters, searchState?.value ?? ''),
        sortState.map(({ desc, id }) => ({ desc, id })),
      ),
    [activeFilters, all, searchState?.value, sortState],
  )
  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  )

  // Workflow copies are not in the list itself: each one is shown under its shared agent, named after its workflow.
  const copiesOf = useWorkflowCopiesOf(pageRows.map((a) => a.slug))

  // One row per agent, then its workflow copies. Keys match the column ids; `id` is the slug.
  const rows = useMemo(
    () =>
      pageRows.flatMap((a) => [
        {
          _agent: a,
          _copy: null,
          description: a.purpose,
          id: a.slug,
          lastRun: a.lastRunAt ?? '',
          name: a.name,
          owner: a.owner ?? '',
          reviewRate: a.reviewRate ?? '',
          status: statusLabels[agentDisplayStatus(a)],
          version: a.latestVersion ?? '',
        },
        ...(copiesOf.get(a.slug) ?? []).map((c) => {
          const workflow = c.workflowName
          return {
            _agent: a,
            _copy: c,
            description: '',
            id: c.copy.copySlug,
            lastRun: '',
            name: workflow ? t`${workflow}'s version` : c.copy.copyName,
            owner: a.owner ?? '',
            reviewRate: '',
            status: c.copy.copyLiveVersion ? t`Live` : t`Draft`,
            version: c.copy.copyLiveVersion ?? '',
          }
        }),
      ]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pageRows, copiesOf, t],
  )

  const open = (slug: string, tab: string) =>
    navigate({ params: { slug, tab }, to: '/agents/$slug/$tab' })

  const columns: Column[] = useMemo(() => {
    const cols: (Column | false)[] = [
      {
        id: 'name',
        label: t`Name`,
        size: 210,
        exportValue: (row) => row.name,
        renderCell: (row) => {
          const a = row._agent
          if (row._copy)
            return (
              <span
                className='flex flex-wrap items-center gap-2 pl-4'
                data-testid='agent-list-copy'
              >
                <span className='text-gray-9'>↳</span>
                <span
                  className='cursor-pointer font-medium hover:text-gray-13 hover:underline'
                  onClick={() => open(row.id, 'overview')}
                >
                  {row.name}
                </span>
                <Badge color='blue' label={t`Workflow copy`} />
              </span>
            )
          return (
            <span className='flex flex-wrap items-center gap-2'>
              <span
                className='cursor-pointer font-medium hover:text-gray-13 hover:underline'
                onClick={() => open(a.slug, 'overview')}
              >
                {a.name}
              </span>
              <Badge
                color={agentType(a) === 'ezofis' ? 'violet' : 'blue'}
                label={typeLabels[agentType(a)]}
              />
            </span>
          )
        },
      },
      {
        id: 'status',
        label: t`Status`,
        size: 150,
        exportValue: (row) => row.status,
        renderCell: (row) => (
          <Badge
            label={row.status}
            color={
              row._copy
                ? row._copy.copy.copyLiveVersion
                  ? 'green'
                  : 'gray'
                : displayStatusColor[agentDisplayStatus(row._agent)]
            }
          />
        ),
      },
      present.version && {
        id: 'version',
        label: t`Version`,
        size: 120,
        exportValue: (row) => (row.version ? `v${row.version}` : ''),
        renderCell: (row) =>
          row._copy ? (
            <CopyVersion listed={row._copy} />
          ) : row.version ? (
            `v${row.version}`
          ) : (
            '—'
          ),
      },
      present.description && {
        id: 'description',
        label: t`Description`,
        size: 200,
        exportValue: (row) => row.description,
        renderCell: (row) => (
          <span className='text-gray-10'>{row.description || '—'}</span>
        ),
      },
      present.reviewRate && {
        id: 'reviewRate',
        label: t`Review rate`,
        size: 140,
        exportValue: (row) =>
          row._copy ? '' : (formatReviewRate(row._agent.reviewRate) ?? ''),
        renderCell: (row) => (
          <span
            title={t`Share of runs a person had to look at`}
            className={cn(
              row._agent.needsAttention && 'font-semibold text-red-11',
            )}
          >
            {row._copy ? '—' : (formatReviewRate(row._agent.reviewRate) ?? '—')}
          </span>
        ),
      },
      present.lastRun && {
        id: 'lastRun',
        label: t`Last run`,
        size: 140,
        exportValue: (row) =>
          row.lastRun ? formatDatetime(row.lastRun as string) : '',
        renderCell: (row) =>
          row.lastRun ? formatDatetime(row.lastRun as string) : '—',
      },
      present.owner && {
        id: 'owner',
        label: t`Owner`,
        size: 120,
        exportValue: (row) => row.owner,
        renderCell: (row) => row.owner || '—',
      },
      {
        className: 'py-1 pl-5 last:pr-2',
        enableSorting: false,
        hideHeader: true,
        id: 'actions',
        isDisplayColumn: true,
        label: t`Actions`,
        showMenu: false,
        size: 130,
        renderCell: (row) => (
          <div className='flex items-center justify-end'>
            <div className='inline-flex h-7 items-center overflow-hidden rounded-md border border-gray-6'>
              <button
                data-view-only={viewOnly || undefined}
                disabled={viewOnly}
                type='button'
                className={cn(
                  'inline-flex h-full items-center gap-1.5 border-r border-gray-6 px-2.5 text-13 font-medium whitespace-nowrap text-primary-11 transition-colors hover:bg-primary-4 hover:text-primary-12 active:scale-95',
                  viewOnly &&
                    'cursor-not-allowed opacity-50 hover:bg-transparent hover:text-primary-11 active:scale-100',
                )}
                onClick={() => open(row.id, 'try')}
              >
                <Icon className='size-4' name='lucide:play' />
                {t`Try it`}
              </button>
              <Menu
                position='bottom-end'
                width={170}
                target={
                  <IconButton
                    ariaLabel={t`More actions`}
                    className='shrink-0 rounded-none'
                    color='gray'
                    icon='lucide:more-vertical'
                    size='sm'
                    variant='ghost'
                  />
                }
              >
                <MenuItem
                  icon='lucide:layout-dashboard'
                  label={t`Overview`}
                  onClick={() => open(row.id, 'overview')}
                />
                <MenuItem
                  icon='lucide:clipboard-check'
                  label={t`Evaluation`}
                  onClick={() => open(row.id, 'evaluation')}
                />
                <MenuItem
                  data-view-only={viewOnly || undefined}
                  disabled={viewOnly}
                  icon='lucide:rocket'
                  label={t`Use it`}
                  onClick={() => open(row.id, 'use')}
                />
              </Menu>
            </div>
          </div>
        ),
      },
    ]
    return cols.filter((c): c is Column => Boolean(c))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [present, t, viewOnly])

  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows: [
      {
        groupCount: rows.length,
        groupId: 'all',
        groupKey: '',
        groupValue: '',
        items: rows,
      },
    ] as unknown as ItemGroup[],
    state: { ...restState, searchState, sortState, setSearchState },
  })

  const onTemplatesTab =
    useModuleTabsTopbarStore((state) => state.tabs?.value) === 'templates'
  const header = (
    <div className='flex flex-wrap items-start justify-between gap-3'>
      <Title
        description={t`Build, test and publish agents that your workflows can use.`}
        level={1}
        title={t`Agents`}
      />
      {visible &&
        (can('create') ? (
          <div className='flex flex-wrap gap-2'>
            {!guide.open && (
              <Button
                color='gray'
                data-view-only={viewOnly || undefined}
                disabled={viewOnly}
                icon='lucide:map'
                label={t`Guided first agent`}
                variant='outline'
                onClick={startGuide}
              />
            )}
            <Button
              data-view-only={viewOnly || undefined}
              disabled={viewOnly}
              icon='lucide:plus'
              label={t`New agent`}
              onClick={() => navigate({ to: '/agents/new' })}
            />
          </div>
        ) : (
          <Badge color='gray' label={t`View only`} />
        ))}
    </div>
  )

  if (moduleLoading) {
    return (
      <div className='space-y-3 p-6'>
        <Skeleton className='h-8 w-48' />
        <Skeleton className='h-40' />
      </div>
    )
  }

  if (!visible) {
    return (
      <div className='p-6'>
        {onTemplatesTab ? null : header}
        <div className='mt-10 flex justify-center'>
          <EmptyState
            description={t`Ask your account administrator or EZOFIS support to turn it on.`}
            icon='lucide:bot'
            title={t`Agents are not enabled for your account`}
          />
        </div>
      </div>
    )
  }

  // Nothing to filter yet: loading, failed, or no agents at all.
  if (!list.data || list.data.length === 0) {
    return (
      <div
        className={
          onTemplatesTab
            ? 'flex h-full min-h-0 flex-col bg-surface-muted/50 p-4'
            : 'space-y-4 p-6'
        }
      >
        {onTemplatesTab ? null : header}
        <ModuleTemplatesView
          agentsCanCreate={canCreate && !viewOnly}
          module='agents'
        >
          {list.isLoading && (
            <div aria-busy='true' className='space-y-2'>
              <Skeleton className='h-10' />
              <Skeleton className='h-10' />
              <Skeleton className='h-10' />
            </div>
          )}

          {list.isError && (
            <div className='space-y-2'>
              <Alert
                text={t`We could not load your agents. Nothing was changed. Check your connection and try again.`}
                variant='red'
              />
              <Button
                color='gray'
                label={t`Try again`}
                size='sm'
                variant='outline'
                onClick={() => list.refetch()}
              />
            </div>
          )}

          {list.data && list.data.length === 0 && (
            <div className='flex justify-center py-10'>
              <EmptyState
                icon='lucide:bot'
                primaryActionDisabled={viewOnly}
                secondaryActionDisabled={viewOnly}
                title={t`No agents yet`}
                description={
                  can('create')
                    ? t`An agent reads a request, follows your instructions and rules, and gives a result your workflow can use. Start from a ready-made template, or let the guide take you through your first agent step by step.`
                    : t`An agent reads a request, follows your instructions and rules, and gives a result your workflow can use. Nobody in your account has made one yet. Ask an administrator if you need one.`
                }
                primaryActionLabel={
                  can('create') ? t`Start from a template` : undefined
                }
                secondaryActionLabel={
                  can('create') && !guide.open
                    ? t`Guide me through my first agent`
                    : undefined
                }
                onPrimaryAction={() =>
                  navigate({
                    params: { mode: 'template' },
                    to: '/agents/new/$mode',
                  })
                }
                onSecondaryAction={startGuide}
              />
            </div>
          )}
        </ModuleTemplatesView>
      </div>
    )
  }

  const names = [...new Set(all.map((a) => a.name))]
  const owners = [...new Set(all.flatMap((a) => (a.owner ? [a.owner] : [])))]

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <div className='flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-muted/50 p-4'>
        <ModuleTemplatesView
          agentsCanCreate={canCreate && !viewOnly}
          module='agents'
        >
          <CustomFilter
            activeFilters={activeFilters}
            customSearchComponent={<TableSearch table={table} />}
            searchPlaceholder={t`Search agents...`}
            searchQuery=''
            actionButtons={[
              {
                color: 'gray',
                disabled: list.isFetching,
                icon: 'tabler:refresh',
                id: 'refresh',
                isIconButton: true,
                tooltip: t`Refresh`,
                variant: 'outline',
                onClick: () => list.refetch(),
              },
            ]}
            filters={[
              {
                id: 'name',
                label: t`Name`,
                options: names.map((n) => ({ label: n, value: n })),
                searchable: true,
                searchPlaceholder: t`Search name...`,
              },
              {
                id: 'status',
                label: t`Status`,
                options: (
                  [
                    'live',
                    'unpublished',
                    'draft',
                    'attention',
                    'archived',
                  ] as const
                ).map((s) => ({ label: statusLabels[s], value: s })),
              },
              {
                id: 'type',
                label: t`Type`,
                options: [
                  { label: typeLabels.ezofis, value: 'ezofis' },
                  { label: typeLabels.custom, value: 'custom' },
                ],
              },
            ]}
            moreFilters={[
              ...(owners.length > 0
                ? [
                    {
                      id: 'owner',
                      label: t`Owner`,
                      options: owners.map((o) => ({ label: o, value: o })),
                    },
                  ]
                : []),
              ...(present.lastRun
                ? [{ dataType: 'date', id: 'lastRun', label: t`Last run` }]
                : []),
            ]}
            showReset={
              Object.keys(activeFilters).some((k) => activeFilters[k]) ||
              !!searchState?.value
            }
            trailingActions={
              <div className='flex items-center gap-2'>
                <TableExport table={table} />
                {can('create') ? (
                  <>
                    {!guide.open && (
                      <IconButton
                        ariaLabel={t`Guided first agent`}
                        color='gray'
                        data-view-only={viewOnly || undefined}
                        disabled={viewOnly}
                        icon='lucide:map'
                        tooltip={t`Guided first agent`}
                        variant='outline'
                        onClick={startGuide}
                      />
                    )}
                    <Button
                      color='primary'
                      data-view-only={viewOnly || undefined}
                      disabled={viewOnly}
                      icon='lucide:plus'
                      label={t`New Agent`}
                      onClick={() => navigate({ to: '/agents/new' })}
                    />
                  </>
                ) : (
                  <Badge color='gray' label={t`View only`} />
                )}
              </div>
            }
            onFilterChange={(id, value) => {
              setActiveFilters((prev) => ({ ...prev, [id]: value }))
              setPage(1)
            }}
            onReset={() => {
              setActiveFilters({})
              setSearchState({ id: '', value: '' })
              setPage(1)
            }}
            onSearchChange={() => {}}
          />
          <div className='mt-4 flex min-h-0 flex-1 flex-col'>
            <div className='min-h-0 flex-1 overflow-hidden'>
              <DataTable
                emptyDescription={t`No agents match these filters.`}
                emptyIcon='lucide:bot'
                emptyTitle={t`No agents found`}
                hideActionBar={true}
                hideExport={true}
                hideFilters={true}
                hideGrouping={true}
                hideGroupItemCountOnHover={true}
                hideReload={true}
                hideSearch={true}
                isReLoading={list.isFetching}
                isSticky={true}
                pageSize={pageSize}
                stickyHeader={true}
                table={table}
                onReload={() => list.refetch()}
              />
            </div>
            <Pagination
              className='mt-4 shrink-0'
              itemLabel={t`Agents`}
              page={page}
              pageSize={pageSize}
              showPageNumbers={false}
              totalItems={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </div>
        </ModuleTemplatesView>
      </div>
    </div>
  )
}

AgentsListPage.displayName = 'AgentsListPage'
export default AgentsListPage

/** A copy's version: its own live version, the shared version it is based on, and whether the shared agent has moved on. */
function CopyVersion({ listed }: { listed: ListedCopy }) {
  const { t } = useLingui()
  const own = listed.copy.copyLiveVersion
  const based = listed.copy.basedOnVersion
  const latest = listed.copy.sharedLiveVersion
  return (
    <span className='flex flex-col text-12'>
      <span>{own ? t`v${own} · from v${based}` : t`from v${based}`}</span>
      {listed.copy.updateAvailable && latest ? (
        <span className='text-orange-11'>{t`update available (v${latest})`}</span>
      ) : null}
    </span>
  )
}

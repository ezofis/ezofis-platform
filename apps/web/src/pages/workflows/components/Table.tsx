import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import type { RowSize } from '@/components/base/data-table/types'
import {
  mapWorkflowBrowseItem,
  type WorkflowBrowseFilter,
  type WorkflowBrowsePayload,
} from '@/api/v6/workflows'
import workflowsApiV6 from '@/api/v6/workflows'
import { slaOverviewQueryOptions } from '@/api/v6/workflowSla'
import { getWorkflowListQueryOptions } from '@/api/workflow/queries'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import TableColumns from '@/components/base/data-table/actions/TableColumns'
import TableRows from '@/components/base/data-table/actions/TableRows'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
import TableSort from '@/components/base/data-table/actions/TableSort'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import useAskAiActionStore from '@/components/common/ask-ai/stores/useAskAiActionStore'
import CustomFilter from '@/components/common/CustomFilter'
import FormStatusBadge from '@/components/common/FormStatusBadge'
import PushToAppMenuItem from '@/features/sandbox/PushToAppMenuItem'
import authUserStore from '@/stores/authUserStore'
import { formatDatetime } from '@/utils/dayjs'
import {
  matchesCategoryFilterValue,
  matchesDateRangeValue,
  parseFilterValues,
} from '@/utils/filterUtils'
import { listAgentWorkflows } from '@/api/v6/agentActivity'
import { listEmailIntakeMailboxes } from '@/api/v6/emailIntake'
import { isAdminRole } from '@/utils/sessionPermissions'
import EmailActivityReport from './settings/EmailActivityReport'
import WorkflowSlaReportModal from './WorkflowSlaReportModal'

/** Workflow ids compare without dashes or case. */
const idKey = (id: unknown) =>
  String(id ?? '')
    .replace(/-/g, '')
    .toLowerCase()

interface TableProps {
  /** Starts the guided Accounts Payable setup; set only while it has not been run in this workspace. */
  onApSetup?: () => void
  onCreate?: () => void
}

const Table = ({ onApSetup, onCreate }: TableProps) => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const session = authUserStore((state) => state.session)
  const loggedInUser = session?.firstName
    ? `${session.firstName} ${session.lastName || ''}`.trim()
    : session?.email || '-'
  const [deletingWorkflow, setDeletingWorkflow] = useState<any | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [slaWorkflow, setSlaWorkflow] = useState<{
    id: string
    name: string
  } | null>(null)
  // Mail Activity Report (admins): an icon on workflows that have a connected mailbox.
  const isAdmin = isAdminRole(session?.role)
  const [mailWorkflow, setMailWorkflow] = useState<{
    id: string
    name: string
  } | null>(null)
  const { data: intakeMailboxes } = useQuery({
    enabled: isAdmin,
    queryFn: () => listEmailIntakeMailboxes(),
    queryKey: ['email-intake', 'mailboxes', 'all'],
    staleTime: 60 * 1000,
  })
  const { data: agentWorkflows } = useQuery({
    enabled: isAdmin,
    queryFn: listAgentWorkflows,
    queryKey: ['agent-activity', 'workflows'],
    staleTime: 60 * 1000,
  })
  const emailWorkflowIds = useMemo(
    () => new Set((intakeMailboxes ?? []).map((box) => idKey(box.workflowId))),
    [intakeMailboxes],
  )
  /** Agents with runs, per workflow: each one gets its own tab (with Email). */
  const agentsByWorkflow = useMemo(
    () =>
      new Map(
        (agentWorkflows ?? [])
          .map(
            (row) =>
              [
                idKey(row.workflowId),
                [
                  ...new Set(
                    row.agents.map((agent) => agent.agentName).filter(Boolean),
                  ),
                ],
              ] as [string, string[]],
          )
          .filter(([, agents]) => agents.length > 0),
      ),
    [agentWorkflows],
  )
  const mailWorkflowIds = useMemo(
    () => new Set([...emailWorkflowIds, ...agentsByWorkflow.keys()]),
    [agentsByWorkflow, emailWorkflowIds],
  )
  const showMailIcons = isAdmin && mailWorkflowIds.size > 0
  const { data: slaOverview } = useQuery(slaOverviewQueryOptions())
  const slaWorkflowIds = useMemo(
    () => new Set((slaOverview ?? []).map((row) => row.workflowId)),
    [slaOverview],
  )

  const columns: Column[] = useMemo(
    () => [
      // Icon column (no header): View SLA and, for admins, View Mail Activity, side by side.
      ...(slaWorkflowIds.size > 0 || showMailIcons
        ? [
            {
              className: 'p-1 first:pl-3',
              enableSorting: false,
              hideHeader: true,
              id: 'sla',
              isDisplayColumn: true,
              label: t`SLA`,
              showMenu: false,
              size: slaWorkflowIds.size > 0 && showMailIcons ? 84 : 52,
              renderCell: (row: Record<string, unknown>) => (
                <div className='flex items-center justify-center gap-1'>
                  {slaWorkflowIds.has(String(row.id)) ? (
                    <IconButton
                      aria-label={t`View SLA`}
                      className='text-accent-primary focus:outline-none'
                      color='gray'
                      icon='lucide:timer'
                      size='sm'
                      tooltip={t`View SLA`}
                      variant='ghost'
                      onClick={(e) => {
                        e.stopPropagation()
                        setSlaWorkflow({
                          id: String(row.id),
                          name: String(row.name),
                        })
                      }}
                    />
                  ) : showMailIcons && slaWorkflowIds.size > 0 ? (
                    <span className='size-7 shrink-0' />
                  ) : null}
                  {showMailIcons && mailWorkflowIds.has(idKey(row.id)) ? (
                    <IconButton
                      aria-label={t`View Agent Activity`}
                      className='text-accent-primary focus:outline-none'
                      color='gray'
                      icon='fluent:bot-sparkle-24-regular'
                      size='sm'
                      tooltip={t`View Agent Activity`}
                      variant='ghost'
                      onClick={(e) => {
                        e.stopPropagation()
                        setMailWorkflow({
                          id: String(row.id),
                          name: String(row.name),
                        })
                      }}
                    />
                  ) : showMailIcons ? (
                    <span className='size-7 shrink-0' />
                  ) : null}
                </div>
              ),
            } satisfies Column,
          ]
        : []),
      {
        id: 'name',
        label: t`Name`,
        size: 200,
        renderCell: (row) => (
          <div className='flex min-w-0 items-center'>
            <span
              className='min-w-0 cursor-pointer truncate font-medium transition-colors hover:text-gray-13 hover:underline'
              title={String(row.name)}
              onClick={() =>
                navigate({
                  params: { workflowId: String((row as any).id) },
                  to: '/workflow-builder/$workflowId',
                })
              }
            >
              {String(row.name)}
            </span>
          </div>
        ),
      },
      {
        id: 'flowstatus',
        label: t`Status`,
        size: 140,
        renderCell: (row) => (
          <FormStatusBadge
            status={
              (row.flowstatus ??
                row.flowStatus ??
                row.status ??
                row.publishOption) as any
            }
          />
        ),
      },
      {
        id: 'description',
        label: t`Description`,
        size: 240,
        renderCell: (row) => String(row.description || '-'),
      },
      {
        id: 'createdBy',
        label: t`Created By`,
        size: 140,
        renderCell: (row: any) => String(row.createdByName || loggedInUser),
      },
      {
        id: 'createdAt',
        label: t`Created At`,
        size: 180,
        renderCell: (row: any) =>
          formatDatetime(row.createdAt as string, 'datetime'),
      },
      {
        id: 'modifiedBy',
        label: t`Modified By`,
        size: 140,
        renderCell: (row: any) =>
          String(row.modifiedByName || row.createdByName || loggedInUser),
      },
      {
        id: 'modifiedAt',
        label: t`Modified At`,
        size: 180,
        renderCell: (row: any) =>
          formatDatetime(
            row.modifiedAt || (row.createdAt as string),
            'datetime',
          ),
      },
      {
        className: 'p-1',
        enableSorting: false,
        hideHeader: true,
        id: 'actions',
        isDisplayColumn: true,
        label: t`Actions`,
        showMenu: false,
        size: 40,
        renderCell: (row) => (
          <div className='flex items-center justify-center'>
            <Menu
              position='bottom-end'
              width={160}
              target={
                <IconButton
                  color='gray'
                  icon='lucide:more-vertical'
                  variant='ghost'
                />
              }
            >
              <MenuItem
                icon='lucide:edit'
                label={t`Edit`}
                onClick={() => {
                  const workflow = row as unknown as any
                  navigate({
                    params: { workflowId: workflow.id.toString() },
                    to: '/workflow-builder/$workflowId',
                  })
                }}
              />
              <PushToAppMenuItem
                id={String((row as unknown as { id: string }).id)}
                kind='workflow'
                name={String((row as unknown as { name?: string }).name ?? '')}
              />
              <MenuItem
                icon='lucide:trash-2'
                iconClass='text-red-11'
                label={t`Delete`}
                onClick={() => setDeletingWorkflow(row)}
              />
            </Menu>
          </div>
        ),
      },
    ],
    [
      loggedInUser,
      mailWorkflowIds,
      showMailIcons,
      navigate,
      setDeletingWorkflow,
      slaWorkflowIds,
      t,
    ],
  )

  const initialVisibilityState = {
    createdAt: true,
    createdBy: true,
    description: true,
  }

  const SESSION_KEY = 'ezofis_workflow_table_state'

  function getStoredState() {
    try {
      const stored = sessionStorage.getItem(SESSION_KEY)
      return stored ? JSON.parse(stored) : null
    } catch {
      return null
    }
  }

  const storedState = useMemo(() => getStoredState(), [])

  const {
    expandState,
    groupState,
    searchState,
    sortState,
    setSearchState,
    ...rest
  } = useDataTableState({
    initialVisibilityState,
    storageKey: SESSION_KEY,
  })
  const [page, setPage] = useState(storedState?.page ?? 1)
  const [pageSize, setPageSize] = useState(storedState?.pageSize ?? 100)
  const [rowSize, setRowSize] = useState<RowSize>('default')
  const [activeFilters, setActiveFiltersState] = useState<
    Record<string, string>
  >(storedState?.activeFilters ?? {})
  const filtersEphemeralRef = useRef(false)

  const setActiveFilters = useCallback(
    (
      next:
        | Record<string, string>
        | ((prev: Record<string, string>) => Record<string, string>),
      options?: { fromAskAi?: boolean },
    ) => {
      filtersEphemeralRef.current = Boolean(options?.fromAskAi)
      setActiveFiltersState(next)
    },
    [],
  )

  useEffect(() => {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ activeFilters, page, pageSize }),
      )
    } catch {
      // ignore
    }
  }, [page, pageSize, activeFilters])

  // Chatbot-applied filters must not stick after leaving Workflows.
  useEffect(() => {
    return () => {
      if (!filtersEphemeralRef.current) return
      try {
        const raw = sessionStorage.getItem(SESSION_KEY)
        const stored = raw ? JSON.parse(raw) : {}
        sessionStorage.setItem(
          SESSION_KEY,
          JSON.stringify({
            ...stored,
            activeFilters: {},
          }),
        )
      } catch {
        // ignore
      }
    }
  }, [])

  const pendingAskAiAction = useAskAiActionStore((state) => state.pending)
  const setPageContext = useAskAiActionStore((state) => state.setPageContext)
  const clearPending = useAskAiActionStore((state) => state.clearPending)

  useEffect(() => {
    setPageContext({
      actionFrom: 'Workflow',
      specificId: '',
    })
    return () => {
      const latest = useAskAiActionStore.getState().pageContext
      if (latest?.actionFrom === 'Workflow') {
        useAskAiActionStore.getState().clearContext()
      }
    }
  }, [setPageContext])

  useEffect(() => {
    if (!pendingAskAiAction || pendingAskAiAction.target !== 'Workflow') return
    setActiveFilters(pendingAskAiAction.filters || {}, {
      fromAskAi: Boolean(pendingAskAiAction.ephemeral),
    })
    setPage(1)
    clearPending()
  }, [clearPending, pendingAskAiAction, setActiveFilters])

  const payload = useMemo((): WorkflowBrowsePayload => {
    const sortColumn = sortState?.[0]?.id
    const sortCriteria =
      sortColumn && sortColumn !== 'flowstatus' ? sortColumn : 'name'

    const filters: WorkflowBrowseFilter[] = []

    Object.entries(activeFilters).forEach(([key, value]) => {
      if (value) {
        if (key === 'createdAt' || key === 'modifiedAt') {
          // Handled locally in filteredWorkflows
          return
        }
        let condition = 'CONTAINS'
        if (['createdBy', 'modifiedBy', 'flowStatus'].includes(key)) {
          condition = 'IS_EQUALS_TO'
        }
        parseFilterValues(value).forEach((v) => {
          filters.push({
            condition,
            criteria: key,
            value: v,
          })
        })
      }
    })

    return {
      currentPage: page,
      filterBy:
        filters.length > 0
          ? [
              {
                filters,
                groupCondition: '',
              },
            ]
          : [],
      groupBy: '',
      hasReport: true,
      hasSecurity: true,
      itemsPerPage: pageSize,
      mode: 'BROWSE',
      sortBy: {
        criteria: sortCriteria,
        order: sortState?.[0]?.desc ? 'DESC' : 'ASC',
      },
    }
  }, [page, pageSize, sortState, activeFilters])

  const { data, isFetching, isPending, isRefetching, refetch } = useQuery(
    getWorkflowListQueryOptions(payload),
  )

  const workflows = useMemo(() => {
    if (!data?.data?.length) return []

    const items = data.data.flatMap((cluster) =>
      (cluster.value ?? []).map((item) =>
        mapWorkflowBrowseItem(item, cluster.key),
      ),
    )

    if (items.length === 0) return []

    return [
      {
        groupCount: items.length,
        groupId: 'all',
        groupKey: '',
        groupValue: '',
        items,
      },
    ]
  }, [data])

  const createdByOptions = useMemo(() => {
    const unique = new Map<string, string>()
    workflows.forEach((group: any) => {
      group.items.forEach((w: any) => {
        if (w.createdBy)
          unique.set(w.createdBy, w.createdByName || loggedInUser)
      })
    })
    return Array.from(unique.entries()).map(([value, label]) => ({
      label,
      value,
    }))
  }, [workflows, loggedInUser])

  const nameOptions = useMemo(() => {
    const unique = new Set<string>()
    workflows.forEach((group: any) => {
      group.items.forEach((w: any) => {
        const name = String(w.name || '').trim()
        if (name) unique.add(name)
      })
    })
    return Array.from(unique)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ label: name, value: name }))
  }, [workflows])

  const modifiedByOptions = useMemo(() => {
    const unique = new Map<string, string>()
    workflows.forEach((group: any) => {
      group.items.forEach((w: any) => {
        if (w.modifiedBy)
          unique.set(
            w.modifiedBy,
            w.modifiedByName || w.createdByName || loggedInUser,
          )
      })
    })
    return Array.from(unique.entries()).map(([value, label]) => ({
      label,
      value,
    }))
  }, [workflows, loggedInUser])

  const filteredWorkflows = useMemo(() => {
    return workflows
      .map((group: any) => {
        const filteredItems = group.items.filter((w: any) => {
          let matches = true
          Object.entries(activeFilters).forEach(([key, value]) => {
            if (!value) return

            if (key === 'createdAt' || key === 'modifiedAt') {
              if (!matchesDateRangeValue(w[key], value)) matches = false
            } else if (key === 'flowStatus') {
              const rowStatus = w.flowStatus || w.flowstatus
              if (!matchesCategoryFilterValue(rowStatus, value)) matches = false
            } else if (key === 'name') {
              if (!matchesCategoryFilterValue(w.name, value, 'contains')) {
                matches = false
              }
            } else if (key === 'createdBy' || key === 'modifiedBy') {
              if (!matchesCategoryFilterValue(w[key], value)) matches = false
            } else if (!matchesCategoryFilterValue(w[key], value, 'contains')) {
              matches = false
            }
          })

          if (searchState?.value) {
            const query = searchState.value.toLowerCase()
            const searchCols = searchState.id
              ? [searchState.id]
              : Object.keys(w)
            const matchesSearch = searchCols.some((colKey) => {
              const val = w[colKey]
              return val != null && String(val).toLowerCase().includes(query)
            })
            if (!matchesSearch) matches = false
          }

          return matches
        })
        return {
          ...group,
          groupCount: filteredItems.length,
          items: filteredItems,
        }
      })
      .filter((group: any) => group.items.length > 0)
  }, [workflows, activeFilters, searchState])

  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows: filteredWorkflows,
    state: {
      expandState,
      groupState,
      searchState,
      sortState,
      setSearchState,
      ...rest,
    },
  })

  const deletingWorkflowName = String(deletingWorkflow?.name || '')

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <CustomFilter
        activeFilters={activeFilters}
        customSearchComponent={<TableSearch table={table as any} />}
        searchPlaceholder={t`Search workflows...`}
        searchQuery=''
        actionButtons={[
          ...(onApSetup
            ? [
                {
                  color: 'primary' as const,
                  icon: 'lucide:receipt-text',
                  id: 'ap-setup',
                  label: t`Set up AP automation`,
                  tooltip: t`Guided setup: the AP agent processes your invoices`,
                  variant: 'outline' as const,
                  onClick: onApSetup,
                },
              ]
            : []),
          {
            color: 'gray',
            disabled: isFetching,
            icon: 'tabler:refresh',
            id: 'refresh',
            isIconButton: true,
            tooltip: t`Refresh`,
            variant: 'outline',
            onClick: () => refetch(),
          },
        ]}
        addButton={
          onCreate
            ? {
                icon: 'lucide:plus',
                tooltip: t`New Workflow`,
                onClick: onCreate,
              }
            : undefined
        }
        filters={[
          {
            id: 'name',
            label: t`Name`,
            options: nameOptions,
            searchable: true,
            searchPlaceholder: t`Search name...`,
          },
          {
            id: 'flowStatus',
            label: t`Status`,
            options: [
              { label: t`Published`, value: 'PUBLISHED' },
              { label: t`Draft`, value: 'DRAFT' },
            ],
          },
        ]}
        moreFilters={[
          {
            id: 'createdBy',
            label: t`Created By`,
            options: createdByOptions,
          },
          {
            id: 'modifiedBy',
            label: t`Modified By`,
            options: modifiedByOptions,
          },
          {
            dataType: 'date',
            id: 'createdAt',
            label: t`Created Date`,
          },
          {
            dataType: 'date',
            id: 'modifiedAt',
            label: t`Modified Date`,
          },
        ]}
        showReset={
          Object.keys(activeFilters).some((k) => activeFilters[k]) ||
          !!searchState?.value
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
      <div className='mt-2 min-h-0 flex-1 overflow-hidden'>
        <DataTable
          emptyPage='workflows'
          hideActionBar={true}
          hideExport={true}
          hideFilters={true}
          hideGrouping={true}
          hideReload={true}
          hideSearch={true}
          isLoading={isPending}
          isReLoading={isFetching || isRefetching}
          pageSize={pageSize}
          rowSize={rowSize}
          stickyHeader={true}
          table={table}
          hideGroupItemCountOnHover
          onEmptyPrimaryAction={onCreate}
          onReload={refetch}
          onRowSizeChange={setRowSize}
        />
      </div>
      <Pagination
        className='mt-4 shrink-0'
        itemLabel={t`Workflows`}
        page={page}
        pageSize={pageSize}
        showPageNumbers={false}
        totalItems={data?.meta?.totalItems || 0}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
      <WorkflowSlaReportModal
        opened={Boolean(slaWorkflow)}
        workflowId={slaWorkflow?.id ?? null}
        workflowName={slaWorkflow?.name}
        onClose={() => setSlaWorkflow(null)}
      />
      {mailWorkflow ? (
        <EmailActivityReport
          agents={agentsByWorkflow.get(idKey(mailWorkflow.id)) ?? []}
          hasEmail={emailWorkflowIds.has(idKey(mailWorkflow.id))}
          opened
          workflowId={mailWorkflow.id}
          workflowName={mailWorkflow.name}
          onClose={() => setMailWorkflow(null)}
        />
      ) : null}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`Are you sure you want to delete "${deletingWorkflowName}"? This action is permanent and cannot be undone.`}
        isConfirming={isDeleting}
        opened={Boolean(deletingWorkflow)}
        title={t`Delete Workflow`}
        variant='danger'
        onCancel={() => {
          if (!isDeleting) setDeletingWorkflow(null)
        }}
        onConfirm={async () => {
          if (!deletingWorkflow) return
          setIsDeleting(true)
          const { error } = await workflowsApiV6.deleteWorkflow(
            String(deletingWorkflow.id),
          )
          setIsDeleting(false)
          setDeletingWorkflow(null)
          if (error) {
            showToast({
              message:
                typeof error === 'string' && error
                  ? error
                  : t`Failed to delete workflow`,
              variant: 'error',
            })
          } else {
            showToast({
              message: t`Workflow deleted successfully`,
              variant: 'success',
            })
            void refetch()
          }
        }}
      />
    </div>
  )
}

Table.displayName = 'Table'
export default Table

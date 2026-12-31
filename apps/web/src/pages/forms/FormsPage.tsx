import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import type { Form } from '@/types/form'
import formApi from '@/api/form/form'
import { getFormsListQueryOptions } from '@/api/form/queries'
import { sharedFormIdsQueryOptions } from '@/api/v6/formLink'
import {
  type SlaFormUsage,
  slaFormUsageQueryOptions,
} from '@/api/v6/workflowSla'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import TableExport from '@/components/base/data-table/actions/TableExport'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import showToast from '@/components/base/toast/showToast'
import CustomFilter from '@/components/common/CustomFilter'
import FormStatusBadge from '@/components/common/FormStatusBadge'
import NewBuilderMenu from '@/components/common/NewBuilderMenu'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import PushToAppMenuItem from '@/features/sandbox/PushToAppMenuItem'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import { isBuiltInDocumentApproval } from '@/pages/dashboard/workflows/document-approval/isBuiltInDocumentApproval'
import {
  type FormType,
  useFormStore,
} from '@/pages/form-builder/store/formStore'
import useSettingsOriginBreadcrumbs from '@/pages/settings/hooks/useSettingsOriginBreadcrumbs'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import {
  matchesCategoryFilterValue,
  matchesDateRangeValue,
  parseFilterValues,
} from '@/utils/filterUtils'
import AiFormBuilder from './components/AiFormBuilder'
import SlaUsageDialog from './components/SlaUsageDialog'
import Table from './components/Table'
import { getFormRowAccess } from './utils/formAccess'
import { isSlaForm } from './utils/slaForm'

// Extra forms keep their values on the request, like workflow forms: they have an
// entries page only for what came through the form's shared link.
const isWorkflowForm = (item: any) =>
  ['EXTRA', 'WORKFLOW'].includes(
    String(item?._json?.settings?.general?.type || item?.type || '')
      .trim()
      .toUpperCase(),
  )

const isFormDraft = (item: any) => {
  const rawStatus =
    item?._json?.settings?.publish?.publishOption ||
    item?.publishOption ||
    item?.status
  const str = String(rawStatus || '').toUpperCase()
  return !(str === 'PUBLISHED' || rawStatus === 1 || rawStatus === '1')
}

const mapItem = (item: any) => ({
  ...item,
  _json:
    typeof item.formJson === 'string'
      ? JSON.parse(item.formJson)
      : item.formJson,
  id: String(
    item.uid || item.id || Math.random().toString(36).substring(2, 11),
  ),
})

const findDeepData = (obj: any): any[] | null => {
  if (Array.isArray(obj)) return obj
  if (!obj || typeof obj !== 'object') return null
  if (obj.data) {
    const results = findDeepData(obj.data)
    if (results) return results
  }
  if (obj.value) {
    const results = findDeepData(obj.value)
    if (results) return results
  }
  for (const key in obj) {
    if (key !== 'data' && key !== 'value' && typeof obj[key] === 'object') {
      const results = findDeepData(obj[key])
      if (results) return results
    }
  }
  return null
}

const SESSION_KEY = 'ezofis_forms_table_state'

function getStoredState() {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY)
    return stored ? JSON.parse(stored) : null
  } catch {
    return null
  }
}

const FormsPage = () => {
  const { t } = useLingui()
  // Trial ended: view only, so New Form shows disabled.
  const viewOnly = useIsViewOnly()
  const navigate = useNavigate()
  useSettingsOriginBreadcrumbs(t`Forms`)
  const queryClient = useQueryClient()
  const storedState = useMemo(() => getStoredState(), [])
  const [page, setPage] = useState(storedState?.page ?? 1)
  const [pageSize, setPageSize] = useState(
    storedState?.pageSize ?? DEFAULT_PAGE_SIZE,
  )
  const [showAiBuilder, setShowAiBuilder] = useState(
    storedState?.showAiBuilder ?? false,
  )
  const [deletingForm, setDeletingForm] = useState<any | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)

  const [activeFilters, setActiveFilters] = useState<Record<string, string>>(
    storedState?.activeFilters ?? {},
  )

  useEffect(() => {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({ activeFilters, page, pageSize, showAiBuilder }),
      )
    } catch {
      // ignore
    }
  }, [page, pageSize, activeFilters, showAiBuilder])
  const session = authUserStore((state) => state.session)
  const loggedInUser = session?.firstName
    ? `${session.firstName} ${session.lastName || ''}`.trim()
    : session?.email || '-'

  const initialVisibilityState = {
    createdAt: true,
    createdBy: true,
    description: true,
  }

  const {
    expandState,
    groupState,
    searchState,
    sortState,
    setExpandState,
    setSearchState,
    ...restState
  } = useDataTableState({
    initialVisibilityState,
    storageKey: SESSION_KEY,
  })

  const groupBy = ''

  const filterBy = useMemo(() => {
    const filters: { condition: string; criteria: string; value: string }[] = []

    Object.entries(activeFilters).forEach(([key, value]) => {
      if (value) {
        if (key === 'createdAt' || key === 'modifiedAt') {
          return // Handled locally
        }
        let condition = 'CONTAINS'
        if (['createdBy', 'modifiedBy'].includes(key)) {
          condition = 'IS_EQUALS_TO'
        }
        parseFilterValues(value).forEach((v) => {
          filters.push({
            condition,
            criteria: key === 'status' ? 'publishOption' : key,
            value: v,
          })
        })
      }
    })

    return filters.length > 0
      ? [
          {
            filters,
            groupCondition: '',
          },
        ]
      : []
  }, [activeFilters])

  const { data, isFetching, isPending, isRefetching, refetch } = useQuery(
    getFormsListQueryOptions(page, pageSize, groupBy, filterBy),
  )

  const { data: sharedFormIds } = useQuery(sharedFormIdsQueryOptions())
  const sharedForms = useMemo(
    () => new Set((sharedFormIds ?? []).map((id) => id.toLowerCase())),
    [sharedFormIds],
  )

  const { data: slaUsage = [] } = useQuery(slaFormUsageQueryOptions())
  const slaUsageByForm = useMemo(() => {
    const byForm = new Map<string, SlaFormUsage[]>()
    slaUsage.forEach((usage) => {
      byForm.set(usage.formId, [...(byForm.get(usage.formId) ?? []), usage])
    })
    return byForm
  }, [slaUsage])
  const [usageForm, setUsageForm] = useState<null | {
    id: string
    name: string
  }>(null)

  const columns: Column[] = useMemo(
    () => [
      {
        id: 'name',
        label: t`Name`,
        size: 200,
        renderCell: (row: any) => {
          const formName = String(
            row._json?.settings?.general?.name || row.name || t`Untitled Form`,
          )
          // Master forms: Editable Users and View Only users open the entries, not the builder.
          const { canEditForm } = getFormRowAccess(row)
          const opensEntries = isSlaForm(row) || !canEditForm
          if (opensEntries && !canEditForm && isFormDraft(row)) {
            // A draft has no entries yet, and these users can't edit the form.
            return <span className='font-medium'>{formName}</span>
          }

          const formKey = String(row.uid || row.id)
          const connected = isSlaForm(row)
            ? (slaUsageByForm.get(formKey)?.length ?? 0)
            : 0

          return (
            <div className='flex items-center gap-1.5'>
              <span
                className='cursor-pointer font-medium transition-colors hover:text-gray-13 hover:underline'
                onClick={() =>
                  navigate({
                    params: { formId: row.uid || row.id },
                    to: opensEntries
                      ? '/forms/$formId/entries'
                      : '/form-builder/$formId',
                  })
                }
              >
                {formName}
              </span>
              {connected > 0 && (
                <IconButton
                  ariaLabel={t`Connected workflows`}
                  color='primary'
                  icon='lucide:workflow'
                  size='xs'
                  tooltip={t`Connected workflows (${connected})`}
                  type='button'
                  variant='ghost'
                  onClick={(e) => {
                    e.stopPropagation()
                    setUsageForm({
                      id: formKey,
                      name: String(
                        row._json?.settings?.general?.name || row.name || '',
                      ),
                    })
                  }}
                />
              )}
            </div>
          )
        },
      },
      {
        id: 'status',
        label: t`Status`,
        size: 140,
        renderCell: (row: any) => (
          <FormStatusBadge
            status={
              (row._json?.settings?.publish?.publishOption ||
                row.publishOption) as Form['status']
            }
          />
        ),
      },
      {
        id: 'description',
        label: t`Description`,
        size: 240,
        renderCell: (row: any) => (
          <span className='text-gray-10'>
            {row._json?.settings?.general?.description ||
              row.description ||
              '-'}
          </span>
        ),
      },
      {
        id: 'createdBy',
        label: t`Created By`,
        size: 240,
        renderCell: (row: any) => String(row.createdByName || '-'),
      },
      {
        id: 'createdAt',
        label: t`Created At`,
        size: 200,
        renderCell: (row: any) =>
          formatDatetime(row.createdAt as string, 'datetime'),
      },
      {
        id: 'modifiedBy',
        label: t`Modified By`,
        size: 240,
        renderCell: (row: any) =>
          String(row.modifiedByName || row.createdByName || '-'),
      },
      {
        id: 'modifiedAt',
        label: t`Modified At`,
        size: 200,
        renderCell: (row: any) =>
          formatDatetime(
            row.modifiedAt || (row.createdAt as string),
            'datetime',
          ),
      },
      {
        className: 'py-1 pl-5 last:pr-2',
        enableSorting: false,
        hideHeader: true,
        id: 'actions',
        isDisplayColumn: true,
        label: t`Actions`,
        showMenu: false,
        size: 149,
        renderCell: (row: any) => {
          const isShared = sharedForms.has(
            String(row.uid || row.id).toLowerCase(),
          )
          const hasEntries =
            !isFormDraft(row) && (!isWorkflowForm(row) || isShared)
          // Master forms: only the creator and Coordinators can edit or delete the form.
          const { canEditForm } = getFormRowAccess(row)

          return (
            <div className='flex items-center justify-end'>
              <div
                className={
                  hasEntries
                    ? 'inline-flex h-7 items-center overflow-hidden rounded-md border border-gray-6'
                    : 'inline-flex items-center'
                }
              >
                {hasEntries && (
                  <button
                    type='button'
                    className={cn(
                      'inline-flex h-full items-center gap-1.5 px-2.5 text-13 font-medium whitespace-nowrap text-primary-11 transition-colors hover:bg-primary-4 hover:text-primary-12 active:scale-95',
                      canEditForm && 'border-r border-gray-6',
                    )}
                    onClick={() =>
                      navigate({
                        params: { formId: row.uid || row.id },
                        to: '/forms/$formId/entries',
                      })
                    }
                  >
                    <Icon className='size-4' name='lucide:layers' />
                    {t`Entries`}
                  </button>
                )}
                {canEditForm && (
                  <Menu
                    position='bottom-end'
                    width={160}
                    target={
                      <IconButton
                        className='shrink-0 rounded-none'
                        color='gray'
                        icon='lucide:more-vertical'
                        size='sm'
                        variant='ghost'
                      />
                    }
                  >
                    {!isSlaForm(row) && (
                      <MenuItem
                        icon='lucide:edit'
                        label={t`Edit`}
                        onClick={() =>
                          navigate({
                            params: { formId: row.uid || row.id },
                            to: '/form-builder/$formId',
                          })
                        }
                      />
                    )}
                    <PushToAppMenuItem
                      id={String(row.id)}
                      kind='form'
                      name={String(row.name ?? '')}
                    />
                    <MenuItem
                      icon='lucide:trash-2'
                      iconClass='text-red-11'
                      label={t`Delete`}
                      onClick={() => setDeletingForm(row)}
                    />
                  </Menu>
                )}
              </div>
            </div>
          )
        },
      },
    ],
    [navigate, queryClient, setDeletingForm, sharedForms, slaUsageByForm, t],
  )

  const forms = useMemo(() => {
    if (!data) return []

    const rawList = findDeepData(data) || []
    if (rawList.length > 0) {
      const isGrouped =
        'key' in rawList[0] && ('value' in rawList[0] || 'data' in rawList[0])

      const filterLogic = (item: any) => {
        if (isBuiltInDocumentApproval(item)) return false

        const option = (
          item._json?.settings?.publish?.publishOption ||
          item.publishOption ||
          ''
        ).toUpperCase()

        let matches = true
        Object.entries(activeFilters).forEach(([key, value]) => {
          if (!value) return
          if (key === 'createdAt' || key === 'modifiedAt') {
            if (!matchesDateRangeValue(item[key], value)) matches = false
          } else if (key === 'status') {
            if (!matchesCategoryFilterValue(option, value)) matches = false
          } else if (key === 'createdBy' || key === 'modifiedBy') {
            if (!matchesCategoryFilterValue(item[key], value)) matches = false
          } else if (
            !matchesCategoryFilterValue(item[key], value, 'contains')
          ) {
            matches = false
          }
        })

        if (searchState?.value) {
          const query = searchState.value.toLowerCase()
          const searchCols = searchState.id
            ? [searchState.id]
            : Object.keys(item)
          const matchesSearch = searchCols.some((colKey) => {
            const val = item[colKey]
            return val != null && String(val).toLowerCase().includes(query)
          })
          if (!matchesSearch) matches = false
        }

        return matches
      }

      if (isGrouped) {
        const mappedItems = rawList.flatMap((group: any) => {
          let items: any[] = []
          if (Array.isArray(group.value)) {
            items = group.value
          } else if (Array.isArray(group.data)) {
            items = group.data
          }
          return items.map(mapItem)
        })

        const filteredItems = mappedItems.filter(filterLogic)

        return [
          {
            groupCount: filteredItems.length,
            groupId: 'all',
            groupKey: '',
            groupValue: '',
            items: filteredItems,
          },
        ]
      }

      // If not grouped, fallback to flat mapper
      const mappedItems = rawList.map(mapItem)
      const filteredItems = mappedItems.filter(filterLogic)

      return [
        {
          groupCount: filteredItems.length,
          groupId: 'all',
          groupKey: '',
          groupValue: '',
          items: filteredItems,
        },
      ]
    }

    return []
  }, [data, activeFilters, searchState])

  const totalItems = useMemo(() => {
    if (!data) return 0
    const findDeepMeta = (obj: any): any => {
      if (!obj || typeof obj !== 'object') return null
      if (obj.meta?.totalItems !== undefined) return obj.meta
      if (obj.totalItems !== undefined) return { totalItems: obj.totalItems }
      if (obj.totalCount !== undefined) return { totalItems: obj.totalCount }
      for (const key in obj) {
        if (typeof obj[key] === 'object') {
          const meta = findDeepMeta(obj[key])
          if (meta) return meta
        }
      }
      return null
    }
    const meta = findDeepMeta(data)
    if (meta?.totalItems === undefined) return forms?.[0]?.groupCount || 0
    // The server's total counts the hidden built-in form too.
    const hidden = (findDeepData(data) || [])
      .flatMap(
        (entry: { data?: unknown; value?: unknown }) =>
          (entry.value ?? entry.data ?? entry) as { name?: string }[],
      )
      .filter(isBuiltInDocumentApproval).length
    return Math.max(0, meta.totalItems - hidden)
  }, [data, forms])

  const createdByOptions = useMemo(() => {
    const unique = new Map<string, string>()
    const allItems = forms.flatMap((g) => g.items)
    allItems.forEach((w: any) => {
      if (w.createdBy) unique.set(w.createdBy, w.createdByName || loggedInUser)
    })
    return Array.from(unique.entries()).map(([value, label]) => ({
      label,
      value,
    }))
  }, [forms, loggedInUser])

  const nameOptions = useMemo(() => {
    const unique = new Set<string>()
    forms
      .flatMap((g) => g.items)
      .forEach((w: any) => {
        const name = String(w.name || '').trim()
        if (name) unique.add(name)
      })
    return Array.from(unique)
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ label: name, value: name }))
  }, [forms])

  const modifiedByOptions = useMemo(() => {
    const unique = new Map<string, string>()
    const allItems = forms.flatMap((g) => g.items)
    allItems.forEach((w: any) => {
      if (w.modifiedBy)
        unique.set(
          w.modifiedBy,
          w.modifiedByName || w.createdByName || loggedInUser,
        )
    })
    return Array.from(unique.entries()).map(([value, label]) => ({
      label,
      value,
    }))
  }, [forms, loggedInUser])

  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows: (forms || []) as any,
    state: {
      expandState,
      groupState,
      searchState,
      sortState,
      setExpandState,
      setSearchState,
      ...restState,
    },
  })

  // Expand ALL groups by default
  useEffect(() => {
    setExpandState(true)
  }, [setExpandState])

  const openFormBuilder = (formType?: FormType | null) => {
    useFormStore.getState().resetForm()
    // Keep the type chosen before entering the builder (reset gives WORKFLOW)
    if (formType) useFormStore.getState().setFormType(formType)
    navigate({ to: '/form-builder' })
  }

  const deletingFormName = String(
    deletingForm?._json?.settings?.general?.name ||
      deletingForm?.name ||
      t`Untitled Form`,
  )

  if (showAiBuilder) {
    return (
      <AiFormBuilder
        onApply={(payload) => {
          if (payload) {
            useFormStore.getState().loadForm(payload)
          } else {
            useFormStore.getState().resetForm()
          }
          void navigate({ to: '/form-builder' })
        }}
        onBack={() => setShowAiBuilder(false)}
        onManualCreate={openFormBuilder}
      />
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`Are you sure you want to delete "${deletingFormName}"? This action is permanent and cannot be undone.`}
        isConfirming={isDeleting}
        opened={Boolean(deletingForm)}
        title={t`Delete Form`}
        variant='danger'
        onCancel={() => {
          if (!isDeleting) setDeletingForm(null)
        }}
        onConfirm={async () => {
          if (!deletingForm) return
          setIsDeleting(true)
          const { error } = await formApi.deleteForm(
            deletingForm.uid || deletingForm.id,
          )
          setIsDeleting(false)
          setDeletingForm(null)
          if (error) {
            showToast({
              message: error || t`Failed to delete form`,
              variant: 'error',
            })
          } else {
            showToast({
              message: t`Form deleted successfully`,
              variant: 'success',
            })
            queryClient.invalidateQueries({ queryKey: ['forms'] })
          }
        }}
      />

      <div className='flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-muted/50 p-4'>
        <ModuleTemplatesView module='forms'>
          <CustomFilter
            activeFilters={activeFilters}
            customSearchComponent={<TableSearch table={table as any} />}
            searchPlaceholder={t`Search forms...`}
            searchQuery=''
            actionButtons={[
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
            filters={[
              {
                id: 'name',
                label: t`Name`,
                options: nameOptions,
                searchable: true,
                searchPlaceholder: t`Search name...`,
              },
              {
                id: 'status',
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
            trailingActions={
              <div className='flex items-center gap-2'>
                <TableExport table={table as any} />
                {viewOnly ? (
                  <IconButton
                    ariaLabel={t`New Form`}
                    color='primary'
                    icon='lucide:plus'
                    size='md'
                    variant='solid'
                    data-view-only
                    disabled
                  />
                ) : (
                  <NewBuilderMenu
                    target={
                      <IconButton
                        ariaLabel={t`New Form`}
                        color='primary'
                        icon='lucide:plus'
                        size='md'
                        tooltip={t`New Form`}
                        variant='solid'
                      />
                    }
                    onAi={() => setShowAiBuilder(true)}
                    onManual={() => openFormBuilder()}
                  />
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
          <div className='mt-4 min-h-0 flex-1 overflow-hidden'>
            <Table
              isLoading={isPending}
              isRefetching={isFetching || isRefetching}
              page={page}
              pageSize={pageSize}
              table={table}
              totalItems={totalItems}
              onCreate={() => openFormBuilder()}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              onReload={refetch}
            />
          </div>
        </ModuleTemplatesView>
      </div>

      <SlaUsageDialog
        name={usageForm?.name ?? ''}
        opened={Boolean(usageForm)}
        usages={usageForm ? (slaUsageByForm.get(usageForm.id) ?? []) : []}
        onClose={() => setUsageForm(null)}
      />
    </div>
  )
}

FormsPage.displayName = 'FormsPage'
export default FormsPage

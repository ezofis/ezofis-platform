import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { createColumnHelper, useReactTable } from '@tanstack/react-table'
import { Check, MoreHorizontal, UsersRound } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createGroup as createGroupApi,
  deleteGroup as deleteGroupApi,
  getGroupById,
  getGroups,
  getUsers,
  updateGroup as updateGroupApi,
} from '@/api/v6/user'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import TableExport from '@/components/base/data-table/actions/TableExport'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
import DataTable from '@/components/base/data-table/DataTable'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import CustomFilter from '@/components/common/CustomFilter'
import { GROUP_SETUP_VIDEOS } from '@/constants/helpVideos'
import { GROUP_SETUP_GUIDES } from '@/constants/pageGuides'
import { formatDatetime } from '@/utils/dayjs'
import { matchesCategoryFilterValue } from '@/utils/filterUtils'
import {
  getFieldRequiredError,
  getMissingRequiredLabels,
  getRequiredFieldErrorMessage,
} from '../helpers/requiredFieldErrors'
import {
  settingsHeaderMeta,
  settingsTableCoreOptions,
  useSettingsTablePagination,
  useSettingsTableSearch,
} from '../helpers/settingsDataTable'
import {
  mapApiGroupsToSettingsGroups,
  mapUsersToOptions,
  type SettingsGroup,
  type SettingsOption,
} from '../helpers/userGroupMappers'
import SettingsFormSection from './SettingsFormSection'
import SettingsPageHeader from './SettingsPageHeader'
import SettingsSelectedChips from './SettingsSelectedChips'
import SettingsWizardLayout from './SettingsWizardLayout'
import useSettingsTableToolbar from './useSettingsTableToolbar'

const SESSION_KEY = 'ezofis_group_management_state'

type GroupStep = {
  caption: string
  description: string
  key: GroupStepKey
  title: string
}

type GroupStepKey = 'details' | 'members' | 'review'

function getStoredState() {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY)
    return stored ? JSON.parse(stored) : null
  } catch {
    return null
  }
}

const GROUP_STEP_MSGS = [
  {
    description: msg`Group name & description`,
    key: 'details' as const,
    title: msg`Group Details`,
  },
  {
    description: msg`Assign group members`,
    key: 'members' as const,
    title: msg`Members`,
  },
  {
    description: msg`Review & save group settings`,
    key: 'review' as const,
    title: msg`Review`,
  },
]

const emptyGroup: SettingsGroup = {
  created: '—',
  createdBy: '',
  description: '',
  id: 0,
  memberIds: [],
  members: [],
  name: '',
  status: 'active',
}

const STATUS_OPTION_MSGS = [
  { label: msg`Active`, value: 'active' },
  { label: msg`Inactive`, value: 'inactive' },
]

const groupColumnHelper = createColumnHelper<SettingsGroup>()

export default function GroupManagement({ onBack }: { onBack?: () => void }) {
  const { i18n, t } = useLingui()
  const statusOptions = useMemo(
    () =>
      STATUS_OPTION_MSGS.map((opt) => ({
        label: i18n._(opt.label),
        value: opt.value,
      })),
    [i18n],
  )
  const [groups, setGroups] = useState<SettingsGroup[]>([])
  const storedState = useMemo(() => getStoredState(), [])
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>(
    storedState?.activeFilters ?? {},
  )
  const [userOptions, setUserOptions] = useState<SettingsOption[]>([])
  const [isLoadingGroups, setIsLoadingGroups] = useState(true)
  const [isLoadingGroupDetails, setIsLoadingGroupDetails] = useState(false)
  const [isSavingGroup, setIsSavingGroup] = useState(false)
  const [deletingGroupId, setDeletingGroupId] = useState<
    string | number | null
  >(null)
  const [isDeletingGroup, setIsDeletingGroup] = useState(false)
  const [isSetupOpen, setIsSetupOpen] = useState(
    storedState?.isSetupOpen ?? false,
  )
  const [editingGroupId, setEditingGroupId] = useState<string | number | null>(
    storedState?.editingGroupId ?? null,
  )
  const [activeStep, setActiveStep] = useState(storedState?.activeStep ?? 0)
  const [draftGroup, setDraftGroup] = useState<SettingsGroup>(() => {
    const storedGroup = storedState?.draftGroup
    if (!storedGroup || typeof storedGroup !== 'object') return emptyGroup
    return {
      ...emptyGroup,
      ...storedGroup,
      memberIds: Array.isArray(storedGroup.memberIds)
        ? storedGroup.memberIds
        : [],
      members: Array.isArray(storedGroup.members) ? storedGroup.members : [],
    }
  })
  const [selectedMembers, setSelectedMembers] = useState<SettingsOption[]>(
    Array.isArray(storedState?.selectedMembers)
      ? storedState.selectedMembers
      : [],
  )

  useEffect(() => {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          activeFilters,
          activeStep,
          draftGroup,
          editingGroupId,
          isSetupOpen,
          selectedMembers,
        }),
      )
    } catch {
      // ignore
    }
  }, [
    isSetupOpen,
    editingGroupId,
    activeStep,
    draftGroup,
    selectedMembers,
    activeFilters,
  ])

  const filteredGroups = useMemo(() => {
    return groups.filter((group) => {
      let matches = true
      Object.entries(activeFilters).forEach(([key, value]) => {
        if (!value) return
        if (key === 'name') {
          if (!matchesCategoryFilterValue(group.name, value, 'contains')) {
            matches = false
          }
        } else if (key === 'status') {
          if (!matchesCategoryFilterValue(group.status, value)) matches = false
        }
      })
      return matches
    })
  }, [groups, activeFilters])

  const tableSearchOptions = useSettingsTableSearch(SESSION_KEY)

  const loadGroupsRequestIdRef = useRef(0)

  const loadGroups = useCallback(async () => {
    const requestId = ++loadGroupsRequestIdRef.current
    setIsLoadingGroups(true)

    try {
      const [groupsResponse, usersResponse] = await Promise.all([
        getGroups(),
        getUsers(),
      ])

      if (requestId !== loadGroupsRequestIdRef.current) {
        return
      }

      if (groupsResponse.canceled && usersResponse.canceled) {
        return
      }

      if (!usersResponse.canceled) {
        if (usersResponse.error) {
          showToast({ message: usersResponse.error, variant: 'error' })
        } else {
          setUserOptions(mapUsersToOptions(usersResponse.data))
        }
      }

      if (!groupsResponse.canceled) {
        if (groupsResponse.error) {
          showToast({ message: groupsResponse.error, variant: 'error' })
          setGroups([])
          return
        }

        setGroups(mapApiGroupsToSettingsGroups(groupsResponse.data))
      }
    } finally {
      if (requestId === loadGroupsRequestIdRef.current) {
        setIsLoadingGroups(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadGroups()
  }, [loadGroups])

  const openCreateGroup = () => {
    setEditingGroupId(null)
    setDraftGroup({ ...emptyGroup, id: Date.now() })
    setSelectedMembers([])
    setActiveStep(0)
    setIsSetupOpen(true)
  }

  const openEditGroup = useCallback(
    async (group: SettingsGroup) => {
      setIsLoadingGroupDetails(true)

      try {
        const response = await getGroupById(String(group.id))

        if (response.error || !response.data) {
          showToast({
            message: response.error || t`Failed to load group`,
            variant: 'error',
          })
          return
        }

        const mappedGroup = mapApiGroupsToSettingsGroups([response.data])[0]
        setEditingGroupId(mappedGroup.id)
        setDraftGroup(mappedGroup)
        setSelectedMembers(
          userOptions.filter((option) =>
            mappedGroup.memberIds.includes(String(option.id)),
          ),
        )
        setActiveStep(0)
        setIsSetupOpen(true)
      } finally {
        setIsLoadingGroupDetails(false)
      }
    },
    [t, userOptions],
  )

  const deletingGroup = useMemo(
    () => groups.find((group) => group.id === deletingGroupId) || null,
    [deletingGroupId, groups],
  )

  const deleteGroup = useCallback((groupId: string | number) => {
    setDeletingGroupId(groupId)
  }, [])

  const cancelDeleteGroup = useCallback(() => {
    if (isDeletingGroup) return
    setDeletingGroupId(null)
  }, [isDeletingGroup])

  const confirmDeleteGroup = useCallback(async () => {
    if (deletingGroupId == null) return

    setIsDeletingGroup(true)
    setIsLoadingGroups(true)
    try {
      const response = await deleteGroupApi(String(deletingGroupId))

      if (response.error) {
        showToast({ message: response.error, variant: 'error' })
        return
      }

      showToast({ message: t`Group deleted successfully`, variant: 'success' })
      setDeletingGroupId(null)
      await loadGroups()
    } finally {
      setIsDeletingGroup(false)
      setIsLoadingGroups(false)
    }
  }, [deletingGroupId, loadGroups, t])

  const saveGroup = async () => {
    const description = draftGroup.description.trim()
    const groupName = draftGroup.name.trim()
    const users = selectedMembers.map((member) => String(member.id))

    if (!groupName || !users.length) return

    if (editingGroupId) {
      setIsSavingGroup(true)
      try {
        const response = await updateGroupApi(String(editingGroupId), {
          description,
          groupName,
          users,
        })

        if (response.error) {
          showToast({ message: response.error, variant: 'error' })
          return
        }

        showToast({
          message: t`Group updated successfully`,
          variant: 'success',
        })
        setIsSetupOpen(false)
        await loadGroups()
      } finally {
        setIsSavingGroup(false)
      }

      return
    }

    setIsSavingGroup(true)
    try {
      const response = await createGroupApi({
        description,
        groupName,
        users,
      })

      if (response.error) {
        showToast({ message: response.error, variant: 'error' })
        return
      }

      showToast({ message: t`Group created successfully`, variant: 'success' })
      setIsSetupOpen(false)
      await loadGroups()
    } finally {
      setIsSavingGroup(false)
    }
  }

  const groupColumns = useMemo(
    () => [
      groupColumnHelper.display({
        enableResizing: false,
        enableSorting: false,
        header: '',
        id: 'icon',
        maxSize: 48,
        meta: settingsHeaderMeta.center,
        minSize: 48,
        size: 48,
        cell: () => (
          <div className='flex justify-center'>
            <div className='flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--primary-3)] text-[var(--primary-9)]'>
              <UsersRound size={16} />
            </div>
          </div>
        ),
      }),
      groupColumnHelper.accessor((row) => `${row.name} ${row.description}`, {
        enableSorting: false,
        header: t`Group`,
        id: 'group',
        meta: { ...settingsHeaderMeta.start, label: t`Group` },
        minSize: 40,
        size: 200,
        cell: ({ row }) => (
          <button
            className='max-w-full text-left font-semibold text-[var(--gray-13)] transition-colors hover:underline'
            type='button'
            onClick={() => openEditGroup(row.original)}
          >
            {row.original.name}
          </button>
        ),
      }),
      groupColumnHelper.accessor('description', {
        enableSorting: false,
        header: t`Description`,
        id: 'description',
        meta: { ...settingsHeaderMeta.start, label: t`Description` },
        minSize: 40,
        size: 200,
        cell: ({ getValue }) => <span>{String(getValue() || '—')}</span>,
      }),
      groupColumnHelper.display({
        enableSorting: false,
        header: t`Members`,
        id: 'members',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Members`,
        },
        minSize: 40,
        size: 100,
        cell: ({ row }) => (
          <span className='inline-flex items-center rounded-[10px] border border-[var(--border-default)] bg-surface px-3 py-1 font-medium text-[var(--gray-13)]'>
            {(row.original.members ?? []).length}
          </span>
        ),
      }),
      groupColumnHelper.accessor('status', {
        enableSorting: false,
        header: t`Status`,
        id: 'status',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Status`,
        },
        minSize: 40,
        size: 100,
        cell: ({ getValue }) => <StatusBadge status={getValue()} />,
      }),
      groupColumnHelper.accessor('created', {
        enableSorting: false,
        header: t`Created`,
        id: 'created',
        meta: settingsHeaderMeta.start,
        minSize: 40,
        size: 160,
        cell: ({ getValue }) => {
          const raw = String(getValue() || '')
          if (!raw || raw === '—') return <span>—</span>
          return <span>{formatDatetime(raw, 'datetime')}</span>
        },
      }),
      groupColumnHelper.display({
        enableResizing: false,
        enableSorting: false,
        header: '',
        id: 'actions',
        meta: settingsHeaderMeta.end,
        minSize: 56,
        size: 56,
        cell: ({ row }) => {
          const group = row.original

          return (
            <div
              className='flex justify-end'
              onClick={(event) => event.stopPropagation()}
            >
              <Menu
                position='bottom-end'
                width={160}
                withinPortal
                target={
                  <button
                    className='rounded-lg p-2 text-[var(--gray-13)] transition hover:bg-[var(--gray-2)] disabled:cursor-not-allowed disabled:opacity-50'
                    disabled={isLoadingGroupDetails}
                    type='button'
                  >
                    <MoreHorizontal size={20} />
                  </button>
                }
              >
                <MenuItem
                  icon='lucide:pencil'
                  label={t`Edit`}
                  onClick={() => openEditGroup(group)}
                />
                <MenuItem
                  className='text-red-11'
                  icon='lucide:trash-2'
                  iconClass='text-red-11'
                  label={t`Delete`}
                  onClick={() => deleteGroup(group.id)}
                />
              </Menu>
            </div>
          )
        },
      }),
    ],
    [deleteGroup, isLoadingGroupDetails, openEditGroup, t],
  )

  const {
    page,
    pageSize,
    pagination,
    paginationModel,
    onPageChange,
    onPageSizeChange,
    onPaginationChange,
  } = useSettingsTablePagination()

  const groupTable = useReactTable({
    ...settingsTableCoreOptions,
    ...tableSearchOptions,
    ...paginationModel,
    columns: groupColumns,
    data: filteredGroups,
    state: {
      ...tableSearchOptions.state,
      pagination,
    },
    getRowId: (row: SettingsGroup) => String(row.id),
    onPaginationChange,
  })

  const { rowSize, onRowSizeChange } = useSettingsTableToolbar({
    isReLoading: isLoadingGroups,
    table: groupTable,
    onReload: () => {
      void loadGroups()
    },
  })

  if (isSetupOpen) {
    return (
      <GroupSetup
        activeStep={activeStep}
        draftGroup={draftGroup}
        editingGroupId={editingGroupId}
        isSaving={isSavingGroup}
        selectedMembers={selectedMembers}
        userOptions={userOptions}
        onBack={() => setActiveStep((step: number) => Math.max(step - 1, 0))}
        onBackToSettings={() => {
          setIsSetupOpen(false)
          onBack?.()
        }}
        onCancel={() => setIsSetupOpen(false)}
        onChange={setDraftGroup}
        onMembersChange={setSelectedMembers}
        onNext={() => setActiveStep((step: number) => Math.min(step + 1, 2))}
        onSave={saveGroup}
        onStepChange={setActiveStep}
      />
    )
  }

  return (
    <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
      <ConfirmDialog
        confirmLabel={t`Delete`}
        isConfirming={isDeletingGroup}
        opened={deletingGroupId != null}
        title={t`Delete Group`}
        variant='danger'
        description={
          deletingGroup
            ? t`Are you sure you want to delete "${deletingGroup.name}"? This action cannot be undone.`
            : t`Are you sure you want to delete this group? This action cannot be undone.`
        }
        onCancel={cancelDeleteGroup}
        onConfirm={() => {
          void confirmDeleteGroup()
        }}
      />
      <section className='flex min-h-0 flex-1 flex-col overflow-hidden'>
        <SettingsPageHeader
          description={t`Create logical groups to organize users by team, department, or function.`}
          title={t`Group Management`}
          onBack={onBack}
        />

        <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-4 py-4'>
          <CustomFilter
            activeFilters={activeFilters}
            customSearchComponent={<TableSearch table={groupTable as any} />}
            actionButtons={[
              {
                color: 'gray',
                disabled: isLoadingGroups,
                icon: 'tabler:refresh',
                id: 'refresh',
                isIconButton: true,
                tooltip: t`Refresh`,
                variant: 'outline',
                onClick: loadGroups,
              },
            ]}
            addButton={{
              tooltip: t`Add Group`,
              onClick: openCreateGroup,
            }}
            filters={[
              {
                id: 'name',
                label: t`Name`,
                options: groups
                  .map((g) => String(g.name || '').trim())
                  .filter(Boolean)
                  .sort((a, b) => a.localeCompare(b))
                  .map((name) => ({ label: name, value: name })),
                searchable: true,
                searchPlaceholder: t`Search name...`,
              },
              { id: 'status', label: t`Status`, options: statusOptions },
            ]}
            showReset={
              Object.keys(activeFilters).some((k) => activeFilters[k]) ||
              !!tableSearchOptions.state.globalFilter?.value
            }
            trailingActions={
              <TableExport fileName='groups' table={groupTable as any} />
            }
            onFilterChange={(id, val) =>
              setActiveFilters((prev) => ({ ...prev, [id]: val }))
            }
            onReset={() => {
              setActiveFilters({})
              tableSearchOptions.onGlobalFilterChange({ id: '', value: '' })
            }}
          />
          <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
            <div className='min-h-0 flex-1 overflow-hidden'>
              <DataTable
                emptyDescription={t`Create a group to organize users by team, department, or function.`}
                emptyIcon='lucide:users-round'
                emptyTitle={t`No groups yet`}
                isLoading={isLoadingGroups}
                isReLoading={isLoadingGroups}
                pageSize={pageSize}
                rowSize={rowSize}
                table={groupTable}
                hideActionBar
                hideGrouping
                stickyHeader
                onReload={() => {
                  void loadGroups()
                }}
                onRowSizeChange={onRowSizeChange}
              />
            </div>
            <Pagination
              className='mt-4 shrink-0'
              itemLabel={t`Groups`}
              page={page}
              pageSize={pageSize}
              showPageNumbers={false}
              totalItems={groupTable.getFilteredRowModel().rows.length}
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
            />
          </div>
        </div>
      </section>
    </main>
  )
}

function GroupSetup({
  activeStep,
  draftGroup,
  editingGroupId,
  isSaving,
  selectedMembers,
  userOptions,
  onBack,
  onBackToSettings,
  onCancel,
  onChange,
  onMembersChange,
  onNext,
  onSave,
  onStepChange,
}: {
  activeStep: number
  draftGroup: SettingsGroup
  editingGroupId: string | number | null
  isSaving: boolean
  selectedMembers: SettingsOption[]
  userOptions: SettingsOption[]
  onBack: () => void
  onBackToSettings?: () => void
  onCancel: () => void
  onChange: (group: SettingsGroup) => void
  onMembersChange: (members: SettingsOption[]) => void
  onNext: () => void
  onSave: () => void
  onStepChange: (step: number) => void
}) {
  const { i18n, t } = useLingui()
  const [showErrors, setShowErrors] = useState(false)

  const getMissingLabels = (step = activeStep) => {
    if (step === 0) {
      return getMissingRequiredLabels([
        { label: t`Group Name`, value: draftGroup.name },
      ])
    }

    if (step === 1) {
      return (selectedMembers ?? []).length ? [] : [t`Group Members`]
    }

    // Review / save: all required fields
    return [
      ...getMissingRequiredLabels([
        { label: t`Group Name`, value: draftGroup.name },
      ]),
      ...(selectedMembers?.length ? [] : [t`Group Members`]),
    ]
  }

  const handleNext = () => {
    const missingLabels = getMissingLabels(activeStep)

    if (missingLabels.length) {
      setShowErrors(true)
      showToast({
        message: getRequiredFieldErrorMessage(missingLabels),
        variant: 'info',
      })
      return
    }

    setShowErrors(false)
    onNext()
  }

  const handleSave = () => {
    const missingLabels = getMissingLabels(2)

    if (missingLabels.length) {
      setShowErrors(true)
      if (missingLabels.includes(t`Group Name`)) {
        onStepChange(0)
      } else if (missingLabels.includes(t`Group Members`)) {
        onStepChange(1)
      }
      showToast({
        message: getRequiredFieldErrorMessage(missingLabels),
        variant: 'info',
      })
      return
    }

    setShowErrors(false)
    onSave()
  }

  const handleStepChange = (step: number) => {
    if (step > activeStep) {
      for (let index = activeStep; index < step; index += 1) {
        const missingLabels = getMissingLabels(index)

        if (missingLabels.length) {
          setShowErrors(true)
          onStepChange(index)
          showToast({
            message: getRequiredFieldErrorMessage(missingLabels),
            variant: 'info',
          })
          return
        }
      }
    }

    setShowErrors(false)
    onStepChange(step)
  }

  const handleBack = () => {
    setShowErrors(false)
    onBack()
  }

  const wizardSteps = useMemo(() => {
    const isEditMode = editingGroupId !== null
    return GROUP_STEP_MSGS.map((step, idx) => ({
      clickable: isEditMode ? true : undefined,
      description: i18n._(step.description),
      disabled: isEditMode ? false : undefined,
      guide: GROUP_SETUP_GUIDES[step.key],
      icon:
        step.key === 'details'
          ? 'tabler:users'
          : step.key === 'members'
            ? 'tabler:user-plus'
            : 'tabler:check',
      id: idx,
      label: i18n._(step.title),
      videoUrl: GROUP_SETUP_VIDEOS[step.key],
    }))
  }, [i18n, editingGroupId])

  return (
    <SettingsWizardLayout
      activeStep={activeStep}
      entityName={draftGroup.name}
      headerDescription={GROUP_STEP_MSGS[activeStep]?.description}
      headerTitle={GROUP_STEP_MSGS[activeStep]?.title}
      isNewItem={editingGroupId === null}
      isSaving={isSaving}
      moduleTitle={msg`Group Management`}
      saveLabel={editingGroupId ? t`Update Group` : t`Save Group`}
      steps={wizardSteps}
      unsavedValue={{
        group: draftGroup,
        members: (selectedMembers ?? []).map((member) => member.value),
      }}
      setupTitle={editingGroupId ? msg`Edit Group` : msg`Create Group`}
      onBack={handleBack}
      onBackToSettings={onBackToSettings}
      onCancel={onCancel}
      onNext={handleNext}
      onSave={handleSave}
      onStepChange={handleStepChange}
    >
      <AnimatePresence initial={false} mode='wait'>
        {activeStep === 0 && (
          <AnimateFadeIn className='flex flex-col gap-6 md:gap-7' key='step-0'>
            <SettingsFormSection>
              <AnimateFadeIn delay={0.1}>
                <InputText
                  autoFocus={!editingGroupId}
                  label={`${t`Group Name`} *`}
                  placeholder={t`e.g. Finance Team`}
                  value={draftGroup.name}
                  error={getFieldRequiredError(
                    t`Group Name`,
                    showErrors,
                    draftGroup.name,
                  )}
                  onChange={(value) => onChange({ ...draftGroup, name: value })}
                />
              </AnimateFadeIn>
              <AnimateFadeIn delay={0.15}>
                <InputTextarea
                  label={t`Description`}
                  minRows={4}
                  placeholder={t`Describe the purpose of this group...`}
                  value={draftGroup.description}
                  onChange={(value) =>
                    onChange({ ...draftGroup, description: value })
                  }
                />
              </AnimateFadeIn>
            </SettingsFormSection>
          </AnimateFadeIn>
        )}

        {activeStep === 1 && (
          <AnimateFadeIn className='flex flex-col gap-6 md:gap-7' key='step-1'>
            <SettingsFormSection>
              <AnimateFadeIn delay={0.1}>
                <div className='flex flex-col gap-2'>
                  <InputSelectMultiple
                    label={`${t`Group Members`} *`}
                    options={userOptions}
                    placeholder={t`Search and select users...`}
                    value={selectedMembers}
                    clearable
                    searchable
                    error={
                      showErrors && !selectedMembers.length
                        ? t`Please select at least one group member.`
                        : undefined
                    }
                    onChange={(value) =>
                      onMembersChange((value || []) as SettingsOption[])
                    }
                  />
                  <SettingsSelectedChips
                    className='mt-0'
                    items={selectedMembers}
                    onRemove={(id) =>
                      onMembersChange(
                        selectedMembers.filter((member) => member.id !== id),
                      )
                    }
                  />
                </div>
              </AnimateFadeIn>
            </SettingsFormSection>
          </AnimateFadeIn>
        )}

        {activeStep === 2 && (
          <AnimateFadeIn className='flex flex-col gap-6 md:gap-7' key='step-2'>
            <SettingsFormSection>
              <div className='rounded-[14px] border border-[var(--border-default)] bg-surface p-6'>
                <AnimateFadeIn delay={0.1}>
                  <h3 className='text-md mb-6 font-semibold text-[var(--gray-13)]'>
                    {t`Group Summary`}
                  </h3>
                </AnimateFadeIn>
                <div className='grid grid-cols-1 gap-x-12 gap-y-4 text-sm md:grid-cols-2'>
                  <AnimateFadeIn delay={0.15}>
                    <SummaryItem
                      label={t`Group Name`}
                      value={draftGroup.name || '—'}
                    />
                  </AnimateFadeIn>
                  <AnimateFadeIn delay={0.18}>
                    <SummaryItem
                      label={t`Description`}
                      value={draftGroup.description || '—'}
                    />
                  </AnimateFadeIn>
                  <AnimateFadeIn delay={0.21}>
                    <SummaryItem
                      label={t`Members`}
                      value={
                        selectedMembers.length
                          ? selectedMembers
                              .map((member) => member.name)
                              .join(', ')
                          : '—'
                      }
                    />
                  </AnimateFadeIn>
                </div>
              </div>
            </SettingsFormSection>
          </AnimateFadeIn>
        )}
      </AnimatePresence>
    </SettingsWizardLayout>
  )
}

function GroupStepIcon({ step }: { step: GroupStepKey }) {
  if (step === 'details') return <UsersRound size={14} />
  if (step === 'members') return <UsersRound size={14} />
  return <Check size={14} />
}

function StatusBadge({ status }: { status: SettingsGroup['status'] }) {
  const { t } = useLingui()
  const tone =
    status === 'active'
      ? 'border-[var(--green-6)] bg-[var(--green-2)] text-[var(--green-11)]'
      : 'border-[var(--gray-4)] bg-[var(--gray-2)] text-[var(--gray-11)]'

  const label = status === 'active' ? t`Active` : t`Inactive`

  return (
    <span
      className={`inline-flex rounded-full border px-3 py-1 text-xs font-normal capitalize ${tone}`}
    >
      {label}
    </span>
  )
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className='font-semibold text-[var(--gray-11)]'>{label}: </span>
      <span className='ml-2 text-[var(--gray-10)]'>{value}</span>
    </div>
  )
}

import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { getRepositoriesQueryOptions } from '@/api/folders/queries'
import { getWorkflowFormsQueryOptions } from '@/api/form/queries'
import { requestApi } from '@/api/requests/requests'
import { getUsers } from '@/api/v6/user'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Input from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import { isBuiltInDocumentApproval } from '@/pages/dashboard/workflows/document-approval/isBuiltInDocumentApproval'
import { folderApi } from '@/pages/folders/api/folderApi'
import { normalizeFieldKey } from '@/pages/folders/utils/repositoryFieldUtils'
import {
  CREATE_FOLDER_EVENT,
  readFolderRoundTrip,
  saveFolderRoundTrip,
} from '@/pages/workflows/utils/folderRoundTrip'
import {
  CREATE_FORM_EVENT,
  readFormRoundTrip,
  saveFormRoundTrip,
} from '@/pages/workflows/utils/formRoundTrip'
import cn from '@/utils/cn'
import type { PrefixSegment } from '../stores/useWorkflowStore'
import useWorkflowStore from '../stores/useWorkflowStore'
import { validateBusinessHours } from '../utils/businessHours'
import { generateId } from '../utils/generateId'
import { mainFormOptions } from '../utils/multiForm'
import { NODE_TOOL_TYPE, normalizeNodeToolType } from '../utils/nodeToolTypes'
import {
  CURRENT_DATE_OPTIONS,
  getFormatPreview,
  getResetCycle,
  getSeparator,
  MONTH_OPTIONS,
  RESET_CYCLE_OPTIONS,
  SEPARATOR_OPTIONS,
  TOKEN_TYPE_OPTIONS,
  YEAR_OPTIONS,
} from '../utils/prefixFormat'
import {
  firstSlaError,
  isSlaEscalationTarget,
  validateSlaSettings,
} from '../utils/slaSettings'
import {
  normalizeInitiateUsing,
  validateWorkflowSettings,
} from '../utils/validateWorkflowSettings'
import { getDefaultShortName } from '../utils/workflowShortName'
import PanelCard from './panel-shell/PanelCard'
import StepTag from './panel-shell/StepTag'
import PanelResizeHandle from './PanelResizeHandle'
import BusinessHoursSettingsSection from './settings/BusinessHoursSettingsSection'
import NumberPartsDnd, { NumberPartRow } from './settings/common/NumberPartsDnd'
import SLAConfiguration from './settings/common/SLAConfiguration'
import KanbanViewSettingsSection from './settings/KanbanViewSettingsSection'
import ListReportButtonsSettingsSection from './settings/ListReportButtonsSettingsSection'
import MultiFormSettingsSection from './settings/MultiFormSettingsSection'
import RequestTabsSettingsSection from './settings/RequestTabsSettingsSection'

type PreviewField = {
  key: string
  label: string
  source: 'form' | 'repository'
}

type SettingsTab = 'general' | 'number' | 'people' | 'time' | 'views'

/** Every field of a form JSON (dividers skipped), panels then secondary panels. */
const fieldsOfFormJson = (formJson: unknown): any[] => {
  const parsed = typeof formJson === 'string' ? JSON.parse(formJson) : formJson
  const panels = [
    ...((parsed as any)?.panels || []),
    ...((parsed as any)?.secondaryPanels || []),
  ]
  return panels.flatMap((panel: any) =>
    (panel?.fields || []).filter((field: any) => field.type !== 'DIVIDER'),
  )
}

type WorkflowSettingsProps = {
  nodes?: Node[]
}

const WorkflowSettings = ({ nodes = [] }: WorkflowSettingsProps) => {
  const { t } = useLingui()
  const [activeTab, setActiveTab] = useState<SettingsTab>('general')
  const [showBusinessHoursErrors, setShowBusinessHoursErrors] = useState(false)

  const {
    businessHours,
    closeSettings,
    coordinators,
    folder,
    form,
    initiateUsing,
    isSettingsOpen,
    kanbanSettings,
    listReportButtons,
    prefixSegments,
    previewValues,
    requestTabs,
    requestTitleField,
    showFormOnInitiate,
    showSlaErrors,
    slaSettings,
    superusers,
    workflowDescription,
    workflowName,
    workflowShortName,
    workflowStatus,
    setBusinessHours,
    setCoordinators,
    setFolder,
    setForm,
    setInitiateUsing,
    setKanbanSettings,
    setListReportButtons,
    setPrefixSegments,
    setPreviewValues,
    setRequestTabs,
    setRequestTitleField,
    setSettingsValidationErrors,
    setShowFormOnInitiate,
    setShowSlaErrors,
    setSlaSettings,
    setSuperusers,
    settingsValidationErrors,
    setWorkflowDescription,
    setWorkflowName,
    setWorkflowShortName,
    setWorkflowStatus,
  } = useWorkflowStore((state) => state)

  // Short Name defaults to the name's first word ("Accounts Payable" →
  // "Accounts") and keeps following the name until the user types their own.
  // Left empty, it is filled again once the field loses focus.
  const [isShortNameFocused, setIsShortNameFocused] = useState(false)
  const lastAutoShortNameRef = useRef('')
  const slaSnapshotRef = useRef<typeof slaSettings>(null)
  const businessHoursSnapshotRef = useRef<typeof businessHours>(null)
  useEffect(() => {
    if (isShortNameFocused) return
    const current = workflowShortName.trim()
    if (current && current !== lastAutoShortNameRef.current) return
    const derived = getDefaultShortName(workflowName)
    lastAutoShortNameRef.current = derived
    if (derived !== workflowShortName) setWorkflowShortName(derived)
  }, [
    isShortNameFocused,
    setWorkflowShortName,
    workflowName,
    workflowShortName,
  ])

  const isMultiForm = useWorkflowStore((s) => s.multiForm.enabled)
  const currentInitiateType = normalizeInitiateUsing(initiateUsing)
  const isFolderRequired =
    !isBuiltInDocumentApproval({ name: workflowName }) &&
    (currentInitiateType === 'DOCUMENT' ||
      currentInitiateType === 'DOCUMENT_FORM')
  const isFormRequired =
    currentInitiateType === 'FORM' || currentInitiateType === 'DOCUMENT_FORM'

  // Each time the panel opens it starts on General.
  useEffect(() => {
    if (!isSettingsOpen) return
    setActiveTab(
      (useWorkflowStore.getState().settingsTab as null | SettingsTab) ??
        'general',
    )
    setShowBusinessHoursErrors(false)
    // Workflow SLA and business hours as they were when the panel opened;
    // Cancel restores them.
    const saved = useWorkflowStore.getState().slaSettings
    slaSnapshotRef.current = saved ? structuredClone(saved) : null
    const savedHours = useWorkflowStore.getState().businessHours
    businessHoursSnapshotRef.current = savedHours
      ? structuredClone(savedHours)
      : null
  }, [isSettingsOpen])

  useEffect(() => {
    if (settingsValidationErrors) {
      if (
        settingsValidationErrors.name ||
        settingsValidationErrors.folder ||
        settingsValidationErrors.form
      ) {
        setActiveTab('general')
      }
    }
  }, [settingsValidationErrors])

  // Options
  const initiateOptions = [
    {
      description: 'Process document workflows',
      id: 'DOCUMENT',
      name: 'Document',
    },
    { description: 'Use an input form to start', id: 'FORM', name: 'Form' },
    {
      description: 'Use document and form to start',
      id: 'DOCUMENT_FORM',
      name: 'Document & Form',
    },
  ]

  // Tenant users, listed by email, for the Coordinator / Superuser pickers.
  const { data: usersResponse } = useQuery({
    queryFn: getUsers,
    queryKey: ['v6-users'],
  })
  const userOptions: Option[] = useMemo(() => {
    const users = usersResponse?.data
    if (!Array.isArray(users)) return []
    return users
      .map((user: Record<string, unknown>) => ({
        id: String(user.id || user.value || ''),
        name: String(
          user.email || user.loginName || user.name || user.value || '',
        ),
      }))
      .filter((option) => option.id && option.name)
  }, [usersResponse])
  // Saved ids whose user is not loaded (yet) still show, by id.
  const toUserOptions = (ids: string[]): Option[] =>
    ids.map(
      (id) =>
        userOptions.find((option) => option.id === id) || { id, name: id },
    )

  const { data: workflowFormsData } = useQuery({
    ...getWorkflowFormsQueryOptions(),
    // Back from creating a form: the list must include it.
    refetchOnMount: 'always',
  })
  const { data: folderOptionsData } = useQuery({
    ...getRepositoriesQueryOptions(),
    // Back from creating a folder: the list must include it.
    refetchOnMount: 'always',
  })
  const workflowForms = Array.isArray(workflowFormsData)
    ? workflowFormsData
    : []
  const folderOptions = Array.isArray(folderOptionsData)
    ? folderOptionsData
    : []

  // Document-only initiation previews from the repository/folder fields;
  // Form and Document & Form previews come from the selected form's fields.
  const showFormFields = currentInitiateType !== 'DOCUMENT'
  const showRepositoryFields = currentInitiateType === 'DOCUMENT'

  // Form fields (for the selected initiation form)
  const { data: formFields = [] } = useQuery<PreviewField[]>({
    enabled: !!form && showFormFields,
    queryKey: ['workflow-preview-form-fields', form],
    queryFn: async () => {
      const response = await requestApi.getForm(form as number)
      return fieldsOfFormJson(response?.formJson).map(
        (field: any): PreviewField => ({
          key: String(field.name || field.id),
          label: field.label || field.type,
          source: 'form',
        }),
      )
    },
  })

  // Repository fields (for the selected folder)
  const { data: repositoryFields = [] } = useQuery<PreviewField[]>({
    enabled: !!folder && showRepositoryFields,
    queryKey: ['workflow-preview-repository-fields', folder],
    queryFn: async () => {
      const fields = await folderApi.getItemFilterFields(String(folder))
      return fields.map((field) => ({
        key: String(field.sqlColumnName || field.name),
        label: String(field.name || field.sqlColumnName),
        source: 'repository' as const,
      }))
    },
  })

  // Document -> repository fields only; Form / Document & Form -> form fields only.
  // Skip duplicates by normalized label within the selected source.
  const previewFields = useMemo(() => {
    const source = showRepositoryFields ? repositoryFields : formFields
    const seen = new Set<string>()
    const combined: PreviewField[] = []

    source.forEach((field) => {
      const dedupeKey = normalizeFieldKey(field.label || field.key)
      if (!dedupeKey || seen.has(dedupeKey)) return
      seen.add(dedupeKey)
      combined.push(field)
    })

    return combined
  }, [formFields, repositoryFields, showRepositoryFields])

  const previewFieldOptions: Option[] = useMemo(
    () =>
      previewFields.map((field) => ({ id: field.label, name: field.label })),
    [previewFields],
  )

  // Stages the workflow SLA (Advanced) can use: people's stages and END.
  const slaStageOptions: Option[] = useMemo(
    () =>
      nodes
        .filter((n) => isSlaEscalationTarget(n.data))
        .map((n) => ({ id: n.id, name: String(n.data?.label || n.id) })),
    [nodes],
  )

  const titleFieldOptions: Option[] = useMemo(
    () => previewFields.map((field) => ({ id: field.key, name: field.label })),
    [previewFields],
  )

  // Preview and request title come from the main form only (in a multi-form workflow, the first
  // form), so the request list never reads the extra forms.
  const selectedPreviewOptions = useMemo(
    () =>
      previewFieldOptions.filter((option) =>
        previewValues.includes(String(option.id)),
      ),
    [previewFieldOptions, previewValues],
  )

  const handlePreviewValuesChange = (options: Option[]) => {
    setPreviewValues(options.map((option) => String(option.id)))
  }

  // Request Number Format
  const formFieldLabelsById = useMemo(() => {
    const map: Record<string, string> = {}
    previewFields.forEach((field) => {
      map[field.label] = field.label
    })
    return map
  }, [previewFields])

  const separator = getSeparator(prefixSegments)
  const resetCycle = getResetCycle(prefixSegments)
  const autoIncrementEnabled = prefixSegments.some((s) => s.key === 'reset')
  const tokenSegments = prefixSegments.filter(
    (s) => s.key !== 'seperator' && s.key !== 'reset',
  )
  const formatPreview = getFormatPreview(prefixSegments, formFieldLabelsById)

  const setSeparator = (value: string) => {
    const hasSeparator = prefixSegments.some((s) => s.key === 'seperator')
    setPrefixSegments(
      hasSeparator
        ? prefixSegments.map((s) =>
            s.key === 'seperator' ? { ...s, value } : s,
          )
        : [{ id: generateId(), key: 'seperator', value }, ...prefixSegments],
    )
  }

  const toggleAutoIncrement = (enabled: boolean) => {
    if (enabled) {
      setPrefixSegments([
        ...prefixSegments,
        { id: generateId(), key: 'reset', value: 'year' },
      ])
    } else {
      setPrefixSegments(prefixSegments.filter((s) => s.key !== 'reset'))
    }
  }

  const setResetCycleValue = (value: string) => {
    setPrefixSegments(
      prefixSegments.map((s) => (s.key === 'reset' ? { ...s, value } : s)),
    )
  }

  const addToken = () => {
    setPrefixSegments([
      ...prefixSegments,
      { id: generateId(), key: 'prefix', value: '' },
    ])
  }

  const removeToken = (id: string) => {
    setPrefixSegments(prefixSegments.filter((s) => s.id !== id))
  }

  const updateToken = (id: string, patch: Partial<PrefixSegment>) => {
    setPrefixSegments(
      prefixSegments.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    )
  }

  // Move buttons: swap a part with its neighbour.
  const moveToken = (from: number, to: number) => {
    const ids = tokenSegments.map((s) => s.id)
    ;[ids[from], ids[to]] = [ids[to], ids[from]]
    reorderTokens(ids)
  }

  // Drag-and-drop: reorder the parts. The separator / reset-cycle entries are
  // not shown as parts, so they stay where they are in the list.
  const reorderTokens = (orderedIds: string[]) => {
    const byId = new Map(tokenSegments.map((s) => [s.id, s]))
    const queue = orderedIds
      .map((id) => byId.get(id))
      .filter((s): s is PrefixSegment => Boolean(s))
    let next = 0
    setPrefixSegments(
      prefixSegments.map((s) =>
        s.key === 'seperator' || s.key === 'reset' ? s : (queue[next++] ?? s),
      ),
    )
  }

  // AP workflows (built around an AP_AGENT node) default their Requests
  // tabs to Invoices/Exceptions/Processed instead of Inbox/Sent/Completed.
  const isAccountsPayable = nodes.some((node) => {
    const data = (node.data || {}) as Record<string, unknown>
    return normalizeNodeToolType(data.toolType) === NODE_TOOL_TYPE.AP_AGENT
  })

  const statusOptions = [
    { id: 'draft', name: t`Draft` },
    { id: 'published', name: t`Published` },
  ]
  const v = settingsValidationErrors
  const settingsTabs: { fix: number; id: SettingsTab; label: string }[] = [
    {
      fix: [v?.name, v?.folder, v?.form].filter(Boolean).length,
      id: 'general',
      label: t`General`,
    },
    { fix: 0, id: 'number', label: t`Request number` },
    { fix: 0, id: 'views', label: t`Views` },
    {
      fix: (showBusinessHoursErrors ? 1 : 0) + (showSlaErrors ? 1 : 0),
      id: 'time',
      label: t`SLA & business hours`,
    },
    { fix: 0, id: 'people', label: t`People` },
  ]

  // Back from creating a folder: reopen General with it selected, once the workflow has loaded.
  const loadedNodes = useWorkflowStore((s) => s.loadedNodes)
  useEffect(() => {
    const trip = readFolderRoundTrip()
    if (!trip || !loadedNodes) return
    saveFolderRoundTrip(null)
    const store = useWorkflowStore.getState()
    store.openSettings('general')
    if (trip.folderId) store.setFolder(trip.folderId as unknown as number)
  }, [loadedNodes])

  // Back from the form builder: the same, with the published form selected.
  useEffect(() => {
    const trip = readFormRoundTrip()
    if (!trip || !loadedNodes) return
    saveFormRoundTrip(null)
    // A trip left over from a reload or a typed address is dropped.
    if (!trip.returning) return
    const store = useWorkflowStore.getState()
    store.openSettings('general')
    if (trip.formId) store.setForm(trip.formId as unknown as number)
  }, [loadedNodes])

  if (!isSettingsOpen) return null

  const folderField = (
    <div className='flex flex-col gap-1'>
      <InputSelect
        error={settingsValidationErrors?.folder}
        label='Folder'
        options={folderOptions}
        placeholder='Select'
        required={isFolderRequired}
        searchable
        value={
          folder
            ? {
                id: folder,
                name:
                  folderOptions.find((f: any) => f.id == folder)?.name || '',
              }
            : null
        }
        onChange={(val: any) => {
          setFolder(val?.id || null)
          if (settingsValidationErrors?.folder) {
            setSettingsValidationErrors({
              ...settingsValidationErrors,
              folder: undefined,
            })
          }
        }}
      />
      <button
        className='self-start text-13 font-medium text-primary-9 hover:underline'
        type='button'
        onClick={() => window.dispatchEvent(new Event(CREATE_FOLDER_EVENT))}
      >
        {t`Create a new folder`}
      </button>
    </div>
  )

  // Number of forms: one (the Form picker) or several (main form + extra forms).
  const formField = (
    <>
      {isFormRequired && (
        <MultiFormSettingsSection
          error={settingsValidationErrors?.multiForm}
          forms={workflowForms}
        />
      )}
      {!(isFormRequired && isMultiForm) && (
        <InputSelect
          error={settingsValidationErrors?.form}
          label='Form'
          options={mainFormOptions(workflowForms, form)}
          placeholder='Select'
          required={isFormRequired}
          searchable
          value={
            form
              ? {
                  id: form,
                  name:
                    workflowForms.find((f: any) => f.id == form)?.name || '',
                }
              : null
          }
          onChange={(val: any) => {
            setForm(val?.id || null)
            if (settingsValidationErrors?.form) {
              setSettingsValidationErrors({
                ...settingsValidationErrors,
                form: undefined,
              })
            }
          }}
        />
      )}
      {!(isFormRequired && isMultiForm) && (
        <button
          className='self-start text-13 font-medium text-primary-9 hover:underline'
          type='button'
          onClick={() => window.dispatchEvent(new Event(CREATE_FORM_EVENT))}
        >
          {t`Create a new form`}
        </button>
      )}
    </>
  )

  return (
    <div className='animate-slide-in-right relative flex h-full w-[var(--workflow-panel-width,40vw)] max-w-[85vw] min-w-[560px] shrink-0 flex-col border-l border-gray-3 bg-surface shadow-xl'>
      <PanelResizeHandle />
      {/* Header, tabs, cards and footer drawn like a step's panel (NodePanelShell). */}
      <header className='flex shrink-0 items-center gap-3 px-5 pt-4.5 pb-3.5'>
        <div className='flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary-2 text-primary-9'>
          <Icon className='size-5' name='lucide:settings' />
        </div>
        <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <h2 className='truncate font-poppins text-17 leading-snug font-semibold text-gray-13'>
            {t`Workflow settings`}
          </h2>
          <span className='truncate text-12 text-gray-10'>
            {workflowName || t`Untitled workflow`}
          </span>
        </div>
        <IconButton
          ariaLabel={t`Close settings`}
          color='gray'
          icon='lucide:x'
          size='lg'
          tooltip={t`Close settings`}
          variant='ghost'
          onClick={closeSettings}
        />
      </header>

      <div className='shrink-0 border-b border-gray-3'>
        <Tabs
          color='primary'
          listClassName='flex-nowrap gap-1 overflow-x-auto px-3 [scrollbar-width:none]'
          tabClassName='h-11 !px-2.5 whitespace-nowrap !text-wf-ink data-[active]:!text-wf-brand data-[active]:font-semibold'
          value={activeTab}
          onChange={(value) => value && setActiveTab(value as SettingsTab)}
        >
          {settingsTabs.map((tab) => (
            <Tab
              key={tab.id}
              value={tab.id}
              label={
                <span
                  className={cn(
                    'flex items-center gap-1.5',
                    tab.fix > 0 && 'text-wf-warning',
                  )}
                >
                  {tab.label}
                  {tab.fix > 0 ? (
                    <StepTag color='warning'>{t`Fix ${tab.fix}`}</StepTag>
                  ) : null}
                </span>
              }
            />
          ))}
        </Tabs>
      </div>

      <div
        className='animate-in fade-in flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto bg-surface-muted p-5 duration-200'
        key={activeTab}
        role='tabpanel'
      >
        {activeTab === 'general' && (
          <PanelCard
            description={t`Its name, a short name for request numbers, and whether it is live.`}
            title={t`About this workflow`}
          >
            {/* Name */}
            <Input
              error={settingsValidationErrors?.name}
              label='Name'
              value={workflowName}
              clearable
              required
              onChange={(val) => {
                setWorkflowName(val)
                if (settingsValidationErrors?.name) {
                  setSettingsValidationErrors({
                    ...settingsValidationErrors,
                    name: undefined,
                  })
                }
              }}
            />

            {/* Short Name: follows the name's first word until edited */}
            <div
              onBlur={() => setIsShortNameFocused(false)}
              onFocus={() => setIsShortNameFocused(true)}
            >
              <Input
                label='Short Name'
                placeholder={getDefaultShortName(workflowName) || 'Short name'}
                value={workflowShortName}
                clearable
                onChange={(val) => setWorkflowShortName(val)}
              />
            </div>

            <InputTextarea
              label={t`Description`}
              minRows={3}
              value={workflowDescription}
              autosize
              onChange={(value) => setWorkflowDescription(value)}
            />

            <div className='flex flex-col gap-2'>
              <span className='text-13 font-medium text-gray-13'>
                {t`Status`}
              </span>
              <InputSegmentedControl
                options={statusOptions}
                shape='rounded'
                value={
                  statusOptions.find(
                    (o) => o.id === String(workflowStatus).toLowerCase(),
                  ) ?? statusOptions[0]
                }
                onChange={(o) =>
                  setWorkflowStatus(o.id as typeof workflowStatus)
                }
              />
            </div>
          </PanelCard>
        )}

        {activeTab === 'general' && (
          <PanelCard
            description={t`What people fill in or upload to raise a request, and what the request list shows.`}
            title={t`How requests start`}
          >
            {/* Initiate Using */}
            <InputSelect
              label='Initiate Using'
              options={initiateOptions as any}
              placeholder='Select'
              required
              value={
                initiateOptions.find(
                  (o: any) =>
                    o.id === initiateUsing || o.id === currentInitiateType,
                ) || null
              }
              onChange={(val: any) => {
                setInitiateUsing(val?.id || 'DOCUMENT_FORM')
                if (
                  settingsValidationErrors?.folder ||
                  settingsValidationErrors?.form
                ) {
                  setSettingsValidationErrors({
                    ...settingsValidationErrors,
                    folder: undefined,
                    form: undefined,
                  })
                }
              }}
            />

            {/* Document & Form only: also offer the form on New Submission */}
            {currentInitiateType === 'DOCUMENT_FORM' && (
              <SettingSwitchRow
                checked={showFormOnInitiate}
                help={t`New Submission offers Upload or Use form side by side.`}
                title={t`Show form on initiate`}
                onChange={setShowFormOnInitiate}
              />
            )}

            {/* The required picker comes first: Form when requests start from a form only, Folder otherwise. */}
            {currentInitiateType === 'FORM' ? (
              <>
                {formField}
                {folderField}
              </>
            ) : (
              <>
                {folderField}
                {formField}
              </>
            )}

            {/* Field Selection */}
            <InputSelectMultiple
              label='Preview Selection'
              options={previewFieldOptions}
              placeholder='Search and select fields...'
              value={selectedPreviewOptions}
              clearable
              searchable
              description={
                showRepositoryFields
                  ? !folder
                    ? 'Select a Folder to load available fields'
                    : undefined
                  : !form
                    ? 'Select a Form to load available fields'
                    : undefined
              }
              onChange={handlePreviewValuesChange}
            />

            <InputSelect
              label='Request Title'
              options={titleFieldOptions}
              placeholder='Select field for request title...'
              clearable
              searchable
              value={
                requestTitleField
                  ? {
                      id: requestTitleField,
                      name:
                        titleFieldOptions.find(
                          (o) => o.id === requestTitleField,
                        )?.name || requestTitleField,
                    }
                  : null
              }
              onChange={(val: any) => setRequestTitleField(val?.id || null)}
            />
            {isMultiForm && !showRepositoryFields && (
              <p className='-mt-2 text-12 text-gray-10'>
                {t`Preview and request title use the main form's fields.`}
              </p>
            )}
          </PanelCard>
        )}

        {activeTab === 'number' && (
          <PanelCard
            description={t`How each request is numbered, for example AP-2026-0001.`}
            title={t`Request number`}
          >
            {/* Separator */}
            <InputSelect
              label='Separator'
              options={SEPARATOR_OPTIONS}
              placeholder='Select'
              value={SEPARATOR_OPTIONS.find((o) => o.id === separator) || null}
              onChange={(val) => setSeparator(String(val?.id || '-'))}
            />

            {/* Auto-increment toggle */}
            <div className='flex items-center justify-between'>
              <span className='text-13 font-medium text-gray-11'>
                Enable Auto-Increment
              </span>
              <InputSwitch
                checked={autoIncrementEnabled}
                onChange={toggleAutoIncrement}
              />
            </div>

            {/* Reset cycle */}
            {autoIncrementEnabled && (
              <InputSelect
                label='Reset Cycle'
                options={RESET_CYCLE_OPTIONS}
                placeholder='Select'
                value={
                  RESET_CYCLE_OPTIONS.find((o) => o.id === resetCycle) || null
                }
                onChange={(val) => setResetCycleValue(String(val?.id || ''))}
              />
            )}

            {/* Token list */}
            <div className='flex flex-col gap-2 border-t border-wf-line pt-3'>
              <span className='text-13 font-medium text-gray-13'>
                {t`Number parts`}
              </span>
              <NumberPartsDnd
                tokenIds={tokenSegments.map((s) => s.id)}
                onReorder={reorderTokens}
              >
                {tokenSegments.map((segment, index) => (
                  <NumberPartRow
                    id={segment.id}
                    key={segment.id}
                    onMoveDown={
                      index < tokenSegments.length - 1
                        ? () => moveToken(index, index + 1)
                        : undefined
                    }
                    onMoveUp={
                      index > 0 ? () => moveToken(index, index - 1) : undefined
                    }
                  >
                    <div className='flex min-w-0 flex-1 flex-col gap-2'>
                      <div>
                        <InputSelect
                          options={TOKEN_TYPE_OPTIONS}
                          placeholder='Select'
                          value={
                            TOKEN_TYPE_OPTIONS.find(
                              (o) => o.id === segment.key,
                            ) || null
                          }
                          onChange={(val) =>
                            updateToken(segment.id, {
                              key: String(val?.id || 'prefix'),
                              value: '',
                            })
                          }
                        />
                      </div>

                      <div>
                        {segment.key === 'prefix' && (
                          <Input
                            placeholder='Enter Prefix'
                            value={String(segment.value)}
                            onChange={(val) =>
                              updateToken(segment.id, { value: val })
                            }
                          />
                        )}
                        {segment.key === 'year' && (
                          <InputSelect
                            options={YEAR_OPTIONS}
                            placeholder='Select'
                            value={
                              YEAR_OPTIONS.find(
                                (o) => o.id === segment.value,
                              ) || null
                            }
                            onChange={(val) =>
                              updateToken(segment.id, {
                                value: String(val?.id || 'yyyy'),
                              })
                            }
                          />
                        )}
                        {segment.key === 'month' && (
                          <InputSelect
                            options={MONTH_OPTIONS}
                            placeholder='Select'
                            value={
                              MONTH_OPTIONS.find(
                                (o) => o.id === segment.value,
                              ) || null
                            }
                            onChange={(val) =>
                              updateToken(segment.id, {
                                value: String(val?.id || 'mm'),
                              })
                            }
                          />
                        )}
                        {segment.key === 'formColumn' && (
                          <InputSelectMultiple
                            options={previewFieldOptions}
                            placeholder='Select fields'
                            width={260}
                            clearable
                            searchable
                            wrapOptions
                            value={previewFieldOptions.filter((o) =>
                              String(segment.value)
                                .split(',')
                                .map((v) => v.trim())
                                .includes(String(o.id)),
                            )}
                            onChange={(options) =>
                              updateToken(segment.id, {
                                value: options
                                  .map((o) => String(o.id))
                                  .join(','),
                              })
                            }
                          />
                        )}
                        {segment.key === 'autoIncrement' && (
                          <InputNumber
                            max={7}
                            min={1}
                            placeholder='Enter no. of digits'
                            value={segment.value}
                            withControls
                            onChange={(val) =>
                              updateToken(segment.id, {
                                value: Number(val) || 1,
                              })
                            }
                          />
                        )}
                        {segment.key === 'currentDate' && (
                          <InputSelect
                            options={CURRENT_DATE_OPTIONS}
                            placeholder='Select'
                            value={
                              CURRENT_DATE_OPTIONS.find(
                                (o) => o.id === segment.value,
                              ) || null
                            }
                            onChange={(val) =>
                              updateToken(segment.id, {
                                value: String(val?.id || ''),
                              })
                            }
                          />
                        )}
                      </div>
                    </div>

                    <button
                      className='shrink-0 p-1.5 text-gray-8 transition-colors hover:text-red-9'
                      title='Remove part'
                      type='button'
                      onClick={() => removeToken(segment.id)}
                    >
                      <Icon className='h-4 w-4' name='lucide:x' />
                    </button>
                  </NumberPartRow>
                ))}
              </NumberPartsDnd>

              <button
                className='flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gray-6 py-2 text-13 font-medium text-gray-9 transition-all hover:border-primary-9 hover:bg-blue-2 hover:text-primary-11 active:scale-[0.99]'
                type='button'
                onClick={addToken}
              >
                <Icon className='h-4 w-4' name='lucide:plus' />
                <span>Add Part</span>
              </button>
            </div>

            {/* Live preview */}
            <div className='rounded-lg bg-gray-2 px-3 py-2 text-12 text-gray-11'>
              <span className='font-semibold'>{t`Looks like:`}</span>{' '}
              <span className='font-medium text-primary-11'>
                {formatPreview}
              </span>
            </div>
          </PanelCard>
        )}

        {activeTab === 'views' && (
          <PanelCard
            description={t`The columns and cards people see on the Kanban board.`}
            title={t`Kanban view`}
          >
            <KanbanViewSettingsSection
              cards={kanbanSettings}
              nodes={nodes}
              onChange={setKanbanSettings}
            />
          </PanelCard>
        )}

        {activeTab === 'views' && (
          <PanelCard
            description={t`The tabs on this workflow's request list.`}
            title={t`Request tabs`}
          >
            <RequestTabsSettingsSection
              isAccountsPayable={isAccountsPayable}
              nodes={nodes}
              tabs={requestTabs}
              onChange={setRequestTabs}
            />
          </PanelCard>
        )}

        {activeTab === 'views' && (
          <PanelCard
            description={t`Buttons on the request list that open a saved report, alone or grouped in a menu.`}
            title={t`Report buttons`}
          >
            <ListReportButtonsSettingsSection
              buttons={listReportButtons}
              onChange={setListReportButtons}
            />
          </PanelCard>
        )}

        {activeTab === 'time' && (
          <PanelCard
            description={t`The working days and hours deadlines count in.`}
            title={t`Business hours`}
          >
            <BusinessHoursSettingsSection
              showErrors={showBusinessHoursErrors}
              value={businessHours}
              onChange={setBusinessHours}
            />
          </PanelCard>
        )}

        {activeTab === 'time' && (
          <PanelCard
            description={t`How long a request may take from start to finish, and what happens when it runs late.`}
            title={t`Deadline for the whole request`}
          >
            <SLAConfiguration
              scope='workflow'
              showErrors={showSlaErrors}
              value={slaSettings}
              workflowStages={slaStageOptions}
              onChange={setSlaSettings}
            />
          </PanelCard>
        )}

        {activeTab === 'people' && (
          <PanelCard
            description={t`People who look after every request of this workflow.`}
            title={t`Coordinators and superusers`}
          >
            <InputSelectMultiple
              description='Users who coordinate requests of this workflow'
              label='Coordinator'
              options={userOptions}
              placeholder='Search users by email...'
              value={toUserOptions(coordinators)}
              clearable
              searchable
              onChange={(options) =>
                setCoordinators(options.map((option) => String(option.id)))
              }
            />
            <InputSelectMultiple
              description='Get every request raised after they are added, in their inbox at every stage, and can act on it'
              label='Superuser'
              options={userOptions}
              placeholder='Search users by email...'
              value={toUserOptions(superusers)}
              clearable
              searchable
              onChange={(options) =>
                setSuperusers(options.map((option) => String(option.id)))
              }
            />
          </PanelCard>
        )}
      </div>

      {/* Footer */}
      <footer className='flex shrink-0 items-center justify-end gap-2.5 border-t border-gray-3 bg-surface px-5 py-3.5'>
        <Button
          color='gray'
          variant='outline'
          onClick={() => {
            setSettingsValidationErrors(null)
            setSlaSettings(slaSnapshotRef.current)
            setBusinessHours(businessHoursSnapshotRef.current)
            setShowSlaErrors(false)
            setShowBusinessHoursErrors(false)
            closeSettings()
          }}
        >
          {t`Cancel`}
        </Button>
        <Button
          onClick={() => {
            const validation = validateWorkflowSettings({
              folder,
              form,
              initiateUsing,
              multiForm: useWorkflowStore.getState().multiForm,
              status: workflowStatus,
              workflowName,
            })
            if (!validation.isValid) {
              setSettingsValidationErrors(validation.errors)
              setActiveTab('general')
              showToast({
                message:
                  validation.firstError ||
                  'Please fill in all required workflow settings.',
                toastTitle: 'Required Fields',
                variant: 'default',
              })
              return
            }
            setSettingsValidationErrors(null)
            const hoursError = Object.values(
              validateBusinessHours(businessHours),
            )[0]
            if (hoursError) {
              setShowBusinessHoursErrors(true)
              setActiveTab('time')
              showToast({
                message: hoursError,
                toastTitle: 'Business Hours',
                variant: 'default',
              })
              return
            }
            setShowBusinessHoursErrors(false)
            businessHoursSnapshotRef.current = businessHours
            const slaError = firstSlaError(
              validateSlaSettings(
                slaSettings,
                'workflow',
                slaStageOptions.map((s) => String(s.id)),
              ),
            )
            if (slaError) {
              setShowSlaErrors(true)
              setActiveTab('time')
              showToast({
                message: slaError,
                toastTitle: 'Workflow SLA',
                variant: 'default',
              })
              return
            }
            setShowSlaErrors(false)
            slaSnapshotRef.current = slaSettings
            closeSettings()
          }}
        >
          {t`Save`}
        </Button>
      </footer>
    </div>
  )
}

export { WorkflowSettings }

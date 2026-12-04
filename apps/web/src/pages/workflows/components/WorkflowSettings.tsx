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
import InputLabel from '@/components/base/inputs/InputLabel'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSegmentedControl from '@/components/base/inputs/InputSegmentedControl'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Input from '@/components/base/inputs/InputText'
import SettingSwitchRow from '@/components/base/inputs/SettingSwitchRow'
import showToast from '@/components/base/toast/showToast'
import { folderApi } from '@/pages/folders/api/folderApi'
import { normalizeFieldKey } from '@/pages/folders/utils/repositoryFieldUtils'
import type { PrefixSegment } from '../stores/useWorkflowStore'
import useWorkflowStore from '../stores/useWorkflowStore'
import { validateBusinessHours } from '../utils/businessHours'
import { generateId } from '../utils/generateId'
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
import useDefaultSectionOpen from '../utils/useDefaultSectionOpen'
import {
  normalizeInitiateUsing,
  validateWorkflowSettings,
} from '../utils/validateWorkflowSettings'
import { getDefaultShortName } from '../utils/workflowShortName'
import PanelResizeHandle from './PanelResizeHandle'
import BusinessHoursSettingsSection from './settings/BusinessHoursSettingsSection'
import NumberPartsDnd, { NumberPartRow } from './settings/common/NumberPartsDnd'
import SettingsSection from './settings/common/SettingsSection'
import SLAConfiguration from './settings/common/SLAConfiguration'
import KanbanViewSettingsSection from './settings/KanbanViewSettingsSection'
import MultiFormSettingsSection from './settings/MultiFormSettingsSection'
import RequestTabsSettingsSection from './settings/RequestTabsSettingsSection'

/** A field of a multi-form workflow's other forms: saved by its id for both preview and title. */
type ConnectedFormField = { formName: string; id: string; label: string }

type PreviewField = {
  key: string
  label: string
  source: 'form' | 'repository'
}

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
  const defaultOpen = useDefaultSectionOpen()
  const [openGeneral, setOpenGeneral] = useState(defaultOpen)
  const [openConfiguration, setOpenConfiguration] = useState(false)
  const [openPeople, setOpenPeople] = useState(false)
  const [openRequestNumber, setOpenRequestNumber] = useState(false)
  const [openKanban, setOpenKanban] = useState(false)
  const [openRequestViews, setOpenRequestViews] = useState(false)
  const [openSla, setOpenSla] = useState(false)
  const [openBusinessHours, setOpenBusinessHours] = useState(false)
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
  const multiFormForms = useWorkflowStore((s) => s.multiForm.forms)
  const requestTitleFields = useWorkflowStore((s) => s.requestTitleFields)
  const setRequestTitleFields = useWorkflowStore((s) => s.setRequestTitleFields)
  const requestTitleMode = useWorkflowStore((s) => s.requestTitleMode)
  const setRequestTitleMode = useWorkflowStore((s) => s.setRequestTitleMode)
  const currentInitiateType = normalizeInitiateUsing(initiateUsing)
  const isFolderRequired =
    currentInitiateType === 'DOCUMENT' ||
    currentInitiateType === 'DOCUMENT_FORM'
  const isFormRequired =
    currentInitiateType === 'FORM' || currentInitiateType === 'DOCUMENT_FORM'

  // This panel is mounted before the workflow has loaded, so the sections are
  // re-applied each time it opens: all minimized when editing an existing
  // workflow, General open while a new one is being set up.
  useEffect(() => {
    if (!isSettingsOpen) return
    setOpenGeneral(useWorkflowStore.getState().workflowId === null)
    setOpenConfiguration(false)
    setOpenPeople(false)
    setOpenRequestNumber(false)
    setOpenKanban(false)
    setOpenRequestViews(false)
    setOpenSla(false)
    setOpenBusinessHours(false)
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
      if (settingsValidationErrors.name) {
        setOpenGeneral(true)
      }
      if (settingsValidationErrors.folder || settingsValidationErrors.form) {
        setOpenConfiguration(true)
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

  const { data: workflowFormsData } = useQuery(getWorkflowFormsQueryOptions())
  const { data: folderOptionsData } = useQuery(getRepositoriesQueryOptions())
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

  // Multi-form: the other forms' fields, so the title and preview can come from any form.
  const extraFormIds = useMemo(
    () =>
      isMultiForm && showFormFields
        ? multiFormForms.slice(1).map((f) => f.formId)
        : [],
    [isMultiForm, multiFormForms, showFormFields],
  )
  const formNameOf = (id: unknown) =>
    workflowForms.find((f: any) => String(f.id) === String(id))?.name || ''
  const { data: extraFormFields = [] } = useQuery<ConnectedFormField[]>({
    enabled: extraFormIds.length > 0,
    queryKey: ['workflow-preview-connected-form-fields', extraFormIds],
    queryFn: async () => {
      const perForm = await Promise.all(
        extraFormIds.map(async (formId) => {
          const response = await requestApi.getForm(formId as any)
          const formName = String(
            formNameOf(formId) || response?.name || response?.formName || '',
          )
          return fieldsOfFormJson(response?.formJson).map(
            (field: any): ConnectedFormField => ({
              formName,
              id: String(field.id),
              label: String(field.label || field.type),
            }),
          )
        }),
      )
      return perForm.flat()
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

  // Multi-form: options from every connected form, named "Form → Field". The first form keeps
  // its saved ids (label for preview, key for title); the other forms' fields use their field id.
  const firstFormName = isMultiForm ? formNameOf(multiFormForms[0]?.formId) : ''
  const withFormName = (formName: string, label: string) =>
    formName ? `${formName} → ${label}` : label
  const previewSelectionOptions: Option[] = useMemo(
    () =>
      isMultiForm && !showRepositoryFields
        ? [
            ...previewFieldOptions.map((o) => ({
              ...o,
              name: withFormName(firstFormName, String(o.name)),
            })),
            ...extraFormFields.map((f) => ({
              id: f.id,
              name: withFormName(f.formName, f.label),
            })),
          ]
        : previewFieldOptions,

    [
      extraFormFields,
      firstFormName,
      isMultiForm,
      previewFieldOptions,
      showRepositoryFields,
    ],
  )
  const titleSelectionOptions: Option[] = useMemo(
    () =>
      isMultiForm && !showRepositoryFields
        ? [
            ...titleFieldOptions.map((o) => ({
              ...o,
              name: withFormName(firstFormName, String(o.name)),
            })),
            ...extraFormFields.map((f) => ({
              id: f.id,
              name: withFormName(f.formName, f.label),
            })),
          ]
        : titleFieldOptions,

    [
      extraFormFields,
      firstFormName,
      isMultiForm,
      showRepositoryFields,
      titleFieldOptions,
    ],
  )
  const titleModeOptions: Option[] = [
    { id: 'FIRST', name: 'Use the first' },
    { id: 'JOIN', name: 'Join them' },
  ]
  const selectedTitleOptions = useMemo(
    () =>
      requestTitleFields.map(
        (id) =>
          titleSelectionOptions.find((o) => String(o.id) === id) ?? {
            id,
            name: id,
          },
      ),
    [requestTitleFields, titleSelectionOptions],
  )

  const selectedPreviewOptions = useMemo(
    () =>
      previewSelectionOptions.filter((option) =>
        previewValues.includes(String(option.id)),
      ),
    [previewSelectionOptions, previewValues],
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

  if (!isSettingsOpen) return null

  return (
    <div className='animate-slide-in-right relative flex h-full w-[var(--workflow-panel-width,560px)] max-w-[85vw] shrink-0 flex-col border-l border-gray-3 bg-surface shadow-xl'>
      <PanelResizeHandle />
      {/* Header */}
      <div className='flex items-center justify-between border-b border-gray-2 px-4 py-3'>
        <h2 className='text-15/5 font-semibold text-gray-13'>Settings</h2>
        <IconButton
          color='gray'
          icon='lucide:x'
          variant='ghost'
          onClick={closeSettings}
        />
      </div>

      {/* Content */}
      <div className='flex-1 space-y-1 overflow-y-auto px-4 pt-2 pb-4'>
        <SettingsSection
          icon='lucide:settings-2'
          isOpen={openGeneral}
          title='General'
          variant='premium'
          onToggle={() => setOpenGeneral(!openGeneral)}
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

          {/* Description */}
          <div>
            <label className='mb-2 block text-13 font-medium text-gray-11'>
              Description
            </label>
            <div className='relative'>
              <textarea
                className='min-h-[80px] w-full resize-none rounded-md border border-gray-6 bg-transparent px-3 py-2 text-13 font-medium text-gray-12 outline-none placeholder:font-normal placeholder:text-gray-8 focus:border-primary-8 focus:ring-2 focus:ring-primary-6'
                value={workflowDescription}
                onChange={(e) => setWorkflowDescription(e.target.value)}
              />
              <div
                className='absolute right-2 bottom-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-green-9 text-white'
                title='Save description'
              >
                <Icon className='h-3 w-3' name='lucide:save' />
              </div>
            </div>
          </div>

          {/* Status */}
          <div>
            <label className='mb-2 block text-13 font-medium text-gray-11'>
              Status
            </label>
            <div className='flex rounded-lg border border-gray-3 bg-surface-muted p-1'>
              {[
                { id: 'draft', label: 'Draft' },
                { id: 'published', label: 'Published' },
              ].map((opt) => {
                const active = String(workflowStatus).toLowerCase() === opt.id
                return (
                  <button
                    key={opt.id}
                    type='button'
                    className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-all duration-200 ${
                      active
                        ? 'bg-primary-9 text-white shadow-sm'
                        : 'text-gray-9 hover:bg-surface/50 hover:text-gray-12'
                    }`}
                    onClick={() => setWorkflowStatus(opt.id as any)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>
        </SettingsSection>

        <SettingsSection
          icon='lucide:sliders-horizontal'
          isOpen={openConfiguration}
          title='Configuration'
          variant='premium'
          onToggle={() => setOpenConfiguration(!openConfiguration)}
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

          {/* Folder */}
          <InputSelect
            error={settingsValidationErrors?.folder}
            label='Folder'
            options={folderOptions}
            placeholder='Select'
            required={isFolderRequired}
            value={
              folder
                ? {
                    id: folder,
                    name:
                      folderOptions.find((f: any) => f.id == folder)?.name ||
                      '',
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

          {/* Number of forms: one (today's Form picker) or several */}
          {isFormRequired && (
            <MultiFormSettingsSection
              error={settingsValidationErrors?.multiForm}
              forms={workflowForms}
            />
          )}

          {/* Form */}
          {!(isFormRequired && isMultiForm) && (
            <InputSelect
              error={settingsValidationErrors?.form}
              label='Form'
              options={workflowForms}
              placeholder='Select'
              required={isFormRequired}
              value={
                form
                  ? {
                      id: form,
                      name:
                        workflowForms.find((f: any) => f.id == form)?.name ||
                        '',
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

          {/* Field Selection */}
          <InputSelectMultiple
            label='Preview Selection'
            options={previewSelectionOptions}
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

          {isMultiForm && !showRepositoryFields ? (
            <div className='flex flex-col gap-3'>
              <InputSelectMultiple
                description='The first field with a value is used, else the request number.'
                label='Request Title'
                options={titleSelectionOptions}
                placeholder='Select fields for request title...'
                value={selectedTitleOptions}
                clearable
                searchable
                onChange={(options: Option[]) =>
                  setRequestTitleFields(options.map((o) => String(o.id)))
                }
              />
              {requestTitleFields.length > 1 && (
                <div className='animate-in fade-in flex flex-col gap-1.5 duration-200'>
                  <InputLabel label='When more than one field has a value' />
                  <InputSegmentedControl
                    options={titleModeOptions}
                    value={
                      titleModeOptions.find((o) => o.id === requestTitleMode) ??
                      titleModeOptions[0]
                    }
                    onChange={(o) =>
                      setRequestTitleMode(o?.id === 'JOIN' ? 'JOIN' : 'FIRST')
                    }
                  />
                  <span className='text-12 text-gray-10'>
                    {requestTitleMode === 'JOIN'
                      ? 'Example: Asha Kumar - TN 01 AB 1234'
                      : 'Example: Asha Kumar (the first field in the list wins)'}
                  </span>
                </div>
              )}
            </div>
          ) : (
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
          )}
        </SettingsSection>

        <SettingsSection
          icon='lucide:hash'
          isOpen={openRequestNumber}
          title='Request Number Format'
          variant='premium'
          onToggle={() => setOpenRequestNumber(!openRequestNumber)}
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
          <div className='space-y-2 rounded-xl bg-surface p-3 shadow-sm'>
            <span className='text-13 font-medium text-gray-11'>
              Number Parts
            </span>
            <NumberPartsDnd
              tokenIds={tokenSegments.map((s) => s.id)}
              onReorder={reorderTokens}
            >
              {tokenSegments.map((segment) => (
                <NumberPartRow id={segment.id} key={segment.id}>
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
                            YEAR_OPTIONS.find((o) => o.id === segment.value) ||
                            null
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
                            MONTH_OPTIONS.find((o) => o.id === segment.value) ||
                            null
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
                              value: options.map((o) => String(o.id)).join(','),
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
                            updateToken(segment.id, { value: Number(val) || 1 })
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
          <div className='rounded-xl bg-surface p-3 text-13 font-medium text-gray-11 shadow-sm'>
            Format : <span className='text-primary-9'>{formatPreview}</span>
          </div>
        </SettingsSection>

        <SettingsSection
          icon='lucide:columns-3'
          isOpen={openKanban}
          title='Kanban View Settings'
          variant='premium'
          onToggle={() => setOpenKanban(!openKanban)}
        >
          <KanbanViewSettingsSection
            cards={kanbanSettings}
            nodes={nodes}
            onChange={setKanbanSettings}
          />
        </SettingsSection>

        <SettingsSection
          icon='lucide:layout-list'
          isOpen={openRequestViews}
          title='Manage Request Tabs'
          variant='premium'
          onToggle={() => setOpenRequestViews(!openRequestViews)}
        >
          <RequestTabsSettingsSection
            isAccountsPayable={isAccountsPayable}
            nodes={nodes}
            tabs={requestTabs}
            onChange={setRequestTabs}
          />
        </SettingsSection>

        <SettingsSection
          icon='lucide:calendar-clock'
          isOpen={openBusinessHours || showBusinessHoursErrors}
          title='Business Hours'
          variant='premium'
          onToggle={() => setOpenBusinessHours(!openBusinessHours)}
        >
          <BusinessHoursSettingsSection
            showErrors={showBusinessHoursErrors}
            value={businessHours}
            onChange={setBusinessHours}
          />
        </SettingsSection>

        <SettingsSection
          icon='lucide:timer'
          isOpen={openSla || showSlaErrors}
          title='SLA'
          variant='premium'
          onToggle={() => setOpenSla(!openSla)}
        >
          <SLAConfiguration
            scope='workflow'
            showErrors={showSlaErrors}
            value={slaSettings}
            workflowStages={slaStageOptions}
            onChange={setSlaSettings}
          />
        </SettingsSection>

        <SettingsSection
          icon='lucide:users'
          isOpen={openPeople}
          title='Coordinator & Superuser'
          variant='premium'
          onToggle={() => setOpenPeople(!openPeople)}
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
        </SettingsSection>
      </div>

      {/* Footer */}
      <div className='flex items-center justify-end gap-3 border-t border-gray-2 bg-gray-1 px-6 py-4'>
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
          Cancel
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
              if (validation.failedSection === 'general') {
                setOpenGeneral(true)
              } else {
                setOpenConfiguration(true)
              }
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
              setOpenBusinessHours(true)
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
              setOpenSla(true)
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
          Save
        </Button>
      </div>
    </div>
  )
}

export { WorkflowSettings }

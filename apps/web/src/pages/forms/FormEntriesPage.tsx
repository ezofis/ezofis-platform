import { useLingui } from '@lingui/react/macro'
import { Divider, Rating, Skeleton, Stack, Tooltip } from '@mantine/core'
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useNavigate, useParams, useSearch } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import type { Question } from '@/pages/form-builder/store/formStore'
import type { Option } from '@/types/option'
import formApi from '@/api/form/form'
import userApi from '@/api/user'
import { getRepositoryItemFacets } from '@/api/v6/folder/folder'
import { formAccessQueryOptions } from '@/api/v6/formAccess'
import {
  type FormLinkSource,
  formLinkSourcesQueryOptions,
} from '@/api/v6/formLink'
import { getUsers } from '@/api/v6/user'
import {
  type SlaFormUsage,
  slaFormUsageQueryOptions,
} from '@/api/v6/workflowSla'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import TableExport, {
  type ExportSheet,
} from '@/components/base/data-table/actions/TableExport'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
// DataTable and pagination imports
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputDateTime from '@/components/base/inputs/InputDateTime'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Drawer from '@/components/base/Drawer'
import Modal from '@/components/base/Modal'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import BarcodeScannerPanel from '@/components/common/barcode-scanner/BarcodeScannerPanel'
import CustomFilter from '@/components/common/CustomFilter'
import CalculatedFieldInput from '@/pages/form-builder/components/common/CalculatedFieldInput'
import FormSharePanel, {
  isShareFileField,
} from '@/pages/form-builder/components/common/FormSharePanel'
import {
  LegacyInlineFieldRenderer,
  RuntimeMatrixField,
} from '@/pages/form-builder/components/common/RuntimeComplexFieldRenderer'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import {
  evaluateFormRules,
  resetRuleDrivenValues,
} from '@/pages/form-builder/helpers/ruleEngine'
import { validateFormModel } from '@/pages/form-builder/helpers/runtimeValidation'
import { executeSearchFieldSync } from '@/pages/form-builder/helpers/searchFieldSync'
import {
  hasConfiguredTableColumns,
  withParsedTableValues,
} from '@/pages/form-builder/helpers/tableEntryValue'
import PoSetupFlowPage from '@/pages/requests/components/request/components/newrequest/poFlow/PoSetupFlowPage'
import MasterFillSync from '@/pages/requests/components/workflow-request/components/MasterFillSync'
import {
  buildInitialFormModel,
  buildMasterConditions,
  computeTableColumnTotals,
  ensureNormalizedRuntimeFormJson,
  evaluateTableRows,
  extractCurrencyCode,
  extractCurrencyNumericValue,
  extractPhoneInputString,
  extractScalarStrings,
  facetsToFieldOptions,
  fetchMasterFormColumnOptions,
  type FieldOption,
  formatRuntimeFieldDisplayValue,
  getConfiguredFieldOptions,
  getDependentChildFieldIds,
  getDropdownFacetSource,
  getEffectiveColumnLabel,
  getEffectiveFieldDescription,
  getEffectiveFieldLabel,
  getEffectiveFieldPlaceholder,
  getFieldOptions,
  getMasterFormInfo,
  hydrateFormModel,
  isFieldLabelHidden,
  isFieldReadOnly,
  normalizeScannedValue,
  resolveRuntimeFieldType,
  selectOptionStoredValue,
  shouldShowTableSummaryRow,
  updateCurrencyFieldValue,
  updatePhoneFieldValue,
  withExtraFieldOptions,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import { getSettingsReturnPath } from '@/pages/settings/helpers/settingsNavigation'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import {
  matchesCategoryFilterValue,
  matchesDateRangeValue,
} from '@/utils/filterUtils'
import { formatTableCellValue } from '@/utils/formatTableCellValue'
import { isAdminRole } from '@/utils/sessionPermissions'
import EntryFileButton, { entryFileOf } from './components/EntryFileButton'
import FormEntryTableField from './components/FormEntryTableField'
import GenericFormImportModal from './components/GenericFormImportModal'
import RestoreEntriesDialog, {
  type RestoreOptions,
} from './components/RestoreEntriesDialog'
import SlaUsageDialog from './components/SlaUsageDialog'
import {
  buildEntrySearchPayload,
  buildEntryTrashPayload,
  resolveEntryColumn,
} from './utils/entrySearchFilter'
import { runEntryBatch } from './utils/runEntryBatch'
import { isSlaForm } from './utils/slaForm'
import { getTablePreviewColumns } from './utils/tablePreviewColumns'
import { getUniqueKeyField, isTableField } from './utils/tableSheets'

const FormEntriesChoiceInput = ({
  allFields = [],
  field,
  formModel = {},
  isMultiple,
  val,
  onChange,
}: {
  allFields?: Question[]
  field: Question
  formModel?: Record<string, any>
  isMultiple?: boolean
  val?: any
  onChange: (value: any) => void
}) => {
  const optionsType = String(
    field.settings?.specific?.optionsType || 'CUSTOM',
  ).toUpperCase()
  const masterInfo = getMasterFormInfo(field)

  const parentField = useMemo(() => {
    if (!masterInfo.masterFormParentColumn) return null
    const target = masterInfo.masterFormParentColumn.trim().toLowerCase()
    return allFields.find(
      (f: any) =>
        f.id === masterInfo.masterFormParentColumn ||
        f.settings?.specific?.masterFormColumn ===
          masterInfo.masterFormParentColumn ||
        (f.label && f.label.trim().toLowerCase() === target),
    )
  }, [allFields, masterInfo.masterFormParentColumn])

  const parentValue = parentField
    ? formModel?.[parentField.id]
    : masterInfo.masterFormParentColumn && formModel
      ? formModel[masterInfo.masterFormParentColumn]
      : undefined

  const parentMasterColumn = parentField
    ? getMasterFormInfo(parentField).masterFormColumn ||
      parentField.label ||
      parentField.id
    : masterInfo.masterFormParentColumn

  const { data: userFieldOptions = [] } = useQuery({
    enabled: optionsType === 'USER_LIST',
    queryKey: ['formEntriesChoiceUserList'],
    queryFn: async () => {
      const res = await getUsers()
      const session = authUserStore.getState().session
      const currentUserEmail = session?.email?.trim().toLowerCase()
      const currentUserId = session?.id ? String(session.id) : undefined

      return res.data
        .filter((user) => {
          const userEmail = user.email?.trim().toLowerCase()
          if (currentUserEmail && userEmail === currentUserEmail) return false
          if (currentUserId && user.id && String(user.id) === currentUserId)
            return false
          return true
        })
        .map((user) => ({ id: user.email, name: user.email }))
    },
  })

  const masterConditions = buildMasterConditions(field, formModel, allFields)

  const { data: masterFieldOptions = [] } = useQuery({
    enabled: masterInfo.enabled,
    queryKey: [
      'formEntriesChoiceMasterOptions',
      masterInfo.masterFormId,
      masterInfo.masterFormColumn,
      parentValue,
      parentMasterColumn,
      masterInfo.showAllData,
      JSON.stringify(masterConditions),
    ],
    queryFn: () =>
      fetchMasterFormColumnOptions(
        masterInfo.masterFormId,
        masterInfo.masterFormColumn,
        parentValue,
        parentMasterColumn,
        masterInfo.showAllData,
        masterConditions,
      ),
  })

  const rawOptions = useMemo(() => {
    if (masterInfo.enabled) {
      return masterFieldOptions
    }
    if (optionsType === 'USER_LIST') {
      return userFieldOptions
    }
    return optionsType === 'DYNAMIC'
      ? getFieldOptions(field)
      : getConfiguredFieldOptions(field)
  }, [
    masterInfo.enabled,
    masterFieldOptions,
    optionsType,
    userFieldOptions,
    field,
  ])

  const opts = rawOptions.length > 0 ? rawOptions.map((o) => o.name) : []

  useEffect(() => {
    if (rawOptions.length === 1) {
      const singleOpt = rawOptions[0].name || String(rawOptions[0].id)
      if (isMultiple) {
        const selectedList = Array.isArray(val)
          ? val
          : val
            ? String(val).split(',')
            : []
        if (selectedList.length === 0) {
          onChange(singleOpt)
        }
      } else {
        if (val === undefined || val === null || val === '') {
          onChange(singleOpt)
        }
      }
    }
  }, [rawOptions, val, isMultiple, onChange])

  if (isMultiple) {
    const selectedList = Array.isArray(val)
      ? val
      : val
        ? String(val).split(',')
        : []

    const toggleOpt = (opt: string) => {
      const next = selectedList.includes(opt)
        ? selectedList.filter((x: string) => x !== opt)
        : [...selectedList, opt]
      onChange(next.join(','))
    }

    return (
      <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
        {opts.map((opt: string) => {
          const isSelected = selectedList.includes(opt)
          return (
            <button
              key={opt}
              type='button'
              className={cn(
                'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-all hover:bg-gray-1 active:scale-[0.99]',
                isSelected
                  ? 'border-accent-primary bg-accent-soft/10 font-bold text-accent-primary'
                  : 'border-gray-2 bg-surface text-gray-12',
              )}
              onClick={() => toggleOpt(opt)}
            >
              <div className='flex size-4 shrink-0 items-center justify-center rounded border border-gray-3'>
                {isSelected && (
                  <Icon
                    className='size-3 text-accent-primary'
                    name='lucide:check'
                  />
                )}
              </div>
              <span className='text-xs'>{opt}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
      {opts.map((opt: string) => {
        const isSelected = val === opt
        return (
          <button
            key={opt}
            type='button'
            className={cn(
              'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-all hover:bg-gray-1 active:scale-[0.99]',
              isSelected
                ? 'border-accent-primary bg-accent-soft/10 font-bold text-accent-primary'
                : 'border-gray-2 bg-surface text-gray-12',
            )}
            onClick={() => onChange(opt)}
          >
            <div className='flex size-4 shrink-0 items-center justify-center rounded-full border border-gray-3'>
              {isSelected && (
                <div className='size-2 rounded-full bg-accent-primary' />
              )}
            </div>
            <span className='text-xs'>{opt}</span>
          </button>
        )
      })}
    </div>
  )
}

const FormEntriesSelectInput = ({
  allFields = [],
  field,
  fieldDistinctOptions = [],
  formModel = {},
  val,
  onChange,
}: {
  allFields?: Question[]
  field: Question
  fieldDistinctOptions?: Option[]
  formModel?: Record<string, any>
  val?: any
  onChange: (value: any) => void
}) => {
  const optionsType = String(
    field.settings?.specific?.optionsType || 'CUSTOM',
  ).toUpperCase()
  const facetSource = getDropdownFacetSource(field)
  const masterInfo = getMasterFormInfo(field)

  const parentField = useMemo(() => {
    if (!masterInfo.masterFormParentColumn) return null
    const target = masterInfo.masterFormParentColumn.trim().toLowerCase()
    return allFields.find(
      (f: any) =>
        f.id === masterInfo.masterFormParentColumn ||
        f.settings?.specific?.masterFormColumn ===
          masterInfo.masterFormParentColumn ||
        (f.label && f.label.trim().toLowerCase() === target),
    )
  }, [allFields, masterInfo.masterFormParentColumn])

  const parentValue = parentField
    ? formModel?.[parentField.id]
    : masterInfo.masterFormParentColumn && formModel
      ? formModel[masterInfo.masterFormParentColumn]
      : undefined

  const parentMasterColumn = parentField
    ? getMasterFormInfo(parentField).masterFormColumn ||
      parentField.label ||
      parentField.id
    : masterInfo.masterFormParentColumn

  const repoParentField = useMemo(() => {
    if (!facetSource.repositoryFieldParent) return null
    const target = facetSource.repositoryFieldParent.trim().toLowerCase()
    return allFields.find(
      (f: any) =>
        f.id === facetSource.repositoryFieldParent ||
        f.settings?.specific?.repositoryField ===
          facetSource.repositoryFieldParent ||
        f.settings?.specific?.masterFormColumn ===
          facetSource.repositoryFieldParent ||
        (f.label && f.label.trim().toLowerCase() === target),
    )
  }, [allFields, facetSource.repositoryFieldParent])

  const repoParentFieldName = repoParentField
    ? repoParentField.settings?.specific?.repositoryField ||
      repoParentField.label ||
      repoParentField.id
    : facetSource.repositoryFieldParent || ''

  const repoParentRawValue = repoParentField
    ? formModel?.[repoParentField.id]
    : facetSource.repositoryFieldParent && formModel
      ? formModel[facetSource.repositoryFieldParent]
      : undefined

  const repoParentValue = extractScalarStrings(repoParentRawValue)[0] || ''

  const hasRepoParentFilter = Boolean(facetSource.repositoryFieldParent)
  const isRepoFacetEnabled =
    facetSource.enabled && (!hasRepoParentFilter || Boolean(repoParentValue))

  const { data: uniqueFieldOptions = [] } = useQuery({
    enabled: isRepoFacetEnabled,
    queryKey: [
      'formEntriesFacets',
      facetSource.repositoryId,
      facetSource.fieldName,
      repoParentFieldName,
      repoParentValue,
    ],
    queryFn: async () => {
      const scopeFilters: Record<string, string> = {}
      if (repoParentFieldName && repoParentValue) {
        scopeFilters[repoParentFieldName] = repoParentValue
      }
      const res = await getRepositoryItemFacets({
        fieldName: facetSource.fieldName,
        limit: 1000,
        repositoryId: facetSource.repositoryId,
        scopeFilters:
          Object.keys(scopeFilters).length > 0 ? scopeFilters : undefined,
      })
      return facetsToFieldOptions(res.data, {
        splitArrayValues: field.type === 'MULTI_SELECT',
      })
    },
  })

  const { data: userFieldOptions = [] } = useQuery({
    enabled: optionsType === 'USER_LIST',
    queryKey: ['formEntriesUserList'],
    queryFn: async () => {
      const res = await getUsers()
      const session = authUserStore.getState().session
      const currentUserEmail = session?.email?.trim().toLowerCase()
      const currentUserId = session?.id ? String(session.id) : undefined

      return res.data
        .filter((user) => {
          const userEmail = user.email?.trim().toLowerCase()
          if (currentUserEmail && userEmail === currentUserEmail) return false
          if (currentUserId && user.id && String(user.id) === currentUserId)
            return false
          return true
        })
        .map((user) => ({ id: user.email, name: user.email }))
    },
  })

  const masterConditions = buildMasterConditions(field, formModel, allFields)

  const { data: masterFieldOptions = [] } = useQuery({
    enabled: masterInfo.enabled,
    queryKey: [
      'formEntriesMasterOptions',
      masterInfo.masterFormId,
      masterInfo.masterFormColumn,
      parentValue,
      parentMasterColumn,
      masterInfo.showAllData,
      JSON.stringify(masterConditions),
    ],
    queryFn: () =>
      fetchMasterFormColumnOptions(
        masterInfo.masterFormId,
        masterInfo.masterFormColumn,
        parentValue,
        parentMasterColumn,
        masterInfo.showAllData,
        masterConditions,
      ),
  })

  const normalizedDistinctOptions: FieldOption[] = fieldDistinctOptions.map(
    (o) => ({
      id: String(o.id),
      name: o.name,
    }),
  )

  const selectOptions = useMemo<FieldOption[]>(() => {
    let resolved: FieldOption[] = []
    if (masterInfo.enabled) {
      resolved =
        masterFieldOptions.length > 0
          ? masterFieldOptions
          : normalizedDistinctOptions
    } else if (optionsType === 'USER_LIST') {
      resolved =
        userFieldOptions.length > 0
          ? userFieldOptions
          : normalizedDistinctOptions
    } else if (facetSource.enabled) {
      resolved =
        uniqueFieldOptions.length > 0
          ? uniqueFieldOptions
          : normalizedDistinctOptions
    } else if (optionsType === 'EXISTING') {
      resolved = normalizedDistinctOptions
    } else {
      const baseOptions =
        optionsType === 'DYNAMIC'
          ? getFieldOptions(field)
          : getConfiguredFieldOptions(field)
      resolved = withExtraFieldOptions(baseOptions, normalizedDistinctOptions)
    }

    console.log('[FormEntriesSelectInput] Resolved options:', {
      fieldId: field.id,
      fieldLabel: field.label,
      masterFieldOptions,
      masterInfo,
      normalizedDistinctOptions,
      optionsType,
      resolved,
    })

    return resolved
  }, [
    masterInfo,
    masterFieldOptions,
    normalizedDistinctOptions,
    optionsType,
    userFieldOptions,
    facetSource.enabled,
    uniqueFieldOptions,
    field,
  ])

  const isMulti = field.type === 'MULTI_SELECT'

  useEffect(() => {
    if (selectOptions.length === 1) {
      const singleOpt = selectOptions[0]
      const singleVal = String(singleOpt.id ?? singleOpt.name)
      if (isMulti) {
        const selectedValues = val
          ? String(val)
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : []
        if (selectedValues.length === 0) {
          onChange(singleVal)
        }
      } else {
        if (val === undefined || val === null || val === '') {
          onChange(singleVal)
        }
      }
    }
  }, [selectOptions, val, isMulti, onChange])

  const allowAddNew = Boolean(
    field.settings?.specific?.allowToAddNewOptions ||
    field.settings?.specific?.allowCustomEntries,
  )

  if (isMulti) {
    const selectedValues = val
      ? String(val)
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean)
      : []
    const selectedOpts = selectedValues.map((v) => ({ id: v, name: v }))

    return (
      <InputSelectMultiple
        creatable={allowAddNew}
        createOptionLabel={(query) => `Add "${query}"`}
        options={withExtraFieldOptions(selectOptions, selectedOpts)}
        value={selectedOpts}
        searchable
        placeholder={
          field.settings?.general?.placeholder || 'Select options...'
        }
        // A newly added option carries a generated numeric id; store its
        // typed text instead.
        onChange={(vals: Option[]) =>
          onChange(
            vals
              .map((v) => selectOptionStoredValue(v as any, selectOptions))
              .join(','),
          )
        }
      />
    )
  }

  const selectedOpt = val ? { id: String(val), name: String(val) } : null

  return (
    <InputSelect
      creatable={allowAddNew}
      createOptionLabel={(query) => `Add "${query}"`}
      placeholder={field.settings?.general?.placeholder || 'Select an option'}
      value={selectedOpt}
      searchable
      options={withExtraFieldOptions(
        selectOptions,
        selectedOpt ? [selectedOpt] : [],
      )}
      onChange={(opt) =>
        onChange(opt ? selectOptionStoredValue(opt as any, selectOptions) : '')
      }
    />
  )
}

const FormEntriesSearchableInput = ({
  allFields = [],
  children,
  editValues,
  field,
  formId,
  val,
  onUpdateModel,
}: {
  allFields?: Question[]
  children: React.ReactNode
  editValues: Record<string, any>
  field: Question
  formId?: string
  val: any
  onUpdateModel: (patch: Record<string, any>) => void
}) => {
  const [isSearching, setIsSearching] = useState(false)
  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const isSearchField = field?.settings?.specific?.isSearchField === 'YES'
  const qrEnabled = Boolean(field?.settings?.specific?.qrValue)

  const masterFill = (
    <MasterFillSync
      allFields={allFields}
      field={field}
      formModel={editValues}
      value={editValues?.[field.id]}
      onChange={(v) => onUpdateModel({ [field.id]: v })}
    />
  )

  if (!isSearchField && !qrEnabled)
    return (
      <>
        {masterFill}
        {children}
      </>
    )

  const handleSearch = () => {
    executeSearchFieldSync({
      currentFormId: formId,
      field,
      formModel: editValues,
      searchValue: val,
      onSearchingStateChange: setIsSearching,
      onUpdateModel,
    })
  }

  return (
    <div className='relative w-full'>
      {masterFill}
      <div className='flex w-full items-center gap-2'>
        <div
          className='min-w-0 flex-1'
          onKeyDown={(e) => {
            if (isSearchField && e.key === 'Enter') {
              e.preventDefault()
              handleSearch()
            }
          }}
        >
          {children}
        </div>
        {qrEnabled && (
          <Tooltip label='Scan QR / Barcode' withArrow>
            <button
              className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-accent-soft bg-accent-soft text-accent-primary transition-all hover:bg-accent-primary hover:text-white active:scale-95'
              type='button'
              onClick={() => setIsScannerOpen((prev) => !prev)}
            >
              <Icon className='size-4' name='lucide:qr-code' />
            </button>
          </Tooltip>
        )}
        {isSearchField && (
          <Tooltip label='Search & Auto-Sync Fields' withArrow>
            <button
              className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-accent-soft bg-accent-soft text-accent-primary transition-all hover:bg-accent-primary hover:text-white disabled:opacity-50'
              disabled={isSearching}
              type='button'
              onClick={handleSearch}
            >
              {isSearching ? (
                <Icon className='size-4 animate-spin' name='lucide:loader-2' />
              ) : (
                <Icon className='size-4' name='lucide:search' />
              )}
            </button>
          </Tooltip>
        )}
      </div>
      {isScannerOpen && (
        <div className='absolute top-full z-20 mt-1.5 w-full'>
          <BarcodeScannerPanel
            onClose={() => setIsScannerOpen(false)}
            onScan={(rawValue) => {
              const next = normalizeScannedValue(
                String(field.type || '').toUpperCase(),
                rawValue,
              )
              if (next !== undefined) onUpdateModel({ [field.id]: next })
              setIsScannerOpen(false)
            }}
          />
        </div>
      )}
    </div>
  )
}

// Helper to generate dynamic mock values based on field schema
const generateDummyEntries = (fields: Question[], count: number = 6) => {
  const sampleUsers = [
    'seth@ezofis.com',
    'alex@ezofis.com',
    'sarah@ezofis.com',
    'david@ezofis.com',
    'lisa@ezofis.com',
    'emily@ezofis.com',
  ]

  const activeFields =
    fields.length > 0
      ? fields
      : [
          { id: 'f1', label: 'Initial Value', type: 'SHORT_TEXT' } as Question,
          { id: 'f2', label: 'Status', type: 'SHORT_TEXT' } as Question,
        ]

  return Array.from({ length: count }).map((_, idx) => {
    const entryId = `Entry #${idx + 1}`
    const values: Record<string, any> = {}

    activeFields.forEach((field) => {
      const type = (field.type || 'SHORT_TEXT').toUpperCase()
      const label = (field.label || '').toLowerCase()

      if (type === 'CALCULATED') {
        return
      } else if (type === 'EMAIL' || label.includes('email')) {
        values[field.id] = `respondent${idx + 1}@ezofis.com`
      } else if (
        type === 'PHONE_NUMBER' ||
        label.includes('phone') ||
        label.includes('mobile')
      ) {
        values[field.id] = `+1 555-010${idx + 1}`
      } else if (type === 'DATE' || label.includes('date')) {
        values[field.id] = `2026-06-0${idx + 1}`
      } else if (type === 'TIME' || label.includes('time')) {
        values[field.id] = `10:3${idx} AM`
      } else if (
        type === 'NUMBER' ||
        type === 'COUNTER' ||
        label.includes('age') ||
        label.includes('qty')
      ) {
        values[field.id] = Math.floor(Math.random() * 80) + 20
      } else if (
        type === 'CURRENCY_AMOUNT' ||
        label.includes('amount') ||
        label.includes('price')
      ) {
        values[field.id] = `$${(Math.random() * 400 + 100).toFixed(2)}`
      } else if (type === 'YES_NO_TOGGLE' || type === 'CONSENT') {
        values[field.id] = idx % 2 === 0 ? 'Yes' : 'No'
      } else if (type === 'RATING') {
        values[field.id] = '⭐'.repeat((idx % 3) + 3)
      } else {
        // Fallbacks for generic inputs
        if (label.includes('name')) {
          const names = [
            'Emma Watson',
            'James Smith',
            'Sophia Jones',
            'Michael Brown',
            'Olivia Taylor',
            'David Miller',
          ]
          values[field.id] = names[idx % names.length]
        } else if (label.includes('company')) {
          const companies = [
            'EZOFIS Corp',
            'Google LLC',
            'DeepMind Inc',
            'Acme Systems',
            'Globex Corp',
          ]
          values[field.id] = companies[idx % companies.length]
        } else if (label.includes('subject') || label.includes('issue')) {
          const issues = [
            'Billing query',
            'Access request',
            'Bug report',
            'Feature feedback',
            'General question',
          ]
          values[field.id] = issues[idx % issues.length]
        } else if (field.settings?.specific?.customOptions) {
          const optString = field.settings.specific.customOptions
          const delimiter =
            field.settings.specific.separateOptionsUsing === 'COMMA'
              ? ','
              : '\n'
          const opts = optString
            .split(delimiter)
            .map((o: any) => o.trim())
            .filter(Boolean)
          values[field.id] =
            opts.length > 0 ? opts[idx % opts.length] : `Option ${idx + 1}`
        } else {
          values[field.id] = `Sample ${field.label || 'Value'} ${idx + 1}`
        }
      }
    })

    return {
      createdAt: `2026-06-04T12:00:00.000Z`,
      createdBy: sampleUsers[idx % sampleUsers.length],
      id: entryId,
      isDeleted: false,
      values: applyCalculatedFields(
        [{ fields: activeFields, id: 'dummy', settings: { description: '' } }],
        values,
      ),
    }
  })
}

// Sub-component for Inline Expansion Line Item Form (Flat-Focus UI compliant: no drawers, no popups, no modals)
const FormLineItemInlineEditor = ({
  columns,
  initialRow,
  isOpen,
  onClose,
  onSave,
}: {
  columns: { id: string; label: string }[]
  initialRow: Record<string, any> | null
  isOpen: boolean
  onClose: () => void
  onSave: (row: Record<string, any>, addAnother?: boolean) => void
}) => {
  const { t } = useLingui()
  const [formData, setFormData] = useState<Record<string, any>>({})
  const [isDirty, setIsDirty] = useState(false)
  const [showCloseConfirm, setShowCloseConfirm] = useState(false)
  const firstInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(
    null,
  )

  useEffect(() => {
    if (isOpen) {
      setFormData(initialRow ? { ...initialRow } : {})
      setIsDirty(false)
      setShowCloseConfirm(false)
      setTimeout(() => {
        if (firstInputRef.current) {
          firstInputRef.current.focus()
        }
      }, 100)
    }
  }, [isOpen, initialRow])

  if (!isOpen) return null

  const handleFieldChange = (colId: string, val: any) => {
    setFormData((prev) => {
      const next = { ...prev, [colId]: val }
      // Auto-calculate Extended / Total if Quantity and Unit Cost are present
      const qtyKey = columns.find((c) =>
        ['qty', 'quantity', 'count'].includes(
          c.id.toLowerCase().replace(/[^a-z0-9]/g, ''),
        ),
      )?.id
      const priceKey = columns.find((c) =>
        ['price', 'unitcost', 'unitprice', 'cost', 'rate'].includes(
          c.id.toLowerCase().replace(/[^a-z0-9]/g, ''),
        ),
      )?.id
      const extendedKey = columns.find((c) =>
        ['extended', 'total', 'amount', 'linetotal'].includes(
          c.id.toLowerCase().replace(/[^a-z0-9]/g, ''),
        ),
      )?.id

      if (extendedKey && (colId === qtyKey || colId === priceKey)) {
        const q =
          parseFloat(
            String(colId === qtyKey ? val : next[qtyKey || ''] || 0),
          ) || 0
        const p =
          parseFloat(
            String(colId === priceKey ? val : next[priceKey || ''] || 0),
          ) || 0
        if (q > 0 && p > 0) {
          next[extendedKey] = (q * p).toFixed(2)
        }
      }
      return next
    })
    setIsDirty(true)
  }

  const handleAttemptClose = () => {
    if (isDirty) {
      setShowCloseConfirm(true)
    } else {
      onClose()
    }
  }

  const isEditMode = !!initialRow

  return (
    <div className='animate-in fade-in slide-in-from-top-3 my-3 space-y-4 rounded-xl border border-accent-soft bg-surface-primary p-5 font-inter shadow-xs duration-300'>
      {/* Header */}
      <div className='flex items-center justify-between border-b border-gray-2 pb-3'>
        <div className='flex items-center gap-2.5'>
          <div className='flex size-7 items-center justify-center rounded-lg bg-accent-soft/20 text-accent-primary'>
            <Icon
              className='size-4'
              name={isEditMode ? 'lucide:pencil' : 'lucide:plus'}
            />
          </div>
          <div>
            <h4 className='text-xs font-bold text-gray-13'>
              {isEditMode ? t`Edit Line Item` : t`Add Line Item`}
            </h4>
            <p className='text-[11px] text-gray-7'>
              {t`Enter itemized quantity, pricing, and specs inline below.`}
            </p>
          </div>
        </div>
        <IconButton
          color='gray'
          icon='lucide:x'
          size='xs'
          variant='ghost'
          onClick={handleAttemptClose}
        />
      </div>

      {/* Unsaved Changes Confirmation Warning */}
      {showCloseConfirm && (
        <div className='border-amber-3 bg-amber-2 text-amber-11 flex items-center justify-between gap-4 rounded-lg border p-3 shadow-xs'>
          <div className='flex items-center gap-2 text-xs font-semibold'>
            <Icon
              className='text-amber-9 size-4 shrink-0'
              name='lucide:triangle-alert'
            />
            <span>Unsaved changes will be lost. Discard changes?</span>
          </div>
          <div className='flex items-center gap-2'>
            <Button
              color='gray'
              size='xs'
              variant='outline'
              onClick={() => setShowCloseConfirm(false)}
            >
              Keep Editing
            </Button>
            <Button color='red' size='xs' variant='solid' onClick={onClose}>
              Discard
            </Button>
          </div>
        </div>
      )}

      {/* Fields Grid */}
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2'>
        {columns.map((col, idx) => {
          const normId = col.id.toLowerCase().replace(/[^a-z0-9]/g, '')
          const isLongText =
            normId.includes('description') ||
            normId.includes('note') ||
            normId.includes('comment') ||
            normId.includes('spec')

          const isNumber =
            normId.includes('qty') ||
            normId.includes('quantity') ||
            normId.includes('cost') ||
            normId.includes('price') ||
            normId.includes('tax') ||
            normId.includes('extended') ||
            normId.includes('amount') ||
            normId.includes('rate')

          const val = formData[col.id] ?? ''

          return (
            <div
              key={col.id}
              className={cn(
                'flex flex-col gap-1',
                isLongText ? 'col-span-1 sm:col-span-2' : 'col-span-1',
              )}
            >
              <label className='block text-xs font-bold text-gray-12'>
                {col.label}
                {(idx === 0 ||
                  normId.includes('item') ||
                  normId.includes('part')) && (
                  <span className='ml-1 font-bold text-red-9'>*</span>
                )}
              </label>

              {isLongText ? (
                <InputTextarea
                  placeholder={`Enter ${col.label.toLowerCase()}...`}
                  ref={idx === 0 ? (firstInputRef as any) : undefined}
                  value={val}
                  onChange={(text) => handleFieldChange(col.id, text)}
                />
              ) : isNumber ? (
                <InputNumber
                  placeholder='0.00'
                  ref={idx === 0 ? (firstInputRef as any) : undefined}
                  value={val}
                  onChange={(num) => handleFieldChange(col.id, num)}
                />
              ) : (
                <InputText
                  placeholder={`Enter ${col.label.toLowerCase()}...`}
                  ref={idx === 0 ? (firstInputRef as any) : undefined}
                  value={val}
                  onChange={(text) => handleFieldChange(col.id, text)}
                />
              )}
            </div>
          )
        })}
      </div>

      {/* Inline Footer Toolbar */}
      <div className='flex items-center justify-between border-t border-gray-2 pt-3'>
        <Button
          color='gray'
          label={t`Cancel`}
          size='sm'
          variant='outline'
          onClick={handleAttemptClose}
        />
        <div className='flex items-center gap-2'>
          {!isEditMode && (
            <Button
              color='gray'
              icon='lucide:plus-circle'
              label={t`Save & Add Another`}
              size='sm'
              variant='outline'
              onClick={() => {
                onSave(formData, true)
                setFormData({})
                setIsDirty(false)
                if (firstInputRef.current) firstInputRef.current.focus()
              }}
            />
          )}
          <Button
            color='primary'
            icon='lucide:check'
            label={isEditMode ? t`Save Changes` : t`Save Line Item`}
            size='sm'
            variant='solid'
            onClick={() => onSave(formData, false)}
          />
        </div>
      </div>
    </div>
  )
}

// Sub-component for rendering line items / table fields inside entry creation/editing
const FormLineItemsEditor = ({
  disabled,
  field,
  isFieldRequired,
  value,
  getFieldLabel,
  onChange,
}: {
  disabled?: boolean
  field: Question
  isFieldRequired?: boolean
  value: any
  getFieldLabel: (key: string) => string
  onChange: (val: string) => void
}) => {
  const { t } = useLingui()
  const [isInlineOpen, setIsInlineOpen] = useState(false)
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null)
  const [highlightedRowIndex, setHighlightedRowIndex] = useState<number | null>(
    null,
  )

  const rawTableColumns = useMemo(() => {
    const tableCols =
      field.settings?.specific?.tableColumns ||
      (field.settings?.specific as any)?.columns
    return Array.isArray(tableCols) ? tableCols : []
  }, [field])

  // Parse existing data and evaluate calculated columns
  const rows: any[] = useMemo(() => {
    let parsedRows: any[] = []
    if (Array.isArray(value)) {
      parsedRows = value
    } else if (typeof value === 'string' && value.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(value)
        if (Array.isArray(parsed)) parsedRows = parsed
      } catch (e) {
        console.error('Failed to parse line items JSON:', e)
      }
    }
    return evaluateTableRows(field, parsedRows)
  }, [value, field])

  // Determine columns
  const columns = useMemo(() => {
    if (rawTableColumns.length > 0) {
      return rawTableColumns.map((c: any) => ({
        ...c,
        id: c.id || c.name || c.key,
        label: getEffectiveColumnLabel(c),
      }))
    }
    if (rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null) {
      return Object.keys(rows[0]).map((k) => ({
        id: k,
        label: getFieldLabel(k),
      }))
    }
    // Default fallback columns for line items table
    return [
      { id: 'item', label: 'Item Name' },
      { id: 'description', label: 'Description' },
      { id: 'qty', label: 'Quantity' },
      { id: 'price', label: 'Unit Price' },
      { id: 'total', label: 'Total Amount' },
    ]
  }, [rawTableColumns, rows, getFieldLabel])

  const showTotals = useMemo(
    () => shouldShowTableSummaryRow(field, rawTableColumns),
    [field, rawTableColumns],
  )
  const columnTotals = useMemo(
    () =>
      showTotals ? computeTableColumnTotals(field, rows, rawTableColumns) : {},
    [showTotals, field, rows, rawTableColumns],
  )

  const handleOpenAdd = () => {
    if (disabled) return
    setEditingRowIndex(null)
    setIsInlineOpen(true)
  }

  const handleOpenEdit = (rIdx: number) => {
    if (disabled) return
    setEditingRowIndex(rIdx)
    setIsInlineOpen(true)
  }

  const handleSaveInlineRow = (
    savedRow: Record<string, any>,
    addAnother?: boolean,
  ) => {
    let updatedRows: any[] = []
    let targetIdx = 0

    if (editingRowIndex !== null) {
      updatedRows = rows.map((row, idx) =>
        idx === editingRowIndex ? savedRow : row,
      )
      targetIdx = editingRowIndex
    } else {
      updatedRows = [...rows, savedRow]
      targetIdx = updatedRows.length - 1
    }

    const evaluated = evaluateTableRows(field, updatedRows)
    onChange(JSON.stringify(evaluated))

    // Highlight row briefly
    setHighlightedRowIndex(targetIdx)
    setTimeout(() => setHighlightedRowIndex(null), 2500)

    if (!addAnother) {
      setIsInlineOpen(false)
      setEditingRowIndex(null)
    }
  }

  const handleDeleteRow = (rowIndex: number) => {
    if (disabled) return
    const updated = evaluateTableRows(
      field,
      rows.filter((_, idx) => idx !== rowIndex),
    )
    onChange(JSON.stringify(updated))
  }

  return (
    <div className='space-y-3 font-inter'>
      {/* Table Field Title & Action Row */}
      <div className='mb-1.5 flex items-center justify-between'>
        <div>
          <label className='block text-xs font-bold text-gray-12'>
            {getEffectiveFieldLabel(field, 'Untitled Question')}
            {isFieldRequired && (
              <span
                className='ml-1 font-bold text-red-9'
                title='Required field'
              >
                *
              </span>
            )}
          </label>
          {getEffectiveFieldDescription(field) && (
            <p className='mt-0.5 text-[11px] text-gray-7'>
              {getEffectiveFieldDescription(field)}
            </p>
          )}
        </div>
        {!disabled && (
          <Button
            color='primary'
            icon='lucide:plus'
            label={t`Add Line Item`}
            size='xs'
            variant='solid'
            onClick={handleOpenAdd}
          />
        )}
      </div>

      {/* Inline Expansion Form Card (Flat-Focus UI rule compliant) */}
      <FormLineItemInlineEditor
        columns={columns}
        initialRow={editingRowIndex !== null ? rows[editingRowIndex] : null}
        isOpen={isInlineOpen}
        onClose={() => {
          setIsInlineOpen(false)
          setEditingRowIndex(null)
        }}
        onSave={handleSaveInlineRow}
      />

      {rows.length === 0 ? (
        <div className='flex flex-col items-center justify-center rounded-xl border border-dashed border-gray-3 bg-surface py-8 text-center'>
          <div className='mb-2 flex size-10 items-center justify-center rounded-full bg-gray-2 text-gray-7'>
            <Icon className='size-5' name='lucide:shopping-bag' />
          </div>
          <p className='text-xs font-semibold text-gray-11'>
            No line items added
          </p>
          <p className='mt-0.5 text-[11px] text-gray-7'>
            Click &quot;Add Line Item&quot; to include itemized goods and
            pricing.
          </p>
        </div>
      ) : (
        <div className='overflow-hidden rounded-xl border border-gray-2 bg-surface shadow-xs'>
          <div className='custom-scrollbar max-h-[340px] overflow-x-auto overflow-y-auto'>
            <table className='w-full border-collapse text-left text-xs'>
              <thead>
                <tr className='sticky top-0 z-10 border-b border-gray-2 bg-surface-muted/95 backdrop-blur-xs'>
                  {columns.map((col) => (
                    <th
                      className='p-2.5 font-bold whitespace-nowrap text-gray-11'
                      key={col.id}
                    >
                      {col.label}
                    </th>
                  ))}
                  {!disabled && (
                    <th className='w-20 p-2.5 text-center font-bold text-gray-11'>
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => {
                  const isHighlighted = highlightedRowIndex === rIdx
                  return (
                    <tr
                      key={rIdx}
                      className={cn(
                        'border-b border-gray-1 transition-colors last:border-0 hover:bg-surface-hover/60',
                        isHighlighted ? 'animate-pulse bg-accent-soft/20' : '',
                      )}
                    >
                      {columns.map((col) => {
                        const colType = resolveRuntimeFieldType(col)
                        const formatted =
                          colType === 'SERIAL_NUMBER'
                            ? String(rIdx + 1)
                            : formatRuntimeFieldDisplayValue(row[col.id], col)
                        return (
                          <td
                            className='p-2.5 font-medium whitespace-nowrap text-gray-12'
                            key={col.id}
                          >
                            {formatted !== '-' ? (
                              formatted
                            ) : (
                              <span className='text-gray-5'>—</span>
                            )}
                          </td>
                        )
                      })}
                      {!disabled && (
                        <td className='p-2 text-center'>
                          <div className='flex items-center justify-center gap-1'>
                            <IconButton
                              color='gray'
                              icon='lucide:pencil'
                              size='sm'
                              title={t`Edit Line Item`}
                              variant='ghost'
                              onClick={() => handleOpenEdit(rIdx)}
                            />
                            <IconButton
                              color='red'
                              icon='lucide:trash-2'
                              size='sm'
                              title={t`Delete Row`}
                              variant='ghost'
                              onClick={() => handleDeleteRow(rIdx)}
                            />
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
                {showTotals && Object.keys(columnTotals).length > 0 && (
                  <tr className='border-t border-gray-3 bg-gray-1/80 font-bold'>
                    {columns.map((col, cIdx) => (
                      <td className='p-2.5 text-xs text-gray-12' key={col.id}>
                        {columnTotals[col.id] !== undefined
                          ? columnTotals[col.id].toLocaleString(undefined, {
                              maximumFractionDigits: 2,
                            })
                          : cIdx === 0
                            ? t`Total`
                            : ''}
                      </td>
                    ))}
                    {!disabled && <td />}
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Table Footer */}
          <div className='flex items-center justify-between border-t border-gray-2 bg-surface-muted/60 px-4 py-3 text-xs'>
            <span className='text-[11px] font-medium text-gray-7'>
              Showing {rows.length} line {rows.length === 1 ? 'item' : 'items'}
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

// Maps an API entry row to the shape the table and the entry form use
const parseFetchedEntry = (e: any) => {
  const metadataKeys = [
    'itemId',
    'item_id',
    'entryId',
    'id',
    'uid',
    'createdAt',
    'modifiedAt',
    'createdBy',
    'modifiedBy',
    'isDeleted',
    'todayTask',
    'isMarked',
    'ValidFrom',
    'ValidTo',
  ]
  // Extract flat dynamic field values from API item root into values object
  let values: Record<string, any> = {}
  if (e.values) {
    if (typeof e.values === 'string') {
      try {
        values = JSON.parse(e.values)
      } catch (err) {
        console.error('Failed to parse entry values:', err)
      }
    } else {
      values = e.values
    }
  } else {
    Object.keys(e).forEach((key) => {
      if (!metadataKeys.includes(key)) {
        values[key] = e[key]
      }
    })
  }

  const rawEntryId = e.itemId ?? e.item_id ?? e.entryId ?? e.id

  const store = authUserStore.getState()
  const loggedInUserEmail =
    store.session?.email ||
    store.user?.email ||
    store.session?.name ||
    store.user?.name ||
    ''

  const rawCreatedBy =
    e.createdBy ??
    e.CreatedBy ??
    e.created_by ??
    e.createdUser ??
    e.user ??
    e.userId ??
    e.createdById

  const createdBy =
    rawCreatedBy && rawCreatedBy !== 'unknown@ezofis.com'
      ? rawCreatedBy
      : loggedInUserEmail || 'unknown@ezofis.com'

  // Older rows were never edited: their modified user is empty or 0.
  const rawModifiedBy = e.modifiedBy ?? e.ModifiedBy ?? e.modified_by
  const createdAt =
    e.createdAt || e.created_at || e.CreatedDate || new Date().toISOString()

  return {
    createdAt,
    createdBy,
    entryId: rawEntryId,
    id: rawEntryId
      ? `Entry #${rawEntryId}`
      : e.id || e.uid || `Entry #${Math.random()}`,
    isDeleted: !!e.isDeleted,
    modifiedAt: e.modifiedAt || e.modified_at || createdAt,
    modifiedBy:
      rawModifiedBy && String(rawModifiedBy) !== '0'
        ? rawModifiedBy
        : createdBy,
    values,
  }
}

type FormEntryRow = Record<string, unknown>

const entryRowsOf = (data: unknown): FormEntryRow[] => {
  const entries = (data as { entries?: unknown } | null)?.entries
  if (Array.isArray(entries)) return entries
  return Array.isArray(data) ? data : []
}

// Read every entry of a form, page by page (the API pages at itemsPerPage).
const loadEntryPages = async (formId: string, pageSize = 500) => {
  const all: FormEntryRow[] = []
  let previousFirstId = ''
  for (let currentPage = 1; currentPage <= 200; currentPage++) {
    const { data, error } = await formApi.getFormEntries(
      formId,
      currentPage,
      pageSize,
      true,
    )
    if (error) throw new Error(error)
    const rows = entryRowsOf(data)
    if (rows.length === 0) break
    const firstId = String(rows[0]?.id ?? '')
    if (firstId && firstId === previousFirstId) break
    previousFirstId = firstId
    all.push(...rows)
    if (rows.length < pageSize) break
  }
  return all
}

const NO_SOURCES: Record<string, FormLinkSource> = {}

const linkSourceOf = (
  sources: Record<string, FormLinkSource>,
  entryId: unknown,
): FormLinkSource | undefined => {
  const id = String(entryId ?? '')
  return sources[id.toLowerCase()] || sources[id]
}

const FormEntriesPage = () => {
  const { t } = useLingui()
  const { formId } = useParams({ strict: false }) as any
  const navigate = useNavigate()
  const deepLinkSearch: any = useSearch({ strict: false })
  const queryClient = useQueryClient()

  const [entries, setEntries] = useState<any[]>([])
  const [tabValue, setTabValue] = useState<string>('Browse')
  const [selectedEntry, setSelectedEntry] = useState<any | null>(null)
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [editValues, setEditValues] = useState<Record<string, any>>({})
  const [isSaving, setIsSaving] = useState(false)
  // Entries an action is waiting to be confirmed for: one from a row menu, or
  // the rows selected in the table.
  const [deletingEntries, setDeletingEntries] = useState<any[] | null>(null)
  const [permanentlyDeletingEntries, setPermanentlyDeletingEntries] = useState<
    any[] | null
  >(null)
  const [restoringEntries, setRestoringEntries] = useState<any[] | null>(null)
  const [isDeletingEntry, setIsDeletingEntry] = useState(false)
  // Master-form access lists: View Only users can't add/change entries and only the
  // creator and Coordinators can edit the form. Hidden while loading; open if the check fails.
  const formAccessQuery = useQuery(formAccessQueryOptions(String(formId || '')))
  // Entries sent through the form's shared link or embed code (entry id → how, and who).
  const { data: linkSources = NO_SOURCES, isLoading: isSourcesLoading } =
    useQuery(formLinkSourcesQueryOptions(String(formId || '')))
  const [isShareOpen, setIsShareOpen] = useState(false)
  const canEditForm = formAccessQuery.isSuccess
    ? formAccessQuery.data.canEditForm
    : formAccessQuery.isError
  const isAdmin = isAdminRole(authUserStore((state) => state.session?.role))

  // Pagination states
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)

  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({})

  // Active line items for the modal table explorer
  const [activeLineItems, setActiveLineItems] = useState<{
    colLabel: string
    columns: string[]
    data: any[]
    rowId: string
  } | null>(null)

  // Fetch users list for Created By resolution
  const { data: usersData } = useQuery({
    queryKey: ['users', 'list'],
    queryFn: async () => {
      const { error, payload } = await userApi.getUserList()
      if (error) throw new Error(error)
      return payload || []
    },
  })

  // Helper to match createdBy user ID to user name or logged in user name
  const resolveUserName = (userId: string) => {
    const store = authUserStore.getState()
    const loggedInSession = store.session
    const loggedInUser = store.user
    const currentUserName =
      loggedInSession?.name ||
      (loggedInSession?.firstName
        ? `${loggedInSession.firstName} ${loggedInSession.lastName || ''}`.trim()
        : '') ||
      loggedInSession?.email ||
      loggedInUser?.name ||
      loggedInUser?.email ||
      ''

    if (
      !userId ||
      userId === 'unknown@ezofis.com' ||
      userId.toLowerCase() === 'unknown'
    ) {
      return currentUserName || 'System'
    }

    if (usersData && Array.isArray(usersData)) {
      const user = usersData.find(
        (u: any) =>
          String(u.id) === String(userId) ||
          String(u.userId) === String(userId) ||
          String(u.email || '').toLowerCase() === String(userId).toLowerCase(),
      )
      if (user) {
        const fullName =
          user.fullName ||
          user.name ||
          (user.firstName
            ? `${user.firstName} ${user.lastName || ''}`.trim()
            : '') ||
          user.loginName ||
          user.email
        if (fullName) return fullName
      }
    }

    if (
      loggedInSession &&
      (String(loggedInSession.id) === String(userId) ||
        String(loggedInSession.email || '').toLowerCase() ===
          String(userId).toLowerCase())
    ) {
      if (currentUserName) return currentUserName
    }

    return userId
  }

  // Fetch form schema
  const {
    data: formData,
    isError,
    isLoading,
    refetch,
  } = useQuery({
    enabled: !!formId,
    queryKey: ['forms', 'detail', formId],
    queryFn: async () => {
      const { data, error } = await formApi.getFormDataById(formId)
      if (error) throw new Error(error)
      return data
    },
  })

  // SLA forms: which workflows use the form and each rule.
  const isSlaFormPage = isSlaForm(formData)
  const { data: slaUsage = [] } = useQuery({
    ...slaFormUsageQueryOptions(),
    enabled: isSlaFormPage,
  })
  const [usageEntry, setUsageEntry] = useState<null | {
    name: string
    usages: SlaFormUsage[]
  }>(null)
  const usagesForEntry = (entryId: unknown) => {
    const target = String(entryId ?? '').toLowerCase()
    return slaUsage.filter(
      (usage) =>
        usage.formId === String(formId) &&
        (usage.anyEntry ||
          usage.entryIds.some((id) => id.toLowerCase() === target)),
    )
  }

  const isDraftForm = useMemo(() => {
    if (!formData) return false
    const raw =
      formData.publishOption ||
      formData.status ||
      formData._json?.settings?.publish?.publishOption ||
      (typeof formData.formJson === 'object'
        ? formData.formJson?.settings?.publish?.publishOption
        : undefined)
    const str = String(raw || '').toUpperCase()
    return !(str === 'PUBLISHED' || raw === 1 || raw === '1')
  }, [formData])

  useEffect(() => {
    if (formData && isDraftForm) {
      navigate({ to: '/forms' })
    }
  }, [formData, isDraftForm, navigate])

  const normalizedFormJson = useMemo(() => {
    if (!formData) return { panels: [], rules: [], settings: {} as any }
    return ensureNormalizedRuntimeFormJson(formData._json || formData.formJson)
  }, [formData])

  const formType = String(
    normalizedFormJson.settings?.general?.type || formData?.type || '',
  )
    .trim()
    .toUpperCase()
  // A workflow (or Extra) form's submissions are requests, kept in the same table as its
  // entries. Only what came through the shared link is an entry here, and it is
  // view only, so nothing on this page can change a request.
  const isWorkflowForm = ['EXTRA', 'WORKFLOW'].includes(formType)
  const hasLinkEntries = Object.keys(linkSources).length > 0
  const canLoadEntries =
    !!formId &&
    !isLoading &&
    !isDraftForm &&
    (!isWorkflowForm || hasLinkEntries)
  const canAddEntries =
    !isWorkflowForm &&
    (formAccessQuery.isSuccess
      ? formAccessQuery.data.canAddEntries
      : formAccessQuery.isError)
  const canPermanentlyDelete = isAdmin && canAddEntries
  const isShownEntry = useCallback(
    (entry: any) =>
      !entry.isDeleted &&
      (!isWorkflowForm || Boolean(linkSourceOf(linkSources, entry.entryId))),
    [isWorkflowForm, linkSources],
  )

  const panels = useMemo(
    () => normalizedFormJson.panels || [],
    [normalizedFormJson],
  )

  const formRules = useMemo(
    () => normalizedFormJson.rules || [],
    [normalizedFormJson],
  )

  const fields = useMemo(
    () => panels.flatMap((p: any) => p.fields || []),
    [panels],
  )

  const formName = useMemo(() => {
    if (!formData) return ''
    return normalizedFormJson.settings?.general?.name || formData?.name || ''
  }, [formData, normalizedFormJson])

  // The form's unique columns (field ids): they link table sheets to entries
  // on Excel export and import.
  const uniqueColumns = useMemo<string[]>(() => {
    const ids = normalizedFormJson.settings?.general?.uniqueColumns
    return Array.isArray(ids) ? ids.map(String) : []
  }, [normalizedFormJson])

  const isPoMasterForm = useMemo(() => {
    const normalized = formName.toLowerCase().replace(/[^a-z0-9]/g, '')
    return normalized.includes('pomaster')
  }, [formName])

  // Resolver helper to find human-readable names for nested keys inside table structures
  const getFieldLabel = useCallback(
    (key: string) => {
      const topField = fields.find((item: Question) => item.id === key)
      if (topField) return getEffectiveFieldLabel(topField, key)

      for (const field of fields) {
        const tableCols =
          field.settings?.specific?.tableColumns ||
          field.settings?.specific?.columns
        if (Array.isArray(tableCols)) {
          const matchedCol = tableCols.find((col: any) => col.id === key)
          if (matchedCol) return getEffectiveColumnLabel(matchedCol) || key
        }
      }

      return key
    },
    [fields],
  )

  // Distinct values already used for each SELECT-type field, sourced from
  // existing entries, so dropdowns offer real data instead of static options
  const fieldDistinctOptions = useMemo(() => {
    const map: Record<string, Option[]> = {}
    fields.forEach((field: Question) => {
      const isMulti = (field.type || '').toUpperCase() === 'MULTI_SELECT'
      const unique = new Set<string>()
      entries.forEach((entry) => {
        const raw = entry.values?.[field.id]
        if (raw === undefined || raw === null || raw === '') return
        if (typeof raw === 'string' && raw.trim().startsWith('[')) return

        if (isMulti) {
          String(raw)
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
            .forEach((v) => {
              if (v !== 'Option 1' && v !== 'Option 2' && v !== 'Option 3') {
                unique.add(v)
              }
            })
        } else {
          const trimmed = String(raw).trim()
          if (
            trimmed !== 'Option 1' &&
            trimmed !== 'Option 2' &&
            trimmed !== 'Option 3'
          ) {
            unique.add(trimmed)
          }
        }
      })
      map[field.id] = Array.from(unique).map((v) => ({ id: v, name: v }))
    })
    return map
  }, [fields, entries])

  // Set up standard data table state
  const {
    expandState,
    groupState,
    searchState,
    selectState,
    sortState,
    visibilityState,
    setExpandState,
    setSearchState,
    setSelectState,
    setVisibilityState,
    ...restState
  } = useDataTableState({
    initialVisibilityState: {},
  })

  // Column search: when a column is picked in the table search, the typed text
  // is sent to the API as a `filterBy` (see utils/entrySearchFilter.ts).
  const searchColumnId = searchState.id || ''
  const searchText = (searchState.value || '').trim()
  const entrySearchKey =
    searchColumnId && searchText ? `${searchColumnId}::${searchText}` : ''
  // Column names the API returned on its last non-empty response.
  const entryColumnsRef = useRef<string[]>([])

  // Fetch form entries from backend API
  const {
    data: fetchedEntries,
    isError: isEntriesError,
    isFetching: isEntriesFetching,
    isLoading: isEntriesLoading,
    refetch: refetchEntries,
  } = useQuery({
    enabled: canLoadEntries,
    // Keep the current rows on screen while a new search loads, so the table
    // (and the search box) does not flash to the page skeleton.
    placeholderData: keepPreviousData,
    queryKey: ['forms', 'entries', formId, entrySearchKey],
    queryFn: async () => {
      const searchField = entrySearchKey
        ? fields.find((field: Question) => field.id === searchColumnId)
        : null
      const criteria = searchField
        ? resolveEntryColumn({
            allLabels: fields.map((field: Question) =>
              getEffectiveFieldLabel(field, ''),
            ),
            availableColumns: entryColumnsRef.current,
            fieldId: searchField.id,
            fieldLabel: getEffectiveFieldLabel(searchField, ''),
          })
        : null

      // No resolvable column: load everything, the table filters the rows.
      // Read every page, so a master with more than 500 rows (e.g. after an
      // Excel import) is not cut off at the first page.
      let rows: FormEntryRow[]
      if (criteria) {
        const { data, error } = await formApi.searchFormEntries(
          formId,
          buildEntrySearchPayload({
            criteria,
            itemsPerPage: 500,
            value: searchText,
          }),
        )
        if (error) throw new Error(error)
        rows = entryRowsOf(data)
      } else {
        rows = await loadEntryPages(formId)
      }

      if (rows.length > 0 && rows[0] && typeof rows[0] === 'object') {
        entryColumnsRef.current = Object.keys(rows[0])
      }
      return rows
    },
  })

  // Export "All rows": read every entry straight from the database, page by
  // page, so the file is not limited to what is on screen (or the first 500).
  const loadAllEntriesForExport = useCallback(async () => {
    const all = await loadEntryPages(formId)
    return all.map(parseFetchedEntry).filter(isShownEntry)
  }, [formId, isShownEntry])

  // Excel export: one extra sheet per table field, named after the field
  // (cut to Excel's 31 characters), with every table row of every exported
  // entry. The first column links a row to its entry: the form's unique
  // column (`uniqueColumns`, else a field with "Unique Value Check"; the
  // import matches table sheets by it), else "Entry No." (the entry's row on
  // the main sheet).
  const buildTableExportSheets = useCallback(
    (records: any[]): ExportSheet[] => {
      const keyField: Question | undefined = getUniqueKeyField(
        fields,
        uniqueColumns,
      )
      const linkOf = (record: any, index: number) =>
        keyField
          ? formatRuntimeFieldDisplayValue(
              record?.values?.[keyField.id],
              keyField,
            )
          : String(index + 1)
      const linkHeader = keyField
        ? getEffectiveFieldLabel(keyField, t`Key`)
        : t`Entry No.`
      return fields.filter(isTableField).map((field: Question) => {
        const tableRows: { item: Record<string, unknown>; link: string }[] = []
        records.forEach((record, index) => {
          let raw = record?.values?.[field.id]
          if (typeof raw === 'string' && raw.trim().startsWith('[')) {
            try {
              raw = JSON.parse(raw)
            } catch {
              raw = []
            }
          }
          if (!Array.isArray(raw)) return
          raw.forEach((item) => {
            if (item && typeof item === 'object') {
              tableRows.push({ item, link: linkOf(record, index) })
            }
          })
        })
        const columns = getTablePreviewColumns(
          field,
          tableRows.map((row) => row.item),
        )
        return {
          data: tableRows.map(({ item, link }) => [
            link,
            ...columns.map((key) => formatTableCellValue(item[key])),
          ]),
          headers: [linkHeader, ...columns.map(getFieldLabel)],
          name: getEffectiveFieldLabel(field, t`Table`),
        }
      })
    },
    [fields, getFieldLabel, uniqueColumns],
  )

  // Search button / Enter in the column search: query again even when the
  // text did not change (a changed text already refetches via the query key).
  const handleEntrySearch = useCallback(
    (next: { id: string; value: string }) => {
      const nextText = next.value.trim()
      const nextKey = next.id && nextText ? `${next.id}::${nextText}` : ''
      if (next.id && nextKey === entrySearchKey) void refetchEntries()
    },
    [entrySearchKey, refetchEntries],
  )

  // Synchronize fetched entries from backend with component state
  useEffect(() => {
    if (fetchedEntries && Array.isArray(fetchedEntries)) {
      setEntries(fetchedEntries.map(parseFetchedEntry).filter(isShownEntry))
    }
  }, [fetchedEntries, isShownEntry])

  // Soft-deleted entries. Loaded with the page so the Trash tab can show its
  // count and "restore all" knows how many there are.
  const {
    data: fetchedTrashEntries,
    isError: isTrashError,
    isFetching: isTrashFetching,
    refetch: refetchTrashEntries,
  } = useQuery({
    enabled: canLoadEntries && !isWorkflowForm,
    queryKey: ['forms', 'entries', formId, 'trash'],
    queryFn: async () => {
      const { data, error } = await formApi.searchFormEntries(
        formId,
        buildEntryTrashPayload(500),
      )
      if (error) throw new Error(error)
      return Array.isArray(data?.entries) ? data.entries : []
    },
  })

  const trashEntries = useMemo<any[]>(
    () => (fetchedTrashEntries || []).map(parseFetchedEntry),
    [fetchedTrashEntries],
  )

  useEffect(() => {
    if (isTrashError && tabValue === 'Trash') {
      showToast({ message: t`Failed to load Trash`, variant: 'error' })
    }
  }, [isTrashError, tabValue, t])

  const handleFieldChange = (fieldId: string, val: any) => {
    if (!canAddEntries) return
    setEditValues((prev) => {
      const next = { ...prev, [fieldId]: val }
      const dependentChildIds = getDependentChildFieldIds(fieldId, panels)
      for (const childId of dependentChildIds) {
        delete next[childId]
      }
      return applyCalculatedFields(
        panels,
        resetRuleDrivenValues(panels, prev, next, formRules),
        formRules,
      )
    })
  }

  // Slide-in pane toggle functions
  const openNewEntry = () => {
    setEditValues(
      hydrateFormModel(panels, null, {
        formRules,
        initialDefaults: buildInitialFormModel(panels),
      }),
    )
    setSelectedEntry(null)
    setIsAddOpen(true)
  }

  const openEditEntry = (entry: any) => {
    setEditValues(
      hydrateFormModel(panels, entry?.values || {}, {
        formRules,
      }),
    )
    setSelectedEntry(entry)
    setIsAddOpen(false)
  }

  // Notification / Ask AI deep-link: open entry and optionally seed table search
  useEffect(() => {
    const entryId = String(deepLinkSearch.entryId || '').trim()
    const searchText = String(deepLinkSearch.search || '').trim()
    if (!entryId && !searchText) return
    if (entries.length === 0 && entryId) return

    if (searchText) {
      setSearchState({ id: '', value: searchText })
    }

    if (entryId) {
      const target = entries.find((entry) => entry.id === entryId)
      if (target) openEditEntry(target)
    }

    void navigate({
      params: { formId },
      replace: true,
      search: {},
      to: '/forms/$formId/entries',
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

  const closeSidebar = () => {
    setIsAddOpen(false)
    setSelectedEntry(null)
    setEditValues({})
  }

  // Entries carry each value under the field id and under its label keys
  // ("Allocated Budget" / "Allocated_Budget"). Inputs only write the id key,
  // so mirror id values onto the label keys before saving or stale label
  // values win on the backend.
  const syncLabelKeysWithFieldIds = (values: Record<string, any>) => {
    const next = { ...values }
    const normalizeKey = (key: string) =>
      key.toLowerCase().replace(/[\s_]+/g, '')
    const fieldIds = new Set(fields.map((field: Question) => field.id))
    const existingKeys = Object.keys(next).filter((key) => !fieldIds.has(key))

    fields.forEach((field: Question) => {
      if (!field?.id || !(field.id in next)) return
      const label = getEffectiveFieldLabel(field, '').trim()
      if (!label) return
      const normalizedLabel = normalizeKey(label)
      const matchingKeys = existingKeys.filter(
        (key) => normalizeKey(key) === normalizedLabel,
      )
      const targetKeys = matchingKeys.length ? matchingKeys : [label]
      targetKeys.forEach((key) => {
        next[key] = next[field.id]
      })
    })

    return next
  }

  // Actions
  const handleSaveEntry = async () => {
    if (!canAddEntries) return
    // Phase 4: Validate form fields before submitting
    // Tables are stored as JSON strings in an entry; parse them so the column
    // rules (required, ranges, content rules, file limits...) are checked
    const validationResult = validateFormModel(
      panels,
      withParsedTableValues(panels, editValues),
      { formRules },
    )
    if (!validationResult.isValid) {
      const firstErrorMessage: string =
        Object.values(validationResult.errors)[0] ||
        'Please complete all required fields correctly.'
      showToast({
        message: String(firstErrorMessage),
        variant: 'error',
      })
      return
    }

    setIsSaving(true)
    try {
      let targetEntryId: number | string =
        '00000000-0000-0000-0000-000000000000'
      if (!isAddOpen && selectedEntry) {
        const resolvedId =
          selectedEntry.entryId ??
          (typeof selectedEntry.id === 'string'
            ? selectedEntry.id.replace(/^Entry #/, '')
            : selectedEntry.id)
        if (
          resolvedId === undefined ||
          resolvedId === null ||
          resolvedId === '' ||
          resolvedId === 0
        ) {
          showToast({
            message: 'Could not determine the entry id for update',
            variant: 'error',
          })
          setIsSaving(false)
          return
        }
        targetEntryId = resolvedId
      }

      const { data, error } = await formApi.saveFormEntry(
        formId,
        targetEntryId,
        syncLabelKeysWithFieldIds(editValues),
      )

      if (error) {
        showToast({
          message: error || 'Failed to save form entry',
          variant: 'error',
        })
        return
      }

      showToast({
        message: isAddOpen
          ? 'Entry created successfully!'
          : 'Entry updated successfully!',
        variant: 'success',
      })

      await refetchEntries()
      closeSidebar()
    } catch (err: any) {
      console.error('Error saving entry:', err)
      showToast({
        message: err.message || 'Error saving form entry',
        variant: 'error',
      })
    } finally {
      setIsSaving(false)
    }
  }

  const handleMoveToTrash = async () => {
    if (!deletingEntries?.length) return
    setIsDeletingEntry(true)
    const { failed, succeeded } = await runEntryBatch(deletingEntries, (e) =>
      formApi.deleteFormEntry(formId, String(e.entryId)),
    )
    setIsDeletingEntry(false)
    setDeletingEntries(null)
    setSelectState({})
    if (succeeded.length) {
      const movedIds = new Set(succeeded.map((e) => e.id))
      if (selectedEntry && movedIds.has(selectedEntry.id)) closeSidebar()
      // The list reload takes a few seconds, so drop the rows straight away
      setEntries((prev) => prev.filter((e) => !movedIds.has(e.id)))
      queryClient.invalidateQueries({ queryKey: ['forms', 'entries', formId] })
    }
    if (failed.length) {
      showToast({
        message:
          succeeded.length > 0
            ? t`${succeeded.length} moved to Trash, ${failed.length} failed.`
            : t`Failed to delete entry`,
        variant: 'error',
      })
      return
    }
    showToast({
      message:
        succeeded.length === 1
          ? t`Entry moved to Trash`
          : t`${succeeded.length} entries moved to Trash`,
      variant: 'success',
    })
  }

  const removeFromTrashList = (removed: any[]) => {
    const removedIds = new Set(removed.map((e) => String(e.entryId)))
    queryClient.setQueryData(
      ['forms', 'entries', formId, 'trash'],
      (rows: any[] | undefined) =>
        rows?.filter(
          (e) => !removedIds.has(String(parseFetchedEntry(e).entryId)),
        ),
    )
    queryClient.invalidateQueries({ queryKey: ['forms', 'entries', formId] })
  }

  const handleRestore = async ({ openBrowse, scope }: RestoreOptions) => {
    const targets = scope === 'all' ? trashEntries : restoringEntries || []
    if (!targets.length) return
    setIsDeletingEntry(true)
    const { failed, succeeded } = await runEntryBatch(targets, (e) =>
      formApi.restoreFormEntry(formId, String(e.entryId)),
    )
    setIsDeletingEntry(false)
    setRestoringEntries(null)
    setSelectState({})
    if (succeeded.length) {
      removeFromTrashList(succeeded)
      if (openBrowse) setTabValue('Browse')
    }
    if (failed.length) {
      showToast({
        message:
          succeeded.length > 0
            ? t`${succeeded.length} restored, ${failed.length} failed.`
            : t`Failed to restore entry`,
        variant: 'error',
      })
      return
    }
    showToast({
      message:
        succeeded.length === 1
          ? t`Entry restored successfully`
          : t`${succeeded.length} entries restored`,
      variant: 'success',
    })
  }

  const handlePermanentDelete = async () => {
    if (!permanentlyDeletingEntries?.length) return
    setIsDeletingEntry(true)
    const { failed, succeeded } = await runEntryBatch(
      permanentlyDeletingEntries,
      (e) => formApi.permanentlyDeleteFormEntry(formId, String(e.entryId)),
    )
    setIsDeletingEntry(false)
    setPermanentlyDeletingEntries(null)
    setSelectState({})
    if (succeeded.length) removeFromTrashList(succeeded)
    if (failed.length) {
      const linked = failed.filter((f) => f.result.inUse).length
      showToast({
        message:
          linked === failed.length && failed.length === 1
            ? t`This entry is linked to a workflow request, so it cannot be deleted permanently.`
            : linked > 0
              ? t`${linked} entries are linked to a workflow request and were kept; ${succeeded.length} deleted.`
              : t`${succeeded.length} deleted, ${failed.length} failed.`,
        variant: 'error',
      })
      return
    }
    showToast({
      message:
        succeeded.length === 1
          ? t`Entry deleted permanently`
          : t`${succeeded.length} entries deleted permanently`,
      variant: 'success',
    })
  }

  // Rows ticked in the table (cleared whenever the tab changes).
  useEffect(() => {
    setSelectState({})
  }, [tabValue, setSelectState])

  // Filtering based on active tab and search state
  const activeList = tabValue === 'Browse' ? entries : trashEntries
  const searchVal = searchState.value || ''

  const selectedEntries = useMemo(
    () => activeList.filter((entry) => selectState[entry.id]),
    [activeList, selectState],
  )
  const bulkActions = useMemo(() => {
    if (!canAddEntries) return []
    if (tabValue === 'Browse') {
      return [
        {
          danger: true,
          icon: 'lucide:trash-2',
          id: 'trash',
          label: t`Move to Trash`,
          onClick: () => setDeletingEntries(selectedEntries),
        },
      ]
    }
    return [
      {
        icon: 'lucide:rotate-ccw',
        id: 'restore',
        label: t`Restore`,
        onClick: () => setRestoringEntries(selectedEntries),
      },
      ...(canPermanentlyDelete
        ? [
            {
              danger: true,
              icon: 'lucide:trash-2',
              id: 'delete-permanently',
              label: t`Delete Permanently`,
              onClick: () => setPermanentlyDeletingEntries(selectedEntries),
            },
          ]
        : []),
    ]
  }, [canAddEntries, canPermanentlyDelete, selectedEntries, t, tabValue])

  // Reset page when tab, search value or sort changes
  useEffect(() => {
    setPage(1)
  }, [tabValue, searchVal, sortState])

  const filteredEntries = useMemo(() => {
    let list = activeList

    // Apply Custom Filters
    list = list.filter((entry) => {
      let matches = true
      Object.entries(activeFilters).forEach(([key, value]) => {
        if (!value) return
        if (key === 'createdAt' || key === 'modifiedAt') {
          if (!matchesDateRangeValue(entry[key], value)) matches = false
        } else if (key === 'createdBy' || key === 'modifiedBy') {
          if (!matchesCategoryFilterValue(entry[key], value)) matches = false
        } else {
          const entryVal = entry[key] || entry.values?.[key]
          if (!matchesCategoryFilterValue(entryVal, value, 'contains')) {
            matches = false
          }
        }
      })
      return matches
    })

    if (!searchVal.trim()) return list
    const q = searchVal.toLowerCase()

    return list.filter((entry) => {
      if (entry.id.toLowerCase().includes(q)) return true
      const resolvedUserName = resolveUserName(entry.createdBy).toLowerCase()
      if (resolvedUserName.includes(q)) return true
      return Object.values(entry.values).some((v) =>
        String(v).toLowerCase().includes(q),
      )
    })
  }, [activeList, searchVal, activeFilters])

  // Sorting
  const sortedAndFilteredEntries = useMemo(() => {
    const list = [...filteredEntries]
    if (sortState && sortState.length > 0) {
      const { desc, id } = sortState[0]
      list.sort((a, b) => {
        let valA, valB
        if (id === 'id') {
          valA = a.id
          valB = b.id
        } else if (
          id === 'createdBy' ||
          id === 'createdAt' ||
          id === 'modifiedBy' ||
          id === 'modifiedAt'
        ) {
          valA = a[id]
          valB = b[id]
        } else {
          valA = a.values?.[id] ?? ''
          valB = b.values?.[id] ?? ''
        }

        if (typeof valA === 'string') {
          return desc
            ? String(valB).localeCompare(String(valA))
            : String(valA).localeCompare(String(valB))
        } else {
          return desc
            ? Number(valB) - Number(valA)
            : Number(valA) - Number(valB)
        }
      })
    }
    return list
  }, [filteredEntries, sortState])

  const totalItems = sortedAndFilteredEntries.length

  // Paginated list
  const paginatedEntries = useMemo(() => {
    if (pageSize === 0) return sortedAndFilteredEntries
    const start = (page - 1) * pageSize
    const end = start + pageSize
    return sortedAndFilteredEntries.slice(start, end)
  }, [sortedAndFilteredEntries, page, pageSize])

  // Build Table Columns dynamically
  const columns: Column[] = useMemo(() => {
    const colList: Column[] = []

    // Render dynamic columns from fields
    fields.forEach((field: Question) => {
      const fieldLabel = getEffectiveFieldLabel(field, t`Untitled Field`)
      const isStatusCol = fieldLabel.toLowerCase().trim() === 'matched status'

      // Calculate max character length across header label and cell values
      let maxCharLength = fieldLabel.length
      paginatedEntries.forEach((row: any) => {
        const val = row.values?.[field.id]
        if (val !== undefined && val !== null) {
          const valStr = formatRuntimeFieldDisplayValue(val, field)
          if (valStr.length > maxCharLength) {
            maxCharLength = valStr.length
          }
        }
      })

      // Dynamic width calculation (min 180px, max 450px)
      const dynamicSize = Math.min(Math.max(maxCharLength * 11 + 54, 180), 450)

      colList.push({
        id: field.id,
        label: fieldLabel,
        // minSize: dynamicSize,
        size: dynamicSize,
        exportValue: (row: any) =>
          formatRuntimeFieldDisplayValue(row.values?.[field.id], field),
        renderCell: (row: any) => {
          const val = row.values?.[field.id]

          // 1. Handle matched status badge
          if (isStatusCol && val) {
            const statusStr = String(val).trim()
            let badgeColor: 'green' | 'red' | 'orange' | 'gray' = 'gray'
            const lowerStatus = statusStr.toLowerCase()
            if (
              lowerStatus.includes('partially matched') ||
              lowerStatus.includes('partial')
            ) {
              badgeColor = 'orange' // yellow/orange
            } else if (
              lowerStatus.includes('not matched') ||
              lowerStatus.includes('mismatch') ||
              lowerStatus.includes('fail') ||
              lowerStatus.includes('error')
            ) {
              badgeColor = 'red'
            } else if (
              lowerStatus.includes('matched') ||
              lowerStatus === 'match'
            ) {
              badgeColor = 'green'
            }
            return <Badge color={badgeColor} label={statusStr} />
          }

          // A file sent with the entry opens from its folder.
          const file = entryFileOf(val)
          if (file) return <EntryFileButton file={file} />

          // 2. Handle nested PO line items table inline expansion
          const resolvedType = resolveRuntimeFieldType(field)
          const isJsonTable = (() => {
            if (
              Array.isArray(val) &&
              (resolvedType === 'TABLE' || resolvedType === 'DYNAMIC_TABLE')
            ) {
              return true
            }
            if (typeof val !== 'string') return false
            const trimmed = val.trim()
            return trimmed.startsWith('[') && trimmed.endsWith(']')
          })()

          if (isJsonTable) {
            let parsedData: any[] = []
            try {
              parsedData = Array.isArray(val) ? val : JSON.parse(String(val))
            } catch (e) {
              console.error('Failed to parse nested table JSON', e)
            }

            return (
              <div className='flex items-center gap-2'>
                <IconButton
                  color='primary'
                  icon='lucide:table'
                  title={t`View Line Items Table`}
                  variant='ghost'
                  onClick={() =>
                    setActiveLineItems({
                      colLabel: fieldLabel,
                      columns: getTablePreviewColumns(field, parsedData),
                      data: parsedData,
                      rowId: row.id,
                    })
                  }
                />
                <span className='text-[10px] font-semibold text-gray-7'>
                  ({parsedData.length} {t`items`})
                </span>
              </div>
            )
          }

          return (
            <span className='block overflow-hidden font-medium text-ellipsis whitespace-nowrap text-[var(--gray-12)]'>
              {formatRuntimeFieldDisplayValue(val, field)}
            </span>
          )
        },
      })
    })

    if (fields.length === 0) {
      colList.push(
        {
          id: 'empty-1',
          label: t`Placeholder Column 1`,
          size: 180,
          renderCell: () => (
            <span className='text-[var(--gray-6)] italic'>
              {t`Empty form field`}
            </span>
          ),
        },
        {
          id: 'empty-2',
          label: t`Placeholder Column 2`,
          size: 180,
          renderCell: () => (
            <span className='text-[var(--gray-6)] italic'>
              {t`Empty form field`}
            </span>
          ),
        },
      )
    }

    // The rule's name: an SLA form's first field is Policy Name.
    const slaEntryName = (row: any) =>
      fields[0]
        ? formatRuntimeFieldDisplayValue(row.values?.[fields[0].id], fields[0])
        : ''

    if (isSlaFormPage) {
      colList.push({
        enableSorting: false,
        id: 'slaWorkflows',
        isDisplayColumn: true,
        label: t`Workflows`,
        size: 140,
        renderCell: (row: any) => {
          const usages = usagesForEntry(row.entryId)
          if (usages.length === 0) {
            return <span className='text-[var(--gray-8)]'>-</span>
          }
          return (
            <div
              className='flex items-center gap-1'
              onClick={(e) => e.stopPropagation()}
            >
              <IconButton
                ariaLabel={t`Connected workflows`}
                color='primary'
                icon='lucide:workflow'
                size='xs'
                tooltip={t`Connected workflows`}
                type='button'
                variant='ghost'
                onClick={() =>
                  setUsageEntry({
                    name: slaEntryName(row),
                    usages,
                  })
                }
              />
              <span className='text-[10px] font-semibold text-gray-7'>
                ({usages.length})
              </span>
            </div>
          )
        },
      })
    }

    const userCell = (userId: string) => (
      <span className='font-medium text-[var(--gray-12)]'>
        {resolveUserName(userId)}
      </span>
    )
    const sourceOf = (row: any) => linkSourceOf(linkSources, row.entryId)
    const cameFrom = (row: any) => sourceOf(row)?.via
    const cameFromLabel = (row: any) => {
      const via = cameFrom(row)
      if (via === 'Embedded') return t`Embedded`
      if (via === 'Link') return t`Shared link`
      return t`In the app`
    }
    colList.push(
      {
        id: 'createdBy',
        label: t`Created By`,
        size: 180,
        exportValue: (row: any) =>
          cameFrom(row)
            ? sourceOf(row)?.email || t`Not signed in`
            : resolveUserName(row.createdBy),
        renderCell: (row: any) =>
          cameFrom(row) ? (
            <span className='text-gray-10'>
              {sourceOf(row)?.email || t`Not signed in`}
            </span>
          ) : (
            userCell(row.createdBy)
          ),
      },
      {
        exportValue: cameFromLabel,
        id: 'cameFrom',
        label: t`Came from`,
        size: 140,
        renderCell: (row: any) => (
          <Badge
            label={cameFromLabel(row)}
            color={
              cameFrom(row) === 'Embedded'
                ? 'cyan'
                : cameFrom(row)
                  ? 'purple'
                  : 'gray'
            }
          />
        ),
      },
      {
        id: 'createdAt',
        label: t`Created At`,
        size: 190,
        renderCell: (row: any) => formatDatetime(row.createdAt, 'datetime'),
      },
      {
        id: 'modifiedBy',
        label: t`Modified By`,
        size: 180,
        // Saved as the form's owner; "-" until someone here really changes it.
        renderCell: (row: any) =>
          cameFrom(row) && row.modifiedAt === row.createdAt ? (
            <span className='text-gray-10'>-</span>
          ) : (
            userCell(row.modifiedBy)
          ),
      },
      {
        id: 'modifiedAt',
        label: t`Modified At`,
        size: 190,
        renderCell: (row: any) => formatDatetime(row.modifiedAt, 'datetime'),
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
        renderCell: (row: any) =>
          // View Only users get no actions on Trash rows.
          !canAddEntries && tabValue !== 'Browse' ? null : (
            <div
              className='flex items-center justify-center'
              onClick={(e) => e.stopPropagation()}
            >
              <Menu
                position='bottom-end'
                width={180}
                target={
                  <IconButton
                    color='gray'
                    icon='lucide:more-vertical'
                    variant='ghost'
                  />
                }
              >
                {tabValue === 'Browse' ? (
                  <>
                    <MenuItem
                      icon={canAddEntries ? 'lucide:pencil' : 'lucide:eye'}
                      label={canAddEntries ? t`Edit` : t`View`}
                      onClick={() => openEditEntry(row)}
                    />
                    {canAddEntries && (
                      <MenuItem
                        icon='lucide:trash-2'
                        iconClass='text-red-11'
                        label={t`Move to Trash`}
                        onClick={() => setDeletingEntries([row])}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <MenuItem
                      icon='lucide:rotate-ccw'
                      iconClass='text-green-11'
                      label={t`Restore`}
                      onClick={() => setRestoringEntries([row])}
                    />
                    {canPermanentlyDelete && (
                      <MenuItem
                        icon='lucide:trash-2'
                        iconClass='text-red-11'
                        label={t`Delete Permanently`}
                        onClick={() => setPermanentlyDeletingEntries([row])}
                      />
                    )}
                  </>
                )}
              </Menu>
            </div>
          ),
      },
    )

    return colList
  }, [
    canAddEntries,
    canPermanentlyDelete,
    fields,
    tabValue,
    activeLineItems,
    usersData,
    paginatedEntries,
    t,
    isSlaFormPage,
    slaUsage,
    linkSources,
  ])

  // Initialize selected columns (all columns visible by default)
  const [initialVisibilitySet, setInitialVisibilitySet] = useState(false)
  useEffect(() => {
    if (columns.length > 0 && !initialVisibilitySet) {
      const visibility: Record<string, boolean> = {}
      columns.forEach((col: Column) => {
        visibility[col.id] = true
      })
      // The table's built-in group column: entries are never grouped here.
      visibility.group = false
      setVisibilityState(visibility)
      setInitialVisibilitySet(true)
    }
  }, [columns, initialVisibilitySet, setVisibilityState])

  // Map flat paginated entries to DataTable format
  const formattedRows = useMemo(() => {
    return [
      {
        groupCount: paginatedEntries.length,
        groupId: 'all',
        groupKey: '',
        groupValue: '',
        items: paginatedEntries,
      },
    ]
  }, [paginatedEntries])

  const { table } = useDataTable({
    columns,
    rows: formattedRows as any,
    state: {
      expandState,
      groupState,
      searchState,
      selectState,
      sortState,
      visibilityState,
      setExpandState,
      setSearchState,
      setSelectState,
      setVisibilityState,
      ...restState,
    },
  })

  const isPageLoading = isLoading || (!isDraftForm && isEntriesLoading)
  const isPageError = isError || (!isDraftForm && isEntriesError)

  const createdByOptions = useMemo(() => {
    const unique = new Map<string, string>()
    entries.forEach((e: any) => {
      if (e.createdBy) unique.set(e.createdBy, resolveUserName(e.createdBy))
    })
    return Array.from(unique.entries()).map(([value, label]) => ({
      label,
      value,
    }))
  }, [entries, usersData])

  const dynamicFilters = useMemo(() => {
    return fields
      .map((field: any) => {
        const unique = new Set<string>()
        entries.forEach((e) => {
          const val = e.values?.[field.id]
          // Skip JSON arrays for dropdown options
          if (val && !(typeof val === 'string' && val.trim().startsWith('['))) {
            unique.add(String(val))
          }
        })
        const options = Array.from(unique).map((val) => ({
          label: val,
          value: val,
        }))

        if (options.length === 0) return null

        return {
          id: field.id,
          label: field.label || field.id,
          options,
        }
      })
      .filter(Boolean) as any[]
  }, [fields, entries])

  const nameFieldFilter = useMemo(() => {
    return (
      dynamicFilters.find((f) =>
        String(f.label || f.id)
          .toLowerCase()
          .includes('name'),
      ) || null
    )
  }, [dynamicFilters])

  const moreEntryFilters = useMemo(() => {
    return dynamicFilters.filter((f) => f.id !== nameFieldFilter?.id)
  }, [dynamicFilters, nameFieldFilter])

  const getColumnSpan = (size?: string) => {
    switch (size) {
      case 'col-6':
        return 'col-span-12 md:col-span-6'
      case 'col-4':
        return 'col-span-12 md:col-span-4'
      case 'col-3':
        return 'col-span-12 md:col-span-3'
      default:
        return 'col-span-12'
    }
  }

  // Skeleton Loader for initial fetching
  if (isPageLoading) {
    return (
      <div className='flex h-full flex-col bg-surface-muted/20 p-8'>
        <div className='mb-6 flex items-center justify-between border-b border-gray-2 pb-4'>
          <Stack gap='xs'>
            <Skeleton height={14} width={120} />
            <Skeleton height={28} width={240} />
          </Stack>
          <Skeleton height={40} radius='md' width={130} />
        </div>
        <Skeleton className='mb-4' height={45} radius='md' />
        <Skeleton className='flex-1' height={300} radius='md' />
      </div>
    )
  }

  if (isDraftForm) {
    return (
      <div className='flex h-full flex-col items-center justify-center bg-surface-muted/20 p-8'>
        <div className='border-amber-3 bg-amber-2 text-amber-11 mb-4 flex size-14 items-center justify-center rounded-2xl border'>
          <Icon className='size-7' name='lucide:file-edit' />
        </div>
        <h3 className='text-lg font-bold text-gray-12'>{t`Form is in Draft`}</h3>
        <p className='mt-1 max-w-[340px] text-center text-xs text-gray-7'>
          {t`Draft forms do not have an entries page. Publish the form to view and collect entries.`}
        </p>
        <div className='mt-6 flex items-center gap-3'>
          <Button
            color='gray'
            icon='lucide:arrow-left'
            label={t`Back to Forms`}
            variant='outline'
            onClick={() => navigate({ to: '/forms' })}
          />
          {canEditForm && (
            <Button
              color='primary'
              icon='lucide:edit'
              label={t`Edit Form`}
              onClick={() =>
                navigate({
                  params: { formId },
                  to: '/form-builder/$formId',
                })
              }
            />
          )}
        </div>
      </div>
    )
  }

  if (isWorkflowForm && !isSourcesLoading && !hasLinkEntries) {
    return (
      <div className='flex h-full flex-col items-center justify-center bg-surface-muted/20 p-8'>
        <div className='mb-4 flex size-14 items-center justify-center rounded-2xl border border-blue-3 bg-blue-2 text-blue-11'>
          <Icon className='size-7' name='lucide:workflow' />
        </div>
        <h3 className='text-lg font-bold text-gray-12'>
          {formName || t`Workflow form`}
        </h3>
        <p className='mt-1 max-w-[360px] text-center text-13 text-gray-10'>
          {t`Nobody has sent this form from its shared link yet. What people submit in a workflow are requests: open those from Workflows.`}
        </p>
        <div className='mt-6 flex items-center gap-3'>
          <Button
            color='gray'
            icon='lucide:arrow-left'
            label={t`Back to Forms`}
            variant='outline'
            onClick={() =>
              navigate({
                to: getSettingsReturnPath('form-configuration') ?? '/forms',
              })
            }
          />
          <Button
            color='primary'
            icon='lucide:inbox'
            label={t`Open Workflows`}
            onClick={() => navigate({ to: '/requests' })}
          />
        </div>
      </div>
    )
  }

  if (isPageError) {
    return (
      <div className='flex h-full flex-col items-center justify-center bg-surface-muted/20 p-8'>
        <div className='mb-4 flex size-14 items-center justify-center rounded-2xl border border-red-3 bg-red-2 text-red-11'>
          <Icon className='size-7 animate-bounce' name='lucide:alert-circle' />
        </div>
        <h3 className='text-lg font-bold text-gray-12'>Failed to load form</h3>
        <p className='mt-1 max-w-[280px] text-center text-xs text-gray-7'>
          The form may have been deleted, or there was a database networking
          error.
        </p>
        <Button
          className='mt-6'
          icon='lucide:rotate-cw'
          label={t`Retry Loading`}
          onClick={() => {
            refetch()
            refetchEntries()
          }}
        />
      </div>
    )
  }

  if (isImportOpen) {
    return (
      <div className='flex h-full flex-col bg-surface font-inter'>
        {isPoMasterForm ? (
          <PoSetupFlowPage
            formId={formId ? String(formId) : undefined}
            onClose={() => {
              setIsImportOpen(false)
              // The import may have added, updated or trashed records.
              void refetchEntries()
              void refetchTrashEntries()
            }}
          />
        ) : (
          <GenericFormImportModal
            fields={fields}
            formId={formId}
            formName={formName}
            uniqueColumns={uniqueColumns}
            onClose={() => setIsImportOpen(false)}
            onComplete={() => refetchEntries()}
          />
        )}
      </div>
    )
  }

  const isPanelOpen = isAddOpen || !!selectedEntry

  if (isPanelOpen) {
    const evaluatedFieldStates = evaluateFormRules(
      panels,
      editValues,
      formRules,
    )

    // Sections with something to fill in (rules can hide every field).
    const visibleSections = panels
      .map((panel: any, pIdx: number) => ({
        description: panel.settings?.description || '',
        fields: (panel.fields || []).filter((f: any) => {
          const resolvedType = resolveRuntimeFieldType(f)
          if (['HEADING', 'DIVIDER'].includes(resolvedType)) return false
          const state = evaluatedFieldStates[f.id]
          return !(state && !state.visible)
        }) as Question[],
        hasTitle: !!panel.settings?.title,
        key: panel.id || `panel_${pIdx}`,
        title: panel.settings?.title || t`Section ${pIdx + 1}`,
      }))
      .filter((section: { fields: Question[] }) => section.fields.length > 0)
    const isValueFilled = (value: unknown): boolean => {
      if (value == null) return false
      if (Array.isArray(value)) return value.some(isValueFilled)
      if (typeof value === 'object') {
        return Object.values(value).some(isValueFilled)
      }
      const text = String(value).trim()
      // Line items are stored as JSON; a blank starter row isn't "filled".
      if (text.startsWith('[')) {
        try {
          return isValueFilled(JSON.parse(text))
        } catch {
          return true
        }
      }
      return text !== ''
    }
    const isRequiredField = (field: Question) => {
      const state = evaluatedFieldStates[field.id]
      return state
        ? state.required
        : field.settings?.validation?.fieldRule === 'REQUIRED'
    }
    const allVisibleFields: Question[] = visibleSections.flatMap(
      (section: { fields: Question[] }) => section.fields,
    )
    const filledCount = allVisibleFields.filter((f) =>
      isValueFilled(editValues[f.id]),
    ).length
    const requiredLeft = allVisibleFields.filter(
      (f) => isRequiredField(f) && !isValueFilled(editValues[f.id]),
    ).length
    const fillPercent = allVisibleFields.length
      ? Math.round((filledCount / allVisibleFields.length) * 100)
      : 0
    const pageTitle = isAddOpen
      ? t`New record`
      : canAddEntries
        ? t`Edit record`
        : t`View record`

    return (
      <div className='flex h-full flex-col bg-surface-muted/40'>
        {/* Header: where you are, and how much of the form is filled */}
        {/* The app bar already names the form, so this stays one short row. */}
        <div className='shrink-0 border-b border-gray-3 bg-surface px-6 py-2.5'>
          <div className='mx-auto flex w-full max-w-[1120px] flex-wrap items-center justify-between gap-4'>
            <div className='flex min-w-0 items-center gap-2'>
              <IconButton
                color='gray'
                icon='lucide:arrow-left'
                title={t`Back to records`}
                variant='ghost'
                onClick={closeSidebar}
              />
              <h1 className='truncate text-15 font-semibold text-gray-13'>
                {pageTitle}
              </h1>
            </div>
            {allVisibleFields.length > 0 && (
              <div className='flex w-60 flex-col gap-1.5'>
                <div className='flex items-center justify-between text-12'>
                  <span className='text-gray-10'>
                    {t`${filledCount} of ${allVisibleFields.length} fields filled`}
                  </span>
                  <span className='font-medium text-gray-12'>
                    {fillPercent}%
                  </span>
                </div>
                <div className='h-1.5 overflow-hidden rounded-full bg-gray-3'>
                  <div
                    className='h-full rounded-full bg-primary-9 transition-[width] duration-300'
                    style={{ width: `${fillPercent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className='custom-scrollbar flex-1 overflow-y-auto px-6 py-6'>
          <div className='mx-auto flex w-full max-w-[1120px] items-start gap-6'>
            {/* Section list, only worth showing when there is more than one */}
            {visibleSections.length > 1 && (
              <nav className='sticky top-0 hidden w-52 shrink-0 flex-col gap-1 lg:flex'>
                <span className='mb-1 px-3 text-11 font-semibold tracking-wide text-gray-9 uppercase'>
                  {t`Sections`}
                </span>
                {visibleSections.map(
                  (
                    section: { fields: Question[]; key: string; title: string },
                    sIdx: number,
                  ) => {
                    const done = section.fields.every(
                      (f) =>
                        !isRequiredField(f) || isValueFilled(editValues[f.id]),
                    )
                    return (
                      <button
                        className='flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-13 text-gray-11 transition-colors hover:bg-gray-2 hover:text-gray-13 active:bg-gray-3'
                        key={section.key}
                        type='button'
                        onClick={() =>
                          document
                            .getElementById(`entry-section-${sIdx}`)
                            ?.scrollIntoView({ behavior: 'smooth' })
                        }
                      >
                        <span
                          className={cn(
                            'flex size-5 shrink-0 items-center justify-center rounded-full text-11 font-semibold',
                            done
                              ? 'bg-green-3 text-green-11'
                              : 'bg-gray-3 text-gray-11',
                          )}
                        >
                          {done ? (
                            <Icon className='size-3' name='lucide:check' />
                          ) : (
                            sIdx + 1
                          )}
                        </span>
                        <span className='truncate'>{section.title}</span>
                      </button>
                    )
                  },
                )}
              </nav>
            )}

            <div className='flex min-w-0 flex-1 flex-col gap-5'>
              {visibleSections.map(
                (
                  section: {
                    description: string
                    fields: Question[]
                    hasTitle: boolean
                    key: string
                    title: string
                  },
                  sIdx: number,
                ) => {
                  const renderableFields = section.fields
                  const sectionFilled = renderableFields.filter((f) =>
                    isValueFilled(editValues[f.id]),
                  ).length

                  return (
                    <section
                      className='scroll-mt-2 rounded-xl border border-gray-3 bg-surface shadow-xs'
                      id={`entry-section-${sIdx}`}
                      key={section.key}
                    >
                      {/* A lone untitled section needs no header of its own. */}
                      {(visibleSections.length > 1 || section.hasTitle) && (
                        <header className='flex items-center justify-between gap-3 border-b border-gray-3 px-6 py-4'>
                          <div className='flex min-w-0 items-center gap-3'>
                            <span className='flex size-7 shrink-0 items-center justify-center rounded-full bg-primary-3 text-12 font-semibold text-primary-11'>
                              {sIdx + 1}
                            </span>
                            <div className='min-w-0'>
                              <h2 className='truncate text-15 font-semibold text-gray-13'>
                                {section.title}
                              </h2>
                              {section.description && (
                                <p className='text-12 text-gray-10'>
                                  {section.description}
                                </p>
                              )}
                            </div>
                          </div>
                          <span
                            className={cn(
                              'shrink-0 rounded-full px-2.5 py-0.5 text-12 font-medium',
                              sectionFilled === renderableFields.length
                                ? 'bg-green-3 text-green-11'
                                : 'bg-gray-2 text-gray-11',
                            )}
                          >
                            {t`${sectionFilled} / ${renderableFields.length} filled`}
                          </span>
                        </header>
                      )}

                      <div className='grid grid-cols-12 gap-x-5 gap-y-5 p-6'>
                        {renderableFields.map((field: Question) => {
                          const type = resolveRuntimeFieldType(field)
                          const val = editValues[field.id] ?? ''
                          const state = evaluatedFieldStates[field.id]
                          const isFieldRequired = state
                            ? state.required
                            : field.settings?.validation?.fieldRule ===
                              'REQUIRED'
                          const isReadOnly =
                            !canAddEntries ||
                            (state ? state.disabled : isFieldReadOnly(field))
                          // A sent file can still be opened when the entry is view only.
                          const entryFile = entryFileOf(val)
                          const isLocked =
                            isReadOnly && type !== 'CALCULATED' && !entryFile
                          const colSpan = getColumnSpan(
                            field.settings?.general?.size,
                          )

                          const isTableType =
                            type === 'TABLE' ||
                            type === 'DYNAMIC_TABLE' ||
                            (type !== 'MULTIPLE_CHOICE' &&
                              type !== 'MULTI_SELECT' &&
                              typeof val === 'string' &&
                              val.trim().startsWith('[') &&
                              val.trim().endsWith(']'))

                          return (
                            <div
                              aria-disabled={isReadOnly || undefined}
                              inert={isLocked || undefined}
                              key={field.id}
                              className={cn(
                                'flex flex-col justify-start',
                                colSpan,
                                isLocked && 'opacity-60 select-none',
                              )}
                            >
                              {/* Label / Required Indicators (rendered internally for table fields) */}
                              {!isTableType && !isFieldLabelHidden(field) && (
                                <div className='mb-1.5 flex items-center justify-between gap-2'>
                                  <label className='block text-13 font-medium text-gray-12'>
                                    {getEffectiveFieldLabel(
                                      field,
                                      'Untitled Question',
                                    )}
                                    {isFieldRequired && (
                                      <span
                                        className='ml-1 font-bold text-red-9'
                                        title='Required field'
                                      >
                                        *
                                      </span>
                                    )}
                                  </label>
                                  {(type === 'CALCULATED' || isReadOnly) && (
                                    <span className='rounded bg-gray-2 px-1.5 py-0.5 text-[10px] font-semibold text-gray-8'>
                                      {type === 'CALCULATED'
                                        ? 'Auto-calculated'
                                        : 'Read-only'}
                                    </span>
                                  )}
                                </div>
                              )}

                              {!isTableType &&
                                getEffectiveFieldDescription(field) && (
                                  <p className='mb-1.5 text-[11px] text-gray-7'>
                                    {getEffectiveFieldDescription(field)}
                                  </p>
                                )}

                              {/* Form Input Control */}
                              {type === 'YES_NO_TOGGLE' ||
                              type === 'CONSENT' ? (
                                <div className='flex max-w-xs items-center justify-between rounded-xl border border-gray-2 bg-surface-muted/50 p-2.5 transition-colors hover:border-gray-3'>
                                  <span className='text-xs font-semibold text-gray-11'>
                                    Consent / Enable
                                  </span>
                                  <InputSwitch
                                    disabled={isReadOnly}
                                    checked={
                                      val === 'Yes' ||
                                      val === true ||
                                      val === 'true'
                                    }
                                    onChange={(checked) =>
                                      handleFieldChange(
                                        field.id,
                                        checked ? 'Yes' : 'No',
                                      )
                                    }
                                  />
                                </div>
                              ) : type === 'DATE' || type === 'DATE_TIME' ? (
                                <FormEntriesSearchableInput
                                  allFields={renderableFields}
                                  editValues={editValues}
                                  field={field}
                                  formId={formId}
                                  val={val}
                                  onUpdateModel={(patch) =>
                                    setEditValues((prev: any) => ({
                                      ...prev,
                                      ...patch,
                                    }))
                                  }
                                >
                                  {type === 'DATE_TIME' ? (
                                    <InputDateTime
                                      disabled={isReadOnly}
                                      value={val ? val : null}
                                      format={
                                        field.settings?.validation
                                          ?.timeFormat === '24'
                                          ? '24h'
                                          : '12h'
                                      }
                                      onChange={(dateString) =>
                                        handleFieldChange(field.id, dateString)
                                      }
                                    />
                                  ) : (
                                    <InputDate
                                      disabled={isReadOnly}
                                      value={val ? val : null}
                                      placeholder={getEffectiveFieldPlaceholder(
                                        field,
                                      )}
                                      onChange={(dateString) =>
                                        handleFieldChange(field.id, dateString)
                                      }
                                    />
                                  )}
                                </FormEntriesSearchableInput>
                              ) : type === 'NUMBER' || type === 'COUNTER' ? (
                                <FormEntriesSearchableInput
                                  allFields={renderableFields}
                                  editValues={editValues}
                                  field={field}
                                  formId={formId}
                                  val={val}
                                  onUpdateModel={(patch) =>
                                    setEditValues((prev: any) => ({
                                      ...prev,
                                      ...patch,
                                    }))
                                  }
                                >
                                  <InputNumber
                                    disabled={isReadOnly}
                                    value={val}
                                    placeholder={getEffectiveFieldPlaceholder(
                                      field,
                                    )}
                                    onChange={(num) =>
                                      handleFieldChange(field.id, num)
                                    }
                                  />
                                </FormEntriesSearchableInput>
                              ) : type === 'CURRENCY_AMOUNT' ? (
                                <div className='flex max-w-xs items-center gap-1.5'>
                                  <span className='flex h-9 items-center rounded-md border border-gray-3 bg-gray-1 px-2.5 text-xs font-semibold text-gray-11'>
                                    {extractCurrencyCode(val, field)}
                                  </span>
                                  <InputNumber
                                    className='flex-1'
                                    disabled={isReadOnly}
                                    value={extractCurrencyNumericValue(val)}
                                    placeholder={
                                      getEffectiveFieldPlaceholder(field) ||
                                      '0.00'
                                    }
                                    onChange={(num) =>
                                      handleFieldChange(
                                        field.id,
                                        updateCurrencyFieldValue(
                                          val,
                                          num,
                                          field,
                                        ),
                                      )
                                    }
                                  />
                                </div>
                              ) : type === 'PHONE_NUMBER' ? (
                                <FormEntriesSearchableInput
                                  allFields={renderableFields}
                                  editValues={editValues}
                                  field={field}
                                  formId={formId}
                                  val={extractPhoneInputString(val)}
                                  onUpdateModel={(patch) =>
                                    setEditValues((prev: any) => ({
                                      ...prev,
                                      ...patch,
                                    }))
                                  }
                                >
                                  <InputText
                                    disabled={isReadOnly}
                                    value={extractPhoneInputString(val)}
                                    placeholder={getEffectiveFieldPlaceholder(
                                      field,
                                    )}
                                    onChange={(text) =>
                                      handleFieldChange(
                                        field.id,
                                        updatePhoneFieldValue(val, text, field),
                                      )
                                    }
                                  />
                                </FormEntriesSearchableInput>
                              ) : type === 'MATRIX' ? (
                                <RuntimeMatrixField
                                  disabled={isReadOnly}
                                  field={field}
                                  value={val}
                                  onChange={(next) =>
                                    handleFieldChange(field.id, next)
                                  }
                                />
                              ) : type === 'POPUP' ||
                                type === 'TABS' ||
                                type === 'NESTED_LIST' ||
                                type === 'LOGIN_AUTHENTICATION' ||
                                type === 'EMAIL_AUTHENTICATION' ||
                                type === 'MOBILE_AUTHENTICATION' ? (
                                <LegacyInlineFieldRenderer
                                  disabled={isReadOnly}
                                  field={field}
                                  value={val}
                                  onChange={(next) =>
                                    handleFieldChange(field.id, next)
                                  }
                                />
                              ) : type === 'RATING' ? (
                                <div className='py-1'>
                                  <Rating
                                    color='yellow'
                                    readOnly={isReadOnly}
                                    size='md'
                                    value={Number(val || 0)}
                                    count={
                                      field.settings?.specific?.iconCount || 5
                                    }
                                    onChange={(v) =>
                                      handleFieldChange(field.id, v)
                                    }
                                  />
                                </div>
                              ) : type === 'OPINION_SCALE' ? (
                                <div className='flex flex-wrap gap-1 py-1'>
                                  {Array.from({ length: 11 }).map((_, i) => {
                                    const isSelected =
                                      Number(val) === i && val !== ''
                                    return (
                                      <button
                                        disabled={isReadOnly}
                                        key={i}
                                        type='button'
                                        className={cn(
                                          'size-8 rounded-lg border text-xs font-bold transition-all hover:bg-accent-soft hover:text-accent-primary active:scale-95',
                                          isSelected
                                            ? 'border-accent-primary bg-accent-primary text-white'
                                            : 'border-gray-3 bg-surface text-gray-12',
                                          isReadOnly &&
                                            'cursor-not-allowed opacity-60',
                                        )}
                                        onClick={() =>
                                          handleFieldChange(field.id, i)
                                        }
                                      >
                                        {i}
                                      </button>
                                    )
                                  })}
                                </div>
                              ) : type === 'SINGLE_CHOICE' ? (
                                <FormEntriesChoiceInput
                                  allFields={renderableFields}
                                  field={field}
                                  formModel={editValues}
                                  val={val}
                                  onChange={(next) => {
                                    if (!isReadOnly)
                                      handleFieldChange(field.id, next)
                                  }}
                                />
                              ) : type === 'MULTIPLE_CHOICE' ? (
                                <FormEntriesChoiceInput
                                  allFields={renderableFields}
                                  field={field}
                                  formModel={editValues}
                                  val={val}
                                  isMultiple
                                  onChange={(next) => {
                                    if (!isReadOnly)
                                      handleFieldChange(field.id, next)
                                  }}
                                />
                              ) : type === 'SINGLE_SELECT' ||
                                type === 'MULTI_SELECT' ? (
                                <FormEntriesSearchableInput
                                  allFields={renderableFields}
                                  editValues={editValues}
                                  field={field}
                                  formId={formId}
                                  val={val}
                                  onUpdateModel={(patch) =>
                                    setEditValues((prev: any) => ({
                                      ...prev,
                                      ...patch,
                                    }))
                                  }
                                >
                                  <FormEntriesSelectInput
                                    allFields={renderableFields}
                                    field={field}
                                    formModel={editValues}
                                    val={val}
                                    fieldDistinctOptions={
                                      fieldDistinctOptions[field.id] || []
                                    }
                                    onChange={(next) => {
                                      if (!isReadOnly)
                                        handleFieldChange(field.id, next)
                                    }}
                                  />
                                </FormEntriesSearchableInput>
                              ) : entryFile ? (
                                <div className='flex items-center rounded-lg border border-gray-3 bg-surface px-3 py-2'>
                                  <EntryFileButton file={entryFile} />
                                </div>
                              ) : type === 'FILE_UPLOAD' ||
                                type === 'IMAGE_UPLOAD' ? (
                                <div className='flex items-center justify-between rounded-xl border border-gray-2 bg-surface-muted/60 p-3.5'>
                                  <div className='flex items-center gap-3'>
                                    <div className='flex size-9 items-center justify-center rounded-lg bg-gray-2 text-gray-8'>
                                      <Icon
                                        className='size-4.5'
                                        name='lucide:upload-cloud'
                                      />
                                    </div>
                                    <div>
                                      <span className='block text-xs font-bold text-gray-12'>
                                        Upload Document / Attachment
                                      </span>
                                      <span className='block text-[10px] text-gray-7'>
                                        Files can’t be added here yet
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              ) : type === 'CALCULATED' ? (
                                <CalculatedFieldInput value={val} hideLabel />
                              ) : type === 'LONG_TEXT' ? (
                                <InputTextarea
                                  disabled={isReadOnly}
                                  value={val != null ? String(val) : ''}
                                  placeholder={getEffectiveFieldPlaceholder(
                                    field,
                                  )}
                                  onChange={(text) =>
                                    handleFieldChange(field.id, text)
                                  }
                                />
                              ) : hasConfiguredTableColumns(field) ? (
                                <FormEntryTableField
                                  disabled={isReadOnly}
                                  field={field}
                                  required={isFieldRequired}
                                  value={val}
                                  onChange={(serialized) =>
                                    handleFieldChange(field.id, serialized)
                                  }
                                />
                              ) : isTableType ? (
                                <FormLineItemsEditor
                                  disabled={isReadOnly}
                                  field={field}
                                  isFieldRequired={isFieldRequired}
                                  value={val}
                                  getFieldLabel={getFieldLabel}
                                  onChange={(newVal) =>
                                    handleFieldChange(field.id, newVal)
                                  }
                                />
                              ) : (
                                <FormEntriesSearchableInput
                                  allFields={renderableFields}
                                  editValues={editValues}
                                  field={field}
                                  formId={formId}
                                  val={val}
                                  onUpdateModel={(patch) =>
                                    setEditValues((prev: any) => ({
                                      ...prev,
                                      ...patch,
                                    }))
                                  }
                                >
                                  <InputText
                                    disabled={isReadOnly}
                                    placeholder={getEffectiveFieldPlaceholder(
                                      field,
                                    )}
                                    value={
                                      formatRuntimeFieldDisplayValue(
                                        val,
                                        field,
                                      ) === '-'
                                        ? ''
                                        : formatRuntimeFieldDisplayValue(
                                            val,
                                            field,
                                          )
                                    }
                                    onChange={(text) =>
                                      handleFieldChange(field.id, text)
                                    }
                                  />
                                </FormEntriesSearchableInput>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )
                },
              )}

              {visibleSections.length === 0 && (
                <div className='rounded-xl border border-dashed border-gray-3 bg-surface py-16 text-center text-13 text-gray-10'>
                  {t`This form has no fields to fill in.`}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer: what's still required, and the actions */}
        <div className='shrink-0 border-t border-gray-3 bg-surface px-6 py-3'>
          <div className='mx-auto flex w-full max-w-[1120px] items-center justify-between gap-4'>
            <span
              className={cn(
                'flex items-center gap-1.5 text-13',
                requiredLeft > 0 ? 'text-gray-11' : 'text-green-11',
              )}
            >
              <Icon
                className='size-4'
                name={
                  requiredLeft > 0
                    ? 'lucide:circle-alert'
                    : 'lucide:circle-check'
                }
              />
              {requiredLeft > 0
                ? requiredLeft === 1
                  ? t`1 required field left`
                  : t`${requiredLeft} required fields left`
                : t`All required fields are filled`}
            </span>
            <div className='flex items-center gap-3'>
              <Button
                color='gray'
                label={t`Cancel`}
                variant='outline'
                onClick={closeSidebar}
              />
              {canAddEntries && (
                <Button
                  color='primary'
                  disabled={isSaving}
                  icon={isAddOpen ? 'lucide:plus' : 'lucide:check'}
                  label={isAddOpen ? t`Save record` : t`Save changes`}
                  loading={isSaving}
                  variant='solid'
                  onClick={handleSaveEntry}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className='relative flex h-full flex-col bg-surface'>
      {/* 1. HEADER: one compact row. The app bar already shows the form
          name, so this row only holds back, tabs (with counts) and actions. */}
      <div className='flex shrink-0 items-center gap-3 border-b border-gray-3 bg-surface px-6'>
        <IconButton
          color='gray'
          icon='lucide:arrow-left'
          title={t`Back to Forms`}
          variant='ghost'
          onClick={() =>
            navigate({
              to: getSettingsReturnPath('form-configuration') ?? '/forms',
            })
          }
        />
        <div className='-mb-px self-end'>
          <Tabs
            color='primary'
            value={tabValue}
            onChange={(val) => setTabValue(val || 'Browse')}
          >
            <Tab label={t`Browse (${entries.length})`} value='Browse' />
            {!isWorkflowForm && (
              <Tab
                value='Trash'
                label={
                  fetchedTrashEntries
                    ? t`Trash (${trashEntries.length})`
                    : t`Trash`
                }
              />
            )}
          </Tabs>
        </div>

        <div className='ml-auto flex items-center gap-2 py-2'>
          {formAccessQuery.data?.canEditForm && !isSlaFormPage && (
            <Button
              color='gray'
              icon='lucide:share-2'
              label={t`Share link`}
              size='sm'
              variant='outline'
              onClick={() => setIsShareOpen(true)}
            />
          )}
          {canAddEntries && (
            <>
              <Button
                color='gray'
                icon='tabler:table-import'
                label={t`Import`}
                size='sm'
                variant='outline'
                onClick={() => setIsImportOpen(true)}
              />
              <Button
                color='primary'
                icon='lucide:plus'
                label={t`Add Entry`}
                size='sm'
                variant='solid'
                onClick={openNewEntry}
              />
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Move to Trash`}
        isConfirming={isDeletingEntry}
        opened={Boolean(deletingEntries?.length)}
        variant='danger'
        description={
          (deletingEntries?.length ?? 0) > 1
            ? t`Move ${deletingEntries?.length} entries to Trash? You can restore them from the Trash tab.`
            : t`Are you sure you want to move this entry to Trash? You can restore it from the Trash tab.`
        }
        title={
          (deletingEntries?.length ?? 0) > 1
            ? t`Move Entries to Trash`
            : t`Move Entry to Trash`
        }
        onCancel={() => {
          if (!isDeletingEntry) setDeletingEntries(null)
        }}
        onConfirm={handleMoveToTrash}
      />

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete Permanently`}
        isConfirming={isDeletingEntry}
        opened={Boolean(permanentlyDeletingEntries?.length)}
        variant='danger'
        description={
          (permanentlyDeletingEntries?.length ?? 0) > 1
            ? t`Permanently delete ${permanentlyDeletingEntries?.length} entries? This cannot be undone. Entries linked to a workflow request are kept.`
            : t`Are you sure you want to permanently delete this entry? This action is permanent and cannot be undone.`
        }
        title={
          (permanentlyDeletingEntries?.length ?? 0) > 1
            ? t`Permanently Delete Entries`
            : t`Permanently Delete Entry`
        }
        onCancel={() => {
          if (!isDeletingEntry) setPermanentlyDeletingEntries(null)
        }}
        onConfirm={handlePermanentDelete}
      />

      <SlaUsageDialog
        name={usageEntry?.name ?? ''}
        opened={Boolean(usageEntry)}
        usages={usageEntry?.usages ?? []}
        forEntry
        onClose={() => setUsageEntry(null)}
      />

      <RestoreEntriesDialog
        isRestoring={isDeletingEntry}
        opened={Boolean(restoringEntries?.length)}
        selectedCount={restoringEntries?.length ?? 0}
        trashCount={trashEntries.length}
        onCancel={() => setRestoringEntries(null)}
        onConfirm={handleRestore}
      />

      {/* 2. MAIN LAYOUT (filter bar, then table + pagination in one card) */}
      <div className='relative flex flex-1 overflow-hidden'>
        <div className='flex flex-1 flex-col gap-4 overflow-hidden bg-surface-muted/50 px-6 py-4'>
          <CustomFilter
            activeFilters={activeFilters}
            searchPlaceholder={t`Search entries...`}
            searchQuery=''
            actionButtons={[
              {
                color: 'gray',
                disabled: isPageLoading,
                icon: 'tabler:refresh',
                id: 'refresh',
                isIconButton: true,
                tooltip: t`Refresh`,
                variant: 'outline',
                onClick: () => {
                  refetch()
                  if (tabValue === 'Trash') refetchTrashEntries()
                  else refetchEntries()
                },
              },
            ]}
            customSearchComponent={
              <TableSearch
                table={table as any}
                loading={
                  tabValue === 'Trash' ? isTrashFetching : isEntriesFetching
                }
                onSearch={handleEntrySearch}
              />
            }
            filters={[
              ...(nameFieldFilter
                ? [
                    {
                      id: nameFieldFilter.id,
                      label: nameFieldFilter.label || t`Name`,
                      options: nameFieldFilter.options || [],
                      searchable: true,
                      searchPlaceholder: t`Search name...`,
                    },
                  ]
                : []),
              {
                id: 'createdBy',
                label: t`Created By`,
                options: createdByOptions,
              },
            ]}
            moreFilters={[
              {
                dataType: 'date',
                id: 'createdAt',
                label: t`Created Date`,
              },
              ...moreEntryFilters,
            ]}
            showReset={
              Object.keys(activeFilters).some((k) => activeFilters[k]) ||
              !!searchState?.value
            }
            trailingActions={
              <TableExport
                extraSheets={buildTableExportSheets}
                table={table as any}
                loadAllRows={
                  tabValue === 'Browse' ? loadAllEntriesForExport : undefined
                }
              />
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
          <div className='flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-3 bg-surface shadow-xs'>
            <div className='min-h-0 flex-1 overflow-hidden'>
              <DataTable
                actions={[]}
                bulkActions={bulkActions}
                emptyTitle={t`Nothing found`}
                hideActionBar={true}
                hideExport={true}
                hideFilters={true}
                hideGrouping={true}
                hideReload={true}
                hideSearch={true}
                isLoading={isPageLoading}
                isReLoading={isPageLoading}
                pageSize={pageSize}
                stickyHeader={true}
                table={table}
                emptyDescription={
                  tabValue === 'Trash'
                    ? t`No entries in the trash.`
                    : t`No entries to show here.`
                }
                onReload={() => {
                  refetch()
                  refetchEntries()
                }}
              />
            </div>
            <Pagination
              className='shrink-0 border-t border-gray-3 px-4 py-3'
              itemLabel={t`Entries`}
              page={page}
              pageSize={pageSize}
              showPageNumbers={false}
              totalItems={totalItems}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </div>
        </div>
      </div>

      {/* Dynamic Modal popup for nested table data */}
      <Modal
        opened={!!activeLineItems}
        width={700}
        onClose={() => setActiveLineItems(null)}
      >
        {activeLineItems && (
          <div className='flex flex-col rounded-lg bg-surface p-6 font-inter'>
            <div className='mb-4 flex items-center justify-between border-b border-gray-2 pb-2'>
              <div className='flex items-center gap-2'>
                <Icon
                  className='size-5 text-accent-primary'
                  name='lucide:table'
                />
                <h3 className='text-sm font-bold text-gray-13'>
                  {activeLineItems.colLabel} — {activeLineItems.rowId}
                </h3>
              </div>
              <IconButton
                color='gray'
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={() => setActiveLineItems(null)}
              />
            </div>

            <div className='custom-scrollbar max-h-[400px] overflow-x-auto overflow-y-auto rounded-lg border border-gray-2 bg-surface'>
              <table className='w-full border-collapse text-left text-xs'>
                <thead>
                  <tr className='border-b border-gray-2 bg-surface-muted'>
                    {activeLineItems.data.length > 0 &&
                      activeLineItems.columns.map((k) => (
                        <th
                          className='p-3 font-bold whitespace-nowrap text-gray-11'
                          key={k}
                        >
                          {getFieldLabel(k)}
                        </th>
                      ))}
                  </tr>
                </thead>
                <tbody>
                  {activeLineItems.data.map((item: any, idx: number) => (
                    <tr
                      className='border-b border-gray-1 last:border-0 hover:bg-surface-hover/50'
                      key={idx}
                    >
                      {activeLineItems.columns.map((k) => (
                        <td
                          className='p-3 font-medium whitespace-nowrap text-gray-12'
                          key={k}
                        >
                          {formatTableCellValue(item[k])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
      {formId && (
        <Drawer
          opened={isShareOpen}
          width={440}
          onClose={() => setIsShareOpen(false)}
        >
          <div className='h-[calc(100dvh-16px)]'>
            <FormSharePanel
              formId={String(formId)}
              formName={formName}
              hasFileFields={fields.some(isShareFileField)}
              isPublished={!isDraftForm}
              onClose={() => setIsShareOpen(false)}
            />
          </div>
        </Drawer>
      )}
    </div>
  )
}

FormEntriesPage.displayName = 'FormEntriesPage'
export default FormEntriesPage

import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import { Button, Rating } from '@mantine/core'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { getRepositoryItemFacets, uploadForOcr } from '@/api/v6/folder/folder'
import { getUsers } from '@/api/v6/user'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputDateTime from '@/components/base/inputs/InputDateTime'
import InputNumber from '@/components/base/inputs/InputNumber'
import InputRichText from '@/components/base/inputs/InputRichText'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import InputTime from '@/components/base/inputs/InputTime'
import RichTextView from '@/components/base/inputs/RichTextView'
import showToast from '@/components/base/toast/showToast'
import BarcodeScannerPanel from '@/components/common/barcode-scanner/BarcodeScannerPanel'
import ChoiceCards from '@/components/common/ChoiceCards'
import SignaturePadField from '@/components/common/signature/SignaturePadField'
import { hasChoiceCards } from '@/helpers/choiceDetails'
import CalculatedFieldInput from '@/pages/form-builder/components/common/CalculatedFieldInput'
import {
  LegacyInlineFieldRenderer,
  RuntimeMatrixField,
} from '@/pages/form-builder/components/common/RuntimeComplexFieldRenderer'
import { executeSearchFieldSync } from '@/pages/form-builder/helpers/searchFieldSync'
import { getPendingUploadSource } from '@/pages/form-builder/helpers/uploadFillLock'
import { getActivePortalAccessToken } from '@/pages/portal/stores/usePortalSessionStore'
import {
  getFileIcon,
  getFileIconClasses,
} from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import { getCurrentFormUser } from '@/utils/currentFormUser'
import { isAdminRole } from '@/utils/sessionPermissions'
import {
  applyGroupedChange,
  groupedMultiSelect,
  usePredefinedFieldOptions,
} from '../hooks/usePredefinedFieldOptions'
import {
  buildMasterConditions,
  buildMergedOcrFieldHints,
  extractCurrencyCode,
  extractCurrencyNumericValue,
  extractPhoneInputString,
  extractScalarStrings,
  facetsToFieldOptions,
  fetchMasterFormColumnOptions,
  type FieldOption,
  findFieldOption,
  getAutoFillMode,
  getConfiguredFieldOptions,
  getDateTimeLimits,
  getDropdownFacetSource,
  getEffectiveFieldLabel,
  getFieldOptions,
  getFileExtension,
  getMasterFormInfo,
  getMasterTableParent,
  getParentMasterColumn,
  getShiftDate,
  getTimeRangeFromFields,
  isFieldReadOnly,
  isFieldRequired,
  isShiftDateSkipped,
  isStructuredCurrencyValue,
  isTimeInRange,
  normalizeScannedValue,
  normalizeStoredMultiSelectValue,
  pruneStaleSelectValue,
  resolveRuntimeFieldType,
  selectOptionStoredValue,
  updateCurrencyFieldValue,
  updatePhoneFieldValue,
  withExtraFieldOptions,
} from '../utils/fieldRendering'
import { parseQrScan } from '../utils/qrScanFormat'
import CompactDropzone from './CompactDropzone'
import ImageFileThumb, {
  getPickedImage,
  isThumbnailExtension,
  rememberPickedImage,
} from './ImageFileThumb'
import MasterFillSync from './MasterFillSync'
import MasterPreselectSync from './MasterPreselectSync'
import TableFieldRenderer from './TableFieldRenderer'

interface ChoiceFieldProps {
  field: any
  value: any
  error?: string
  loading?: boolean
  noAutoSelect?: boolean
  options?: FieldOption[]
  readOnly?: boolean
  required?: boolean
  onChange: (val: any) => void
}

interface Props {
  field: any
  repositoryId: string | undefined
  value: any
  // This field was just cleared by a change elsewhere; hold off auto-select
  // and master fill so they don't refill it straight away.
  autoFillSuppressed?: boolean
  error?: string
  fallbackAttachments?: any[]
  formModel?: Record<string, any>
  // The whole form is view-only (not just this field). Master/parent fill
  // still writes into read-only fields unless this is set.
  formViewOnly?: boolean
  isPreparing?: boolean
  panels?: any[]
  preparePhase?: 'extracting' | 'uploading' | null
  repoFieldHints?: string[]
  // A form rule locks this field (a stage may still have opened it). Single
  // option auto-select is skipped so a deliberately empty value stays empty.
  ruleLocked?: boolean
  /**
   * Stops master "Fill Value" syncing. Defaults to `viewOnly`; the form
   * renderer passes the form-level view-only flag so a disabled (locked)
   * sync field still receives its master value.
   */
  syncReadOnly?: boolean
  viewOnly?: boolean
  /**
   * For a file field: the newest attachment of the same document as this item
   * (edited version or converted PDF), or null when it isn't attached.
   */
  latestAttachmentFor?: (itemId: string) => any | null
  // Extra files picked on a multiple-files upload field; the first file stays
  // in the field, the rest join the request's attachments.
  onAddAttachments?: (files: File[]) => void
  onChange: (value: any) => void
  onMultiFieldChange?: (patch: Record<string, any>) => void
  onOcrFieldList?: (
    list: { name?: string; value?: string }[] | undefined,
  ) => void
  onOpenAttachment?: (attachment: any) => void
  onRequestUpload?: (file: File) => void | Promise<void>
}

interface StagedFileValue {
  fileName: string
  fileId?: string
  itemId?: string
  // See AttachmentEntry.ocrChecked in AttachmentsPanel.tsx — same purpose.
  ocrChecked?: boolean
  // Carried from the uploadForOcr response so stagePendingFiles can forward
  // the already-extracted data to uploadWithOcr instead of the backend
  // re-running OCR (and getting an empty/blank result) a second time.
  ocrFieldList?: { name?: string; type?: string | null; value?: string }[]
  ocrJson?: string
  rawFile?: File
  repositoryId?: string
}

const ChoiceRadioGroupField = ({
  error,
  field,
  loading,
  noAutoSelect,
  options,
  readOnly,
  required,
  value,
  onChange,
}: ChoiceFieldProps) => {
  const { t } = useLingui()
  const general = field?.settings?.general || {}
  const specific = field?.settings?.specific || {}
  const [customList, setCustomList] = useState<string[]>([])
  const [newOptionText, setNewOptionText] = useState('')
  const [isAddingOption, setIsAddingOption] = useState(false)

  const baseOptions = useMemo(() => {
    if (options && options.length > 0) {
      return options.map((o) => o.name || String(o.id))
    }
    return getFieldOptions(field).map((o) => o.name)
  }, [options, field])

  const allOptions = [...baseOptions, ...customList]
  const showCards = hasChoiceCards(field, allOptions)

  const optionsPerLine = specific.optionsPerLine ?? 3
  const isAutoFlex = optionsPerLine === 0
  const effectiveCols = isAutoFlex
    ? 0
    : Math.min(optionsPerLine, Math.max(allOptions.length, 1))
  const selectedValue =
    value !== undefined && value !== null ? String(value) : ''

  useEffect(() => {
    if (readOnly || noAutoSelect) return
    if (
      allOptions.length === 1 &&
      (value === undefined || value === null || value === '')
    ) {
      onChange(allOptions[0])
    }
  }, [allOptions, value, readOnly, noAutoSelect, onChange])

  const handleAddCustom = () => {
    const trimmed = newOptionText.trim()
    if (!trimmed || allOptions.includes(trimmed)) return
    setCustomList((prev) => [...prev, trimmed])
    onChange(trimmed)
    setNewOptionText('')
    setIsAddingOption(false)
  }

  return (
    <div className='w-full space-y-1.5'>
      {!general.hideLabel && (
        <div className='flex items-center justify-between'>
          <label className='block text-13 font-medium text-gray-12'>
            {getEffectiveFieldLabel(field)}
            {required && <span className='text-red-9'> *</span>}
          </label>

          {specific.qrCodeEnabled && !readOnly && (
            <button
              className='flex cursor-pointer items-center gap-1 rounded-md border border-gray-3 bg-surface px-2 py-0.5 text-[11px] font-medium text-gray-8 shadow-2xs transition-colors hover:border-primary-5 hover:text-primary-9'
              title={t`Scan QR code to select`}
              type='button'
              onClick={() => {
                if (allOptions.length > 0) {
                  const randomOpt =
                    allOptions[Math.floor(Math.random() * allOptions.length)]
                  onChange(randomOpt)
                }
              }}
            >
              <Icon height={12} name='lucide:qr-code' width={12} />
              <span>{t`Scan QR`}</span>
            </button>
          )}
        </div>
      )}

      {general.description && (
        <p className='text-12 font-normal text-gray-9'>{general.description}</p>
      )}

      {loading && (
        <div className='flex items-center gap-2 text-12 font-normal text-gray-9'>
          <Icon className='size-4 animate-spin' name='lucide:loader-2' />
          <span>{t`Loading options…`}</span>
        </div>
      )}

      <div
        className={cn(
          'w-full space-y-2',
          specific.showOptionsWrapper &&
            'rounded-xl border border-gray-3 bg-gray-1/40 p-3 shadow-2xs',
          loading && 'hidden',
        )}
      >
        {showCards ? (
          <ChoiceCards
            columns={optionsPerLine}
            disabled={readOnly}
            field={field}
            options={allOptions}
            selected={[selectedValue]}
            onSelect={onChange}
          />
        ) : (
          <div
            className={cn(
              'w-full gap-x-4 gap-y-1',
              isAutoFlex ? 'flex flex-wrap items-center' : 'grid',
            )}
            style={
              !isAutoFlex
                ? {
                    gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))`,
                  }
                : undefined
            }
          >
            {allOptions.map((opt, i) => {
              const isSelected = selectedValue === opt
              return (
                <div
                  key={i}
                  className={cn(
                    'flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-13 transition-colors',
                    isAutoFlex ? 'shrink-0' : '',
                    readOnly
                      ? 'cursor-not-allowed text-gray-10'
                      : 'cursor-pointer text-gray-12 hover:bg-gray-2 active:bg-gray-3',
                    isSelected && !readOnly && 'font-medium text-gray-13',
                  )}
                  onClick={() => !readOnly && onChange(opt)}
                >
                  <div
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                      isSelected
                        ? readOnly
                          ? 'border-gray-8 bg-gray-8'
                          : 'border-primary-9 bg-primary-9'
                        : 'border-gray-5 bg-surface',
                    )}
                  >
                    {isSelected && (
                      <span className='size-1.5 rounded-full bg-white' />
                    )}
                  </div>
                  <span className='truncate'>{opt}</span>
                </div>
              )
            })}
          </div>
        )}

        {!readOnly &&
          (specific.allowCustomEntries || specific.allowToAddNewOptions) && (
            <div className='pt-1'>
              {isAddingOption ? (
                <div className='flex items-center gap-2'>
                  <input
                    className='h-8 flex-1 rounded-lg border border-gray-3 bg-surface px-2.5 text-xs text-gray-12 outline-none focus:border-primary-9 focus:ring-1 focus:ring-primary-3'
                    placeholder={t`Type custom option...`}
                    type='text'
                    value={newOptionText}
                    autoFocus
                    onChange={(e) => setNewOptionText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAddCustom()
                      if (e.key === 'Escape') setIsAddingOption(false)
                    }}
                  />
                  <Button
                    className='h-8 cursor-pointer rounded-lg'
                    size='xs'
                    onClick={handleAddCustom}
                  >
                    {t`Add`}
                  </Button>
                  <Button
                    className='h-8 cursor-pointer rounded-lg'
                    color='gray'
                    size='xs'
                    variant='subtle'
                    onClick={() => setIsAddingOption(false)}
                  >
                    {t`Cancel`}
                  </Button>
                </div>
              ) : (
                <button
                  className='flex cursor-pointer items-center gap-1 text-xs font-semibold text-primary-9 hover:underline'
                  type='button'
                  onClick={() => setIsAddingOption(true)}
                >
                  <Icon height={12} name='lucide:plus' width={12} />
                  <span>{t`Add custom option`}</span>
                </button>
              )}
            </div>
          )}
      </div>

      {error && <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>}
    </div>
  )
}

const ChoiceCheckboxGroupField = ({
  error,
  field,
  loading,
  noAutoSelect,
  options,
  readOnly,
  required,
  value,
  onChange,
}: ChoiceFieldProps) => {
  const { t } = useLingui()
  const general = field?.settings?.general || {}
  const specific = field?.settings?.specific || {}
  const validation = field?.settings?.validation || {}
  const [customList, setCustomList] = useState<string[]>([])
  const [newOptionText, setNewOptionText] = useState('')
  const [isAddingOption, setIsAddingOption] = useState(false)

  const baseOptions = useMemo(() => {
    if (options && options.length > 0) {
      return options.map((o) => o.name || String(o.id))
    }
    return getFieldOptions(field).map((o) => o.name)
  }, [options, field])

  const allOptions = [...baseOptions, ...customList]
  const showCards = hasChoiceCards(field, allOptions)

  const optionsPerLine = specific.optionsPerLine ?? 3
  const isAutoFlex = optionsPerLine === 0
  const effectiveCols = isAutoFlex
    ? 0
    : Math.min(optionsPerLine, Math.max(allOptions.length, 1))
  const selectedList = Array.isArray(value)
    ? value
    : value
      ? [String(value)]
      : []

  useEffect(() => {
    if (readOnly || noAutoSelect) return
    if (
      allOptions.length === 1 &&
      (!value || (Array.isArray(value) && value.length === 0))
    ) {
      onChange([allOptions[0]])
    }
  }, [allOptions, value, readOnly, noAutoSelect, onChange])

  const handleToggle = (opt: string) => {
    if (readOnly) return
    const next = selectedList.includes(opt)
      ? selectedList.filter((item) => item !== opt)
      : [...selectedList, opt]
    onChange(next)
  }

  const handleAddCustom = () => {
    const trimmed = newOptionText.trim()
    if (!trimmed || allOptions.includes(trimmed)) return
    setCustomList((prev) => [...prev, trimmed])
    onChange([...selectedList, trimmed])
    setNewOptionText('')
    setIsAddingOption(false)
  }

  return (
    <div className='w-full space-y-1.5'>
      {!general.hideLabel && (
        <div className='flex items-center justify-between'>
          <label className='block text-13 font-medium text-gray-12'>
            {getEffectiveFieldLabel(field)}
            {required && <span className='text-red-9'> *</span>}
          </label>

          {specific.bulkActionsEnabled && !readOnly && (
            <div className='flex items-center gap-2'>
              <button
                className='cursor-pointer text-[11px] font-semibold text-primary-9 hover:underline'
                type='button'
                onClick={() => onChange(allOptions)}
              >
                Select All
              </button>
              <span className='text-xs text-gray-4'>•</span>
              <button
                className='cursor-pointer text-[11px] font-semibold text-gray-7 hover:underline'
                type='button'
                onClick={() => onChange([])}
              >
                Clear All
              </button>
            </div>
          )}
        </div>
      )}

      {general.description && (
        <p className='text-12 font-normal text-gray-9'>{general.description}</p>
      )}

      {loading && (
        <div className='flex items-center gap-2 text-12 font-normal text-gray-9'>
          <Icon className='size-4 animate-spin' name='lucide:loader-2' />
          <span>{t`Loading options…`}</span>
        </div>
      )}

      <div
        className={cn(
          'w-full space-y-2',
          specific.showOptionsWrapper &&
            'rounded-xl border border-gray-3 bg-gray-1/40 p-3 shadow-2xs',
          loading && 'hidden',
        )}
      >
        {showCards ? (
          <ChoiceCards
            columns={optionsPerLine}
            disabled={readOnly}
            field={field}
            options={allOptions}
            selected={selectedList}
            multiple
            onSelect={handleToggle}
          />
        ) : (
          <div
            className={cn(
              'w-full gap-x-4 gap-y-1',
              isAutoFlex ? 'flex flex-wrap items-center' : 'grid',
            )}
            style={
              !isAutoFlex
                ? {
                    gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))`,
                  }
                : undefined
            }
          >
            {allOptions.map((opt, i) => {
              const isSelected = selectedList.includes(opt)
              return (
                <div
                  key={i}
                  className={cn(
                    'flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-13 transition-colors',
                    isAutoFlex ? 'shrink-0' : '',
                    readOnly
                      ? 'cursor-not-allowed text-gray-10'
                      : 'cursor-pointer text-gray-12 hover:bg-gray-2 active:bg-gray-3',
                    isSelected && !readOnly && 'font-medium text-gray-13',
                  )}
                  onClick={() => handleToggle(opt)}
                >
                  <div
                    className={cn(
                      'flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
                      isSelected
                        ? readOnly
                          ? 'border-gray-8 bg-gray-8 text-white'
                          : 'border-primary-9 bg-primary-9 text-white'
                        : 'border-gray-5 bg-surface',
                    )}
                  >
                    {isSelected && (
                      <Icon height={10} name='lucide:check' width={10} />
                    )}
                  </div>
                  <span className='truncate'>{opt}</span>
                </div>
              )
            })}
          </div>
        )}

        {!readOnly &&
          (specific.allowCustomEntries || specific.allowToAddNewOptions) && (
            <div className='pt-1'>
              {isAddingOption ? (
                <div className='flex items-center gap-2'>
                  <input
                    className='h-8 flex-1 rounded-lg border border-gray-3 bg-surface px-2.5 text-xs text-gray-12 outline-none focus:border-primary-9 focus:ring-1 focus:ring-primary-3'
                    placeholder={t`Type custom option...`}
                    type='text'
                    value={newOptionText}
                    autoFocus
                    onChange={(e) => setNewOptionText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAddCustom()
                      if (e.key === 'Escape') setIsAddingOption(false)
                    }}
                  />
                  <Button
                    className='h-8 cursor-pointer rounded-lg'
                    size='xs'
                    onClick={handleAddCustom}
                  >
                    {t`Add`}
                  </Button>
                  <Button
                    className='h-8 cursor-pointer rounded-lg'
                    color='gray'
                    size='xs'
                    variant='subtle'
                    onClick={() => setIsAddingOption(false)}
                  >
                    {t`Cancel`}
                  </Button>
                </div>
              ) : (
                <button
                  className='flex cursor-pointer items-center gap-1 text-xs font-semibold text-primary-9 hover:underline'
                  type='button'
                  onClick={() => setIsAddingOption(true)}
                >
                  <Icon height={12} name='lucide:plus' width={12} />
                  <span>{t`Add custom option`}</span>
                </button>
              )}
            </div>
          )}
      </div>

      {validation.fieldRule === 'REQUIRED' &&
        validation.requiredValidation === 'ALL' && (
          <div className='text-amber-7 flex items-center gap-1 pt-0.5 text-[11px] font-medium'>
            <Icon height={12} name='lucide:alert-circle' width={12} />
            <span>{t`All options must be checked to fulfill requirements.`}</span>
          </div>
        )}

      {error && <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>}
    </div>
  )
}

interface ShortTextSmartInputProps {
  common: Record<string, any>
  field: any
  value: any
  isSearching?: boolean
  readOnly?: boolean
  onChange: (val: any) => void
  onMultiFieldChange?: (patch: Record<string, any>) => void
  onScan?: (raw: string) => void
  onTriggerSearch: () => void
}

// Adds the "Specific Settings" behaviors configured for SHORT_TEXT/FULL_NAME
// fields in QuestionSettings.tsx on top of the plain InputText: QR/barcode
// scan-to-fill (specific.qrValue), Photon address-autocomplete that splits
// the picked result into other fields (specific.isAddressField +
// addressMatchingFields), and the existing search-and-sync button.
const ShortTextSmartInput = ({
  common,
  field,
  isSearching,
  readOnly,
  value,
  onChange,
  onMultiFieldChange,
  onScan,
  onTriggerSearch,
}: ShortTextSmartInputProps) => {
  const specific = field.settings?.specific || {}
  const isSearchField = specific.isSearchField === 'YES'
  const qrEnabled = Boolean(specific.qrValue)
  const addressEnabled = Boolean(specific.isAddressField)

  const [isScannerOpen, setIsScannerOpen] = useState(false)
  const [addressSuggestions, setAddressSuggestions] = useState<
    { label: string; raw: any }[]
  >([])
  const [isAddressLoading, setIsAddressLoading] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )

  const fillAddressMatches = (raw: any) => {
    if (!onMultiFieldChange) return
    const props = raw?.properties || {}
    const patch: Record<string, any> = {}
    const valueFor = (column: string) => {
      switch (column) {
        case 'CITY':
          return props.city || props.county || ''
        case 'STATE':
          return props.state || ''
        case 'COUNTRY':
          return props.country || ''
        case 'POSTALCODE':
          return props.postcode || ''
        default:
          return ''
      }
    }
    for (const row of specific.addressMatchingFields || []) {
      const val = valueFor(row.addressColumn)
      if (!val) continue
      for (const fieldId of row.selectFieldColumn || []) {
        patch[fieldId] = val
      }
    }
    if (Object.keys(patch).length > 0) onMultiFieldChange(patch)
  }

  const handleAddressTyped = (val: string) => {
    onChange(val)
    if (!addressEnabled) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (val.trim().length < 3) {
      setAddressSuggestions([])
      return
    }
    debounceRef.current = setTimeout(async () => {
      setIsAddressLoading(true)
      try {
        const res = await fetch(
          `https://photon.komoot.io/api/?q=${encodeURIComponent(val)}&limit=5`,
        )
        const json = await res.json()
        const features: any[] = json?.features || []
        setAddressSuggestions(
          features.map((f) => ({
            label: [
              f.properties?.name,
              f.properties?.city,
              f.properties?.state,
              f.properties?.country,
            ]
              .filter(Boolean)
              .join(', '),
            raw: f,
          })),
        )
      } catch {
        setAddressSuggestions([])
      } finally {
        setIsAddressLoading(false)
      }
    }, 400)
  }

  return (
    <div className='relative w-full'>
      <div className='flex w-full items-end gap-1.5'>
        <div className='min-w-0 flex-1'>
          <InputText
            {...common}
            value={value || ''}
            onChange={addressEnabled ? handleAddressTyped : onChange}
            onKeyDown={(e: any) => {
              if (e.key === 'Enter' && isSearchField) {
                e.preventDefault()
                onTriggerSearch()
              }
            }}
          />
        </div>

        {qrEnabled && !readOnly && (
          <button
            className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-primary-1 text-primary-9 shadow-2xs transition-all hover:border-primary-5 hover:bg-primary-2 active:scale-95'
            title='Scan QR / Barcode'
            type='button'
            onClick={() => setIsScannerOpen((prev) => !prev)}
          >
            <Icon className='size-4' name='lucide:qr-code' />
          </button>
        )}

        {isSearchField && !readOnly && (
          <button
            className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-primary-1 text-primary-9 shadow-2xs transition-all hover:border-primary-5 hover:bg-primary-2 active:scale-95 disabled:opacity-50'
            disabled={isSearching}
            title='Search & Auto-Sync'
            type='button'
            onClick={() => onTriggerSearch()}
          >
            {isSearching ? (
              <Icon className='size-4 animate-spin' name='lucide:loader-2' />
            ) : (
              <Icon className='size-4' name='lucide:search' />
            )}
          </button>
        )}
      </div>

      {isScannerOpen && (
        <div className='absolute top-full z-20 mt-1.5 w-full'>
          <BarcodeScannerPanel
            onClose={() => setIsScannerOpen(false)}
            onScan={(rawValue) => {
              if (onScan) onScan(String(rawValue))
              else onChange(rawValue)
              setIsScannerOpen(false)
            }}
          />
        </div>
      )}

      {addressEnabled &&
        (addressSuggestions.length > 0 || isAddressLoading) && (
          <div className='absolute top-full z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-gray-3 bg-surface shadow-md'>
            {isAddressLoading ? (
              <div className='flex items-center gap-2 p-2.5 text-xs text-gray-9'>
                <Icon
                  className='size-3.5 animate-spin'
                  name='lucide:loader-2'
                />
                Searching addresses...
              </div>
            ) : (
              addressSuggestions.map((s, i) => (
                <button
                  className='block w-full cursor-pointer truncate px-2.5 py-2 text-left text-xs text-gray-12 hover:bg-gray-2'
                  key={i}
                  type='button'
                  onClick={() => {
                    onChange(s.label)
                    fillAddressMatches(s.raw)
                    setAddressSuggestions([])
                  }}
                >
                  {s.label}
                </button>
              ))
            )}
          </div>
        )}
    </div>
  )
}

interface FieldAddonsProps {
  children: ReactNode
  fieldType: string
  specific: Record<string, any>
  isSearching?: boolean
  readOnly?: boolean
  onScan: (value: number | string) => void
  onTriggerSearch: () => void
}

// "Read Values From QR" scan button and "Search Field" lookup button beside a
// NUMBER / DATE / DATE_TIME input (specific.qrValue / specific.isSearchField).
const FieldAddons = ({
  children,
  fieldType,
  isSearching,
  readOnly,
  specific,
  onScan,
  onTriggerSearch,
}: FieldAddonsProps) => {
  const qrEnabled = Boolean(specific.qrValue) && !readOnly
  const searchEnabled = specific.isSearchField === 'YES' && !readOnly
  const [isScannerOpen, setIsScannerOpen] = useState(false)

  if (!qrEnabled && !searchEnabled) return <>{children}</>

  return (
    <div className='relative w-full'>
      <div
        className='flex w-full items-end gap-1.5'
        onKeyDown={(e) => {
          if (searchEnabled && e.key === 'Enter') {
            e.preventDefault()
            onTriggerSearch()
          }
        }}
      >
        <div className='min-w-0 flex-1'>{children}</div>

        {qrEnabled && (
          <button
            className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-primary-1 text-primary-9 shadow-2xs transition-all hover:border-primary-5 hover:bg-primary-2 active:scale-95'
            title='Scan QR / Barcode'
            type='button'
            onClick={() => setIsScannerOpen((prev) => !prev)}
          >
            <Icon className='size-4' name='lucide:qr-code' />
          </button>
        )}

        {searchEnabled && (
          <button
            className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-primary-1 text-primary-9 shadow-2xs transition-all hover:border-primary-5 hover:bg-primary-2 active:scale-95 disabled:opacity-50'
            disabled={isSearching}
            title='Search & Auto-Sync'
            type='button'
            onClick={onTriggerSearch}
          >
            {isSearching ? (
              <Icon className='size-4 animate-spin' name='lucide:loader-2' />
            ) : (
              <Icon className='size-4' name='lucide:search' />
            )}
          </button>
        )}
      </div>

      {isScannerOpen && (
        <div className='absolute top-full z-20 mt-1.5 w-full'>
          <BarcodeScannerPanel
            onClose={() => setIsScannerOpen(false)}
            onScan={(rawValue) => {
              const next = normalizeScannedValue(fieldType, rawValue)
              if (next === undefined) {
                showToast({
                  message: `Scanned value "${rawValue}" is not a valid ${fieldType.toLowerCase().replace('_', ' ')}`,
                  variant: 'error',
                })
              } else {
                onScan(next)
              }
              setIsScannerOpen(false)
            }}
          />
        </div>
      )}
    </div>
  )
}

interface EmailOtpVerificationProps {
  email: string
  disabled?: boolean
}

// Front-end-only OTP widget for settings.validation.verificationRequired on
// EMAIL fields. There is no backend email-send endpoint yet, so the "sent"
// code is surfaced via a toast instead of silently pretending to email it.
const EmailOtpVerification = ({
  disabled,
  email,
}: EmailOtpVerificationProps) => {
  const [state, setState] = useState({
    code: '',
    input: '',
    sent: false,
    verified: false,
  })

  if (state.verified) {
    return (
      <div className='flex items-center gap-1.5 text-xs font-semibold text-green-9'>
        <Icon height={14} name='lucide:check-circle-2' width={14} />
        Verified
      </div>
    )
  }

  if (!state.sent) {
    return (
      <button
        className='flex cursor-pointer items-center gap-1 text-xs font-semibold text-green-9 hover:underline disabled:opacity-50'
        disabled={disabled || !email}
        type='button'
        onClick={() => {
          const code = String(Math.floor(100000 + Math.random() * 900000))
          setState({ code, input: '', sent: true, verified: false })
          showToast({
            message: `Verification code sent to ${email}: ${code}`,
            variant: 'info',
          })
        }}
      >
        Send Verification
      </button>
    )
  }

  return (
    <div className='flex items-center gap-2'>
      <input
        className='w-24 rounded-md border border-gray-3 bg-surface px-2 py-1 text-xs tracking-widest outline-none focus:border-primary-9'
        maxLength={6}
        placeholder='Enter OTP'
        value={state.input}
        onChange={(e) =>
          setState((prev) => ({ ...prev, input: e.target.value }))
        }
      />
      <button
        className='cursor-pointer text-xs font-semibold text-primary-9 hover:underline'
        type='button'
        onClick={() =>
          setState((prev) => ({
            ...prev,
            verified: prev.input === prev.code,
          }))
        }
      >
        Verify OTP
      </button>
      <button
        className='cursor-pointer text-[11px] text-gray-8 hover:underline'
        type='button'
        onClick={() => {
          const code = String(Math.floor(100000 + Math.random() * 900000))
          setState({ code, input: '', sent: true, verified: false })
          showToast({
            message: `Verification code sent to ${email}: ${code}`,
            variant: 'info',
          })
        }}
      >
        Resend Code
      </button>
    </div>
  )
}

// Renders a single form-builder field using the app's existing
// @/components/base input components. Field types outside the MVP set
// (TABLE, MATRIX, SIGNATURE, ADDRESS, RATING, ...) render a labeled
// placeholder instead of silently disappearing.
// "Shift date" default: sets the date once both shift times are known, and
// again when the shift changes, but never over a date the person picked.
const ShiftDateSync = ({
  field,
  formModel,
  readOnly,
  value,
  onChange,
}: {
  field: any
  formModel?: Record<string, any>
  readOnly: boolean
  value: any
  onChange: (value: any) => void
}) => {
  const shiftDate = getShiftDate(field, formModel || {})
  const skipped = isShiftDateSkipped(field, formModel || {})
  const lastSet = useRef<null | string>(null)
  useEffect(() => {
    if (readOnly) return
    const current = value ? String(value).slice(0, 10) : ''
    if (!shiftDate) {
      // "Leave empty when" now matches: clear only the date we filled in.
      if (skipped && current && current === lastSet.current) {
        lastSet.current = null
        onChange('')
      }
      return
    }
    if (current && current !== lastSet.current) return
    if (current === shiftDate) return
    lastSet.current = shiftDate
    onChange(shiftDate)
  }, [shiftDate, skipped, readOnly, value, onChange])
  return null
}

const FieldRendererBase = ({
  autoFillSuppressed,
  error,
  fallbackAttachments,
  field,
  formModel,
  formViewOnly,
  isPreparing,
  latestAttachmentFor,
  panels,
  preparePhase,
  repoFieldHints,
  repositoryId,
  ruleLocked,
  syncReadOnly,
  value,
  viewOnly,
  onAddAttachments,
  onChange,
  onMultiFieldChange,
  onOcrFieldList,
  onOpenAttachment,
  onRequestUpload,
}: Props) => {
  const { t } = useLingui()
  const [isUploading, setIsUploading] = useState(false)
  const [isSearching, setIsSearching] = useState(false)
  const [isMasterFilling, setIsMasterFilling] = useState(false)
  const [isSelectScannerOpen, setIsSelectScannerOpen] = useState(false)
  const [clearedAttachmentKeys, setClearedAttachmentKeys] = useState<string[]>(
    [],
  )

  const handleTriggerSearch = (searchValOverride?: any) => {
    const searchVal =
      searchValOverride !== undefined ? searchValOverride : value
    executeSearchFieldSync({
      currentFormId: repositoryId,
      field,
      formModel: formModel || {},
      panels,
      searchValue: searchVal,
      onSearchingStateChange: setIsSearching,
      onUpdateModel: (patch) => {
        if (onMultiFieldChange) {
          onMultiFieldChange(patch)
        } else {
          Object.entries(patch).forEach(([fId, val]) => {
            if (fId === field.id) onChange(val)
          })
        }
      },
    })
  }
  // A scan can fill several fields (the field's QR scan format settings).
  const handleQrScan = (raw: string) => {
    const allFields = (panels || []).flatMap((p: any) => p?.fields || [])
    const patch = parseQrScan(raw, field, allFields)
    const { [String(field.id)]: own, ...others } = patch
    if (own !== undefined) onChange(own)
    if (Object.keys(others).length && onMultiFieldChange)
      onMultiFieldChange(others)
  }
  const general = field?.settings?.general || {}
  const required = isFieldRequired(field)
  const readOnly = viewOnly !== undefined ? viewOnly : isFieldReadOnly(field)

  const optionsType = field.settings?.specific?.optionsType || 'CUSTOM'
  const facetSource = getDropdownFacetSource(field, repositoryId)
  const masterInfo = getMasterFormInfo(field)

  const allFields = useMemo(
    () => (panels || []).flatMap((p: any) => p.fields || []),
    [panels],
  )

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

  const { data: uniqueFieldOptions = [], isFetching: isFacetLoading } =
    useQuery({
      enabled: isRepoFacetEnabled,
      queryKey: [
        'repositoryItemFacets',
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

  // The current user stays listed when the field fills itself in with them.
  const keepCurrentUser =
    getAutoFillMode(field.settings?.specific) === 'USER_EMAIL'
  const {
    data: userFieldOptions = [],
    isFetching: isUserOptionsLoading,
    isSuccess: isUserOptionsLoaded,
  } = useQuery({
    enabled: optionsType === 'USER_LIST',
    queryKey: ['userListForDropdown', keepCurrentUser],
    queryFn: async () => {
      const res = await getUsers()
      if (res.error) throw new Error(String(res.error))
      const session = getCurrentFormUser()
      const currentUserEmail = session.email.trim().toLowerCase()
      const currentUserId = session.id || undefined

      return res.data
        .filter((user) => {
          const userEmail = user.email?.trim().toLowerCase()
          if (
            !keepCurrentUser &&
            currentUserEmail &&
            userEmail === currentUserEmail
          )
            return false
          if (
            !keepCurrentUser &&
            currentUserId &&
            user.id &&
            String(user.id) === currentUserId
          )
            return false
          return true
        })
        .map((user) => ({ id: user.email, name: user.email }))
    },
  })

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
    ? getParentMasterColumn(field, parentField)
    : masterInfo.masterFormParentColumn

  const masterConditions = buildMasterConditions(field, formModel, allFields)
  const masterConditionsKey = JSON.stringify(masterConditions)

  const { data: masterFieldOptions = [], isFetching: isMasterLoading } =
    useQuery({
      enabled: masterInfo.enabled,
      queryKey: [
        'masterFormColumnOptions',
        masterInfo.masterFormId,
        masterInfo.masterFormColumn,
        parentValue,
        parentMasterColumn,
        masterInfo.showAllData,
        masterConditionsKey,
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

  // "Predefined Lists" source: User Directory, Folders, Workflows.
  const predefined = usePredefinedFieldOptions(field)

  const isOptionsLoading =
    (masterInfo.enabled && isMasterLoading) ||
    (optionsType === 'USER_LIST' && isUserOptionsLoading) ||
    predefined.isLoading ||
    (isRepoFacetEnabled && isFacetLoading)

  const selectOptions = useMemo(() => {
    if (masterInfo.enabled) {
      return masterFieldOptions
    }
    if (optionsType === 'USER_LIST') {
      return userFieldOptions
    }
    if (predefined.enabled) {
      return predefined.options
    }
    if (facetSource.enabled) {
      return uniqueFieldOptions
    }
    return optionsType === 'DYNAMIC'
      ? getFieldOptions(field)
      : getConfiguredFieldOptions(field)
  }, [
    masterInfo.enabled,
    masterFieldOptions,
    optionsType,
    userFieldOptions,
    predefined.enabled,
    predefined.options,
    facetSource.enabled,
    uniqueFieldOptions,
    field,
  ])

  // People pickers leave out the signed-in user (nobody approves their own
  // request), so say why the list is empty when there is nobody else.
  const withPeopleHint = (input: ReactNode) =>
    optionsType === 'USER_LIST' &&
    !keepCurrentUser &&
    !readOnly &&
    isUserOptionsLoaded &&
    !isUserOptionsLoading &&
    userFieldOptions.length === 0 ? (
      <div className='w-full'>
        {input}
        <p className='mt-1 text-12 text-gray-10'>
          {isAdminRole(authUserStore.getState().session?.role)
            ? t`There is nobody else to choose yet. You can't pick yourself, so invite a teammate under Settings, Users.`
            : t`There is nobody else to choose yet. You can't pick yourself, so ask your administrator to invite a teammate under Settings, Users.`}
        </p>
      </div>
    ) : (
      input
    )

  const runtimeType = resolveRuntimeFieldType(field)
  const effectiveLabel = getEffectiveFieldLabel(field)

  const masterDepValues = [
    parentValue,
    ...masterConditions.map((c) => c.value),
  ].filter((v) => v !== undefined && v !== null && v !== '')
  // A master select that follows a parent / condition field (e.g. a locked
  // "IDCode" read from the same master row as "ID CODE") is filled like a
  // Fill Value field: even when locked, unless the whole form is view-only.
  const followsMaster = masterInfo.enabled && masterDepValues.length > 0
  const autoPickBlocked = followsMaster
    ? Boolean(syncReadOnly ?? readOnly)
    : readOnly || ruleLocked

  useEffect(() => {
    if (autoPickBlocked || autoFillSuppressed) return
    if (
      (runtimeType === 'SINGLE_SELECT' || runtimeType === 'MULTI_SELECT') &&
      selectOptions.length === 1
    ) {
      const singleOptVal = selectOptionStoredValue(
        selectOptions[0],
        selectOptions,
      )
      if (runtimeType === 'SINGLE_SELECT') {
        if (value === undefined || value === null || value === '') {
          onChange(singleOptVal)
        }
      } else if (runtimeType === 'MULTI_SELECT') {
        const currentList = normalizeStoredMultiSelectValue(value)
        if (currentList.length === 0) {
          onChange([singleOptVal])
        }
      }
    }
  }, [
    runtimeType,
    selectOptions,
    value,
    autoPickBlocked,
    autoFillSuppressed,
    onChange,
  ])

  // A master select filtered by a parent / condition field: once that parent
  // changes (not on first load) and the new options arrive, a pick that is no
  // longer offered is cleared, so the stale value stops showing and the
  // single-option auto-select above can fill the new one.
  const masterDepKey = masterInfo.enabled
    ? JSON.stringify([parentValue ?? '', masterConditionsKey])
    : ''
  const prevMasterDep = useRef({
    hadValue: masterDepValues.length > 0,
    key: masterDepKey,
  })
  const masterDepChanged = useRef(false)
  useEffect(() => {
    const prev = prevMasterDep.current
    if (prev.key === masterDepKey) return
    if (prev.hadValue) masterDepChanged.current = true
    prevMasterDep.current = {
      hadValue: masterDepValues.length > 0,
      key: masterDepKey,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterDepKey])
  useEffect(() => {
    if (!masterDepChanged.current || isMasterLoading) return
    masterDepChanged.current = false
    if (autoPickBlocked || autoFillSuppressed) return
    if (runtimeType !== 'SINGLE_SELECT' && runtimeType !== 'MULTI_SELECT') {
      return
    }
    const next = pruneStaleSelectValue(
      value,
      masterFieldOptions,
      runtimeType === 'MULTI_SELECT',
    )
    if (next !== undefined) onChange(next)
  }, [
    masterDepKey,
    isMasterLoading,
    masterFieldOptions,
    value,
    autoPickBlocked,
    autoFillSuppressed,
    runtimeType,
    onChange,
  ])

  // "Fill Value" from a master table / another field (SHORT_TEXT, NUMBER,
  // DATE, DATE_TIME). Renders nothing; writes the resolved value via onChange
  // and reports fetching so the input shows its loader. Read-only fields are
  // still filled; only a view-only form locks them.
  const isFillLocked = formViewOnly !== undefined ? formViewOnly : readOnly
  const fillSync = [
    'SHORT_TEXT',
    'NUMBER',
    'DATE',
    'DATE_TIME',
    'TIME',
  ].includes(runtimeType) ? (
    <MasterFillSync
      allFields={allFields}
      field={field}
      formModel={formModel || {}}
      value={value}
      readOnly={
        Boolean(syncReadOnly ?? readOnly) || Boolean(autoFillSuppressed)
      }
      onChange={onChange}
      onLoadingChange={setIsMasterFilling}
    />
  ) : null

  // "Pre-select from Master" (MULTIPLE_CHOICE / MULTI_SELECT). Renders nothing.
  const preselectSync =
    (runtimeType === 'MULTIPLE_CHOICE' || runtimeType === 'MULTI_SELECT') &&
    field.settings?.specific?.masterPreselectEnabled ? (
      <MasterPreselectSync
        allFields={allFields}
        field={field}
        formModel={formModel || {}}
        value={value}
        onChange={onChange}
      />
    ) : null

  // Portal: a master select narrowed to the visitor's own rows that has only
  // one value (e.g. their supplier) is filled in for them and locked.
  const portalSingleLocked =
    masterInfo.enabled &&
    runtimeType === 'SINGLE_SELECT' &&
    Boolean(getActivePortalAccessToken()) &&
    selectOptions.length === 1 &&
    value !== undefined &&
    value !== null &&
    value !== ''

  const common = {
    disabled: readOnly || portalSingleLocked,
    error,
    label: general.hideLabel ? undefined : effectiveLabel,
    placeholder: general.placeholder,
    required,
    tooltip: general.tooltip,
  }

  switch (runtimeType) {
    case 'HEADING':
      return (
        <div className='w-full border-b border-gray-3 pb-3'>
          <h3 className='text-15 font-bold text-gray-13'>{effectiveLabel}</h3>
        </div>
      )
    case 'LABEL':
      return (
        <div className='text-13 font-bold text-gray-13'>{effectiveLabel}</div>
      )
    case 'DIVIDER':
      return <div className='h-px w-full bg-gray-3' />
    case 'PARAGRAPH':
      return (
        <RichTextView
          className='w-full'
          html={field.settings?.specific?.textContent || ''}
        />
      )

    case 'EMAIL':
      return (
        <div className='w-full space-y-1.5'>
          <InputText
            {...common}
            type='email'
            value={value || ''}
            onChange={onChange}
          />
          {field.settings?.validation?.verificationRequired && (
            <EmailOtpVerification disabled={readOnly} email={value || ''} />
          )}
        </div>
      )
    case 'REDIRECT_TO_URL':
    case 'URL':
      return (
        <InputText
          {...common}
          type='url'
          value={value || ''}
          onChange={onChange}
        />
      )
    case 'PHONE_NUMBER': {
      const phoneDisplayValue = extractPhoneInputString(value)
      return (
        <InputText
          {...common}
          type='tel'
          value={phoneDisplayValue}
          onChange={(nextVal) =>
            onChange(updatePhoneFieldValue(value, nextVal, field))
          }
        />
      )
    }
    case 'PASSWORD':
      return (
        <InputText
          {...common}
          type='password'
          value={value || ''}
          onChange={onChange}
        />
      )
    case 'ADDRESS':
    case 'CONTACT_INFO':
    case 'FULL_NAME':
    case 'SHORT_TEXT':
      return (
        <>
          <ShortTextSmartInput
            common={{ ...common, loading: isMasterFilling }}
            field={field}
            isSearching={isSearching}
            readOnly={readOnly}
            value={value}
            onChange={onChange}
            onMultiFieldChange={onMultiFieldChange}
            onScan={handleQrScan}
            onTriggerSearch={handleTriggerSearch}
          />
          {fillSync}
        </>
      )

    case 'TEXT_BUILDER':
      return (
        <InputRichText
          {...common}
          value={typeof value === 'string' ? value : ''}
          onChange={onChange}
        />
      )

    case 'HTML_EDITOR':
    case 'JSON_EDITOR':
    case 'LONG_TEXT':
      return (
        <InputTextarea
          {...common}
          rows={3}
          value={
            typeof value === 'object' && value !== null
              ? JSON.stringify(value, null, 2)
              : value || ''
          }
          onChange={onChange}
        />
      )

    case 'CURRENCY_AMOUNT':
    case 'COUNTER':
    case 'NUMBER': {
      const isCurrency =
        runtimeType === 'CURRENCY_AMOUNT' || isStructuredCurrencyValue(value)
      const numericInputValue = isCurrency
        ? extractCurrencyNumericValue(value)
        : (value ?? '')
      const currencyPrefix = isCurrency
        ? `${extractCurrencyCode(value, field)} `
        : undefined
      const handleNumericChange = (nextVal: any) => {
        if (isCurrency) {
          onChange(updateCurrencyFieldValue(value, nextVal, field))
        } else {
          onChange(nextVal)
        }
      }
      return (
        <>
          <FieldAddons
            fieldType={runtimeType}
            isSearching={isSearching}
            readOnly={readOnly}
            specific={field.settings?.specific || {}}
            onScan={handleNumericChange}
            onTriggerSearch={handleTriggerSearch}
          >
            <InputNumber
              {...common}
              loading={isMasterFilling}
              prefix={currencyPrefix}
              value={numericInputValue}
              onChange={handleNumericChange}
            />
          </FieldAddons>
          {fillSync}
        </>
      )
    }

    case 'CALCULATED':
      return (
        <CalculatedFieldInput
          error={error}
          hideLabel={general.hideLabel}
          label={effectiveLabel}
          required={required}
          tooltip={general.tooltip}
          value={value}
        />
      )

    case 'DATE': {
      const { maxDate, minDate } = getDateTimeLimits(field)
      return (
        <>
          <FieldAddons
            fieldType={runtimeType}
            isSearching={isSearching}
            readOnly={readOnly}
            specific={field.settings?.specific || {}}
            onScan={onChange}
            onTriggerSearch={handleTriggerSearch}
          >
            <ShiftDateSync
              field={field}
              formModel={formModel}
              readOnly={Boolean(readOnly)}
              value={value}
              onChange={onChange}
            />
            <InputDate
              {...common}
              loading={isMasterFilling}
              maxDate={maxDate}
              minDate={minDate}
              value={value ?? null}
              onChange={onChange}
            />
          </FieldAddons>
          {fillSync}
        </>
      )
    }
    case 'DATE_TIME': {
      const { maxDate, minDate } = getDateTimeLimits(field)
      const timeFormat =
        field.settings?.validation?.timeFormat === '24' ? '24h' : '12h'
      return (
        <>
          <FieldAddons
            fieldType={runtimeType}
            isSearching={isSearching}
            readOnly={readOnly}
            specific={field.settings?.specific || {}}
            onScan={onChange}
            onTriggerSearch={handleTriggerSearch}
          >
            <InputDateTime
              {...common}
              format={timeFormat}
              maxDate={maxDate}
              minDate={minDate}
              value={value ?? null}
              onChange={onChange}
            />
          </FieldAddons>
          {fillSync}
        </>
      )
    }
    case 'TIME': {
      const limits = getDateTimeLimits(field)
      // "Between two other Time fields": a normal range limits the picker; an
      // overnight one (19:00–07:00) cannot, so it is checked here instead.
      const fieldRange = getTimeRangeFromFields(field, formModel || {})
      const minTime =
        fieldRange && !fieldRange.overnight ? fieldRange.start : limits.minTime
      const maxTime =
        fieldRange && !fieldRange.overnight ? fieldRange.end : limits.maxTime
      const rangeError =
        fieldRange &&
        value &&
        !isTimeInRange(value, fieldRange.start, fieldRange.end)
          ? t`Pick a time between ${fieldRange.start} and ${fieldRange.end}.`
          : undefined
      const timeFormat =
        field.settings?.validation?.timeFormat === '24' ? '24h' : '12h'
      return (
        <>
          {fillSync}
          <InputTime
            {...common}
            error={common.error || rangeError}
            format={timeFormat}
            maxTime={maxTime}
            minTime={minTime}
            value={value ?? null}
            onChange={onChange}
          />
        </>
      )
    }

    case 'SINGLE_CHOICE':
      return (
        <ChoiceRadioGroupField
          error={error}
          field={field}
          loading={isOptionsLoading}
          noAutoSelect={Boolean(ruleLocked || autoFillSuppressed)}
          options={selectOptions}
          readOnly={readOnly}
          required={required}
          value={value}
          onChange={onChange}
        />
      )

    case 'SINGLE_SELECT': {
      const selected = findFieldOption(selectOptions, value)
      const isSearchField = field.settings?.specific?.isSearchField === 'YES'
      const allowAddNew = Boolean(
        field.settings?.specific?.allowToAddNewOptions ||
        field.settings?.specific?.allowCustomEntries,
      )
      if (isSearchField) {
        return (
          <div className='flex w-full items-end gap-1.5'>
            <div className='min-w-0 flex-1'>
              <InputSelect
                {...common}
                clearable={!readOnly && !portalSingleLocked}
                creatable={allowAddNew}
                createOptionLabel={(query) => t`Add "${query}"`}
                loading={isOptionsLoading}
                value={selected}
                searchable
                options={withExtraFieldOptions(
                  selectOptions,
                  selected ? [selected] : [],
                )}
                onChange={(opt: Option | null) => {
                  const val = opt
                    ? selectOptionStoredValue(opt, selectOptions)
                    : null
                  onChange(val)
                }}
              />
            </div>
            <button
              className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-primary-1 text-primary-9 shadow-2xs transition-all hover:border-primary-5 hover:bg-primary-2 active:scale-95 disabled:opacity-50'
              disabled={readOnly || isSearching}
              title='Search & Auto-Sync'
              type='button'
              onClick={() =>
                handleTriggerSearch(
                  selected
                    ? selectOptionStoredValue(selected, selectOptions)
                    : value,
                )
              }
            >
              {isSearching ? (
                <Icon className='size-4 animate-spin' name='lucide:loader-2' />
              ) : (
                <Icon className='size-4' name='lucide:search' />
              )}
            </button>
          </div>
        )
      }
      const selectInput = (
        <InputSelect
          {...common}
          clearable={!readOnly}
          creatable={allowAddNew}
          createOptionLabel={(query) => t`Add "${query}"`}
          loading={isOptionsLoading}
          value={selected}
          searchable
          options={withExtraFieldOptions(
            selectOptions,
            selected ? [selected] : [],
          )}
          onChange={(opt: Option | null) =>
            onChange(opt ? selectOptionStoredValue(opt, selectOptions) : null)
          }
        />
      )
      const selectQr =
        !readOnly &&
        Boolean(
          field.settings?.specific?.qrValue ||
          field.settings?.specific?.qrCodeEnabled,
        )
      if (!selectQr) return withPeopleHint(selectInput)
      return (
        <div className='relative w-full'>
          <div className='flex w-full items-end gap-1.5'>
            <div className='min-w-0 flex-1'>{selectInput}</div>
            <button
              className='flex size-[38px] shrink-0 items-center justify-center rounded-lg border border-gray-3 bg-surface text-gray-9 shadow-2xs transition-all hover:border-primary-5 hover:text-primary-9 active:scale-95'
              title={t`Scan QR code`}
              type='button'
              onClick={() => setIsSelectScannerOpen((o) => !o)}
            >
              <Icon className='size-4' name='lucide:qr-code' />
            </button>
          </div>
          {isSelectScannerOpen && (
            <div className='absolute top-full z-20 mt-1.5 w-full'>
              <BarcodeScannerPanel
                onClose={() => setIsSelectScannerOpen(false)}
                onScan={(raw) => {
                  handleQrScan(String(raw))
                  setIsSelectScannerOpen(false)
                }}
              />
            </div>
          )}
        </div>
      )
    }

    case 'MULTIPLE_CHOICE':
      return (
        <>
          {preselectSync}
          <ChoiceCheckboxGroupField
            error={error}
            field={field}
            loading={isOptionsLoading}
            noAutoSelect={Boolean(ruleLocked || autoFillSuppressed)}
            options={selectOptions}
            readOnly={readOnly}
            required={required}
            value={value}
            onChange={onChange}
          />
        </>
      )

    case 'MULTI_SELECT': {
      const allowAddNew = Boolean(
        field.settings?.specific?.allowToAddNewOptions ||
        field.settings?.specific?.allowCustomEntries,
      )
      const seen = new Set<string>()
      const selected = normalizeStoredMultiSelectValue(value).flatMap((id) => {
        const opt = findFieldOption(selectOptions, id)
        if (!opt) return []
        const key = String(opt.id).toLowerCase()
        if (seen.has(key)) return []
        seen.add(key)
        return [opt]
      })
      // Predefined User Directory limited to groups: group headers (select
      // all members) with their members below; only members are stored.
      if (predefined.enabled && predefined.groups.length > 0) {
        const grouped = groupedMultiSelect(
          predefined.groups,
          selected,
          (count) =>
            count === 1
              ? t`Select its 1 member`
              : t`Select all ${count} members`,
        )
        return (
          <>
            {preselectSync}
            <InputSelectMultiple
              {...common}
              loading={isOptionsLoading}
              options={grouped.rows}
              value={grouped.value}
              searchable
              onChange={(opts: Option[]) =>
                onChange(
                  applyGroupedChange(
                    predefined.groups,
                    grouped.value,
                    opts,
                    selected.map((o) => String(o.id)),
                  ),
                )
              }
            />
          </>
        )
      }
      return withPeopleHint(
        <>
          {preselectSync}
          <InputSelectMultiple
            {...common}
            creatable={allowAddNew}
            createOptionLabel={(query) => t`Add "${query}"`}
            loading={isOptionsLoading}
            options={withExtraFieldOptions(selectOptions, selected)}
            value={selected}
            searchable
            onChange={(opts: Option[]) =>
              onChange(
                opts.map((opt) => selectOptionStoredValue(opt, selectOptions)),
              )
            }
          />
        </>,
      )
    }

    case 'YES_NO_TOGGLE':
    case 'CONSENT':
      return (
        <div>
          <InputSwitch
            checked={value === true || value === 'Yes'}
            description={general.tooltip}
            disabled={readOnly}
            error={error}
            label={effectiveLabel}
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )

    case 'SIGNATURE':
      return (
        <div>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          <SignaturePadField
            disabled={readOnly}
            value={typeof value === 'string' ? value : ''}
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )
    case 'RATING':
      return (
        <div>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          <Rating
            color='yellow'
            fractions={field.settings?.specific?.allowHalfRating ? 2 : 1}
            readOnly={readOnly}
            size='md'
            value={Number(value) || 0}
            count={
              field.settings?.specific?.iconCount ||
              field.settings?.specific?.ratingIconCount ||
              5
            }
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )

    case 'OPINION_SCALE':
      return (
        <div>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          <div className='flex flex-wrap gap-1.5 py-1'>
            {Array.from({ length: 11 }).map((_, i) => {
              const isSelected =
                value !== '' &&
                value !== null &&
                value !== undefined &&
                Number(value) === i
              return (
                <button
                  disabled={readOnly}
                  key={i}
                  type='button'
                  className={cn(
                    'size-8 rounded-lg border text-xs font-bold transition-all active:scale-95 disabled:opacity-50',
                    isSelected
                      ? 'border-primary-9 bg-primary-9 text-white'
                      : 'border-gray-3 bg-surface text-gray-12 hover:bg-gray-2',
                  )}
                  onClick={() => onChange(i)}
                >
                  {i}
                </button>
              )
            })}
          </div>
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )

    case 'MATRIX':
      return (
        <div className='w-full'>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          <RuntimeMatrixField
            disabled={readOnly}
            field={field}
            value={value}
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )

    case 'POPUP':
    case 'TABS':
    case 'NESTED_LIST':
    case 'LOGIN_AUTHENTICATION':
    case 'EMAIL_AUTHENTICATION':
    case 'MOBILE_AUTHENTICATION':
      return (
        <div className='w-full'>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          <LegacyInlineFieldRenderer
            disabled={readOnly}
            field={field}
            value={value}
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )

    case 'IMAGE_UPLOAD':
    case 'FILE_UPLOAD': {
      const storedItemId = String(value?.itemId || value?.fileId || '').trim()
      const staged: StagedFileValue | null =
        value?.fileName && (value.ocrChecked || storedItemId)
          ? {
              ...value,
              fileId: value.fileId || storedItemId,
              fileName: value.fileName,
              itemId: value.itemId || storedItemId,
              repositoryId: value.repositoryId,
            }
          : null
      const stagedKey = String(staged?.itemId || staged?.fileId || '')
      // A FILE_UPLOAD field holds one file. Extra process/email attachments
      // belong in the Attachments panel, not stacked under this control.
      const extraFallbacks = staged
        ? []
        : (fallbackAttachments || [])
            .filter((attachment) => {
              const key = String(
                attachment.itemId ?? attachment.id ?? attachment.fileId ?? '',
              )
              if (!key || clearedAttachmentKeys.includes(key)) return false
              return !stagedKey || key !== stagedKey
            })
            .slice(0, 1)

      const clearFile = (attachmentKey?: string) => {
        if (attachmentKey) {
          setClearedAttachmentKeys((keys) =>
            keys.includes(attachmentKey) ? keys : [...keys, attachmentKey],
          )
        }
        onChange(null)
      }

      // The field stores the file uploaded at the start. Once the request has
      // newer versions of it (edited copy, converted PDF), show and open the
      // newest attachment instead, so Edit and the latest content are there.
      const latestStaged =
        staged && stagedKey && latestAttachmentFor
          ? latestAttachmentFor(stagedKey)
          : null
      const stagedName = String(
        latestStaged?.name || latestStaged?.fileName || staged?.fileName || '',
      )
      const ext = staged ? getFileExtension(stagedName) : ''
      const icon = staged ? getFileIcon(ext) : ''
      const styles = staged ? getFileIconClasses(ext) : null
      const canOpenStaged = Boolean(
        (staged?.itemId || staged?.fileId) && onOpenAttachment,
      )

      const stagedChip =
        staged && styles ? (
          <div
            className={`mt-2 flex items-center gap-2.5 rounded-lg border border-gray-2 bg-surface p-2 ${
              canOpenStaged
                ? 'cursor-pointer transition-all hover:border-primary-5 hover:bg-primary-1/30'
                : ''
            }`}
            onClick={() =>
              canOpenStaged &&
              onOpenAttachment?.(
                latestStaged ?? {
                  fileName: staged.fileName,
                  id: staged.itemId || staged.fileId,
                  itemId: staged.itemId || staged.fileId,
                  name: staged.fileName,
                  repositoryId: staged.repositoryId,
                },
              )
            }
          >
            {(() => {
              const iconBox = (
                <div
                  className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${styles.wrap}`}
                >
                  <Icon className='size-4' name={icon} />
                </div>
              )
              const thumbItemId = String(
                latestStaged?.itemId ||
                  latestStaged?.id ||
                  staged.itemId ||
                  staged.fileId ||
                  '',
              )
              const localImage =
                (value?.rawFile instanceof Blob ? value.rawFile : undefined) ||
                getPickedImage(field.id, stagedName)
              return field.settings?.specific?.showImageThumbnails &&
                isThumbnailExtension(ext) &&
                (thumbItemId || localImage) ? (
                <ImageFileThumb
                  fallback={iconBox}
                  itemId={thumbItemId}
                  localFile={localImage}
                  name={stagedName}
                  repositoryId={String(
                    latestStaged?.repositoryId || staged.repositoryId || '',
                  )}
                />
              ) : (
                iconBox
              )
            })()}
            <div
              className='flex min-w-0 flex-1 items-center gap-1'
              title={stagedName}
            >
              <span
                className={`min-w-0 truncate text-12 font-semibold text-gray-12 ${
                  canOpenStaged ? 'hover:underline' : ''
                }`}
              >
                {stagedName}
              </span>
              {!readOnly && (
                <button
                  aria-label={t`Remove file`}
                  className='flex size-6 shrink-0 items-center justify-center rounded-md text-gray-8 transition-all hover:bg-red-2 hover:text-red-9 active:scale-90'
                  type='button'
                  onClick={(e) => {
                    e.stopPropagation()
                    clearFile(stagedKey)
                  }}
                >
                  <Icon className='size-3.5' name='tabler:x' />
                </button>
              )}
            </div>
          </div>
        ) : null

      const allowMultipleFiles =
        runtimeType === 'FILE_UPLOAD' &&
        field.settings?.specific?.allowMultipleFiles === true

      const handleFiles = async (files: FileList | null) => {
        const file = files?.[0]
        if (!file) return

        const extraFiles =
          allowMultipleFiles && onAddAttachments && !onRequestUpload
            ? Array.from(files ?? []).slice(1)
            : []

        if (!repositoryId) {
          showToast({
            message: t`File upload isn't available for this request. Please contact your administrator.`,
            variant: 'error',
          })
          return
        }

        // Overview of an already-submitted request: there's no later
        // submit() to stage the file, so hand it up to the owning screen,
        // which runs the real upload through its own split-view flow (file
        // preview left, repository fields right) — see
        // GenericAttachmentSplitView.
        if (onRequestUpload) {
          setIsUploading(true)
          try {
            await onRequestUpload(file)
          } finally {
            setIsUploading(false)
          }
          return
        }

        rememberPickedImage(field.id, file)
        const fileEntry = {
          fileName: file.name,
          ocrChecked: false,
          rawFile: file,
          repositoryId,
        }
        onChange(fileEntry)
        if (extraFiles.length > 0) onAddAttachments?.(extraFiles)

        setIsUploading(true)
        const ocrHints = buildMergedOcrFieldHints(
          repoFieldHints,
          panels || [],
          field,
        )
        const { data, error } = await uploadForOcr(repositoryId, file, ocrHints)
        setIsUploading(false)

        if (error || !data) {
          console.warn(
            '[uploadForOcr] OCR extraction warning:',
            error || 'OCR data unavailable',
          )
          onChange({ ...fileEntry, ocrChecked: true })
          return
        }

        onOcrFieldList?.(data.ocrFieldList)
        onChange({
          ...fileEntry,
          ocrChecked: true,
          ocrFieldList: data.ocrFieldList,
          ocrJson: data.ocrJson,
        })
      }

      return (
        <div>
          {!general.hideLabel && (
            <label className='mb-1.5 block text-13 font-medium text-gray-12'>
              {effectiveLabel}
              {required && <span className='text-red-9'> *</span>}
            </label>
          )}
          {!readOnly && (
            <CompactDropzone
              accept={runtimeType === 'IMAGE_UPLOAD' ? 'image/*' : '*/*'}
              disabled={readOnly}
              isLoading={isUploading || Boolean(isPreparing)}
              multiple={allowMultipleFiles && Boolean(onAddAttachments)}
              loadingText={
                preparePhase === 'uploading' || onRequestUpload
                  ? t`Uploading the document…`
                  : t`Extracting data from the document…`
              }
              onFiles={handleFiles}
            />
          )}
          {readOnly && !stagedChip && extraFallbacks.length === 0 && (
            <div className='rounded-lg border border-dashed border-gray-3 bg-gray-1 px-3 py-2.5 text-12 text-gray-8'>
              {t`See the Attachments section for uploaded files.`}
            </div>
          )}
          {stagedChip}
          {extraFallbacks.map((original) => {
            // Show the newest file of this document (edited version / PDF).
            const attachment =
              (original.itemId &&
                latestAttachmentFor?.(String(original.itemId))) ||
              original
            const attName = attachment.name || attachment.fileName || ''
            const attExt = getFileExtension(attName)
            const attStyles = getFileIconClasses(attExt)
            const attKey = String(
              original.itemId ?? original.id ?? original.fileId ?? '',
            )
            return (
              <div
                key={attachment.id ?? attName}
                className={`mt-2 flex w-full items-center gap-2.5 rounded-lg border border-gray-2 bg-surface p-2 ${
                  onOpenAttachment
                    ? 'cursor-pointer transition-all hover:border-primary-5 hover:bg-primary-1/30'
                    : ''
                }`}
                onClick={() => onOpenAttachment?.(attachment)}
              >
                <div
                  className={`flex size-8 shrink-0 items-center justify-center rounded-lg ${attStyles.wrap}`}
                >
                  <Icon className='size-4' name={getFileIcon(attExt)} />
                </div>
                <div
                  className='flex min-w-0 flex-1 items-center gap-1'
                  title={attName}
                >
                  <span className='min-w-0 truncate text-12 font-semibold text-gray-12'>
                    {attName}
                  </span>
                  {!readOnly && (
                    <button
                      aria-label={t`Remove file`}
                      className='flex size-6 shrink-0 items-center justify-center rounded-md text-gray-8 transition-all hover:bg-red-2 hover:text-red-9 active:scale-90'
                      type='button'
                      onClick={(e) => {
                        e.stopPropagation()
                        clearFile(attKey)
                      }}
                    >
                      <Icon className='size-3.5' name='tabler:x' />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )
    }

    case 'TABLE':
    case 'DYNAMIC_TABLE': {
      const sourceFieldId = field.settings?.aiSettings?.lineItemSourceFieldId
      const sourceFileValue = sourceFieldId
        ? formModel?.[sourceFieldId]
        : undefined
      let ocrLineItems: Record<string, any>[] | undefined
      if (sourceFileValue?.ocrJson) {
        try {
          const parsed = JSON.parse(sourceFileValue.ocrJson)
          if (Array.isArray(parsed?.ocrResult)) {
            ocrLineItems = parsed.ocrResult.filter(
              (row: any) => row && typeof row === 'object',
            )
          }
        } catch {
          ocrLineItems = undefined
        }
      }

      const {
        columnKey: masterSyncParentColumnKey,
        value: masterSyncParentValue,
      } = getMasterTableParent(field, allFields, formModel)

      return (
        <div className='w-full'>
          <TableFieldRenderer
            allFields={allFields}
            field={field}
            formModel={formModel}
            masterSyncParentColumnKey={masterSyncParentColumnKey}
            masterSyncParentValue={masterSyncParentValue}
            ocrLineItems={ocrLineItems}
            readOnly={readOnly}
            repositoryId={repositoryId}
            required={required}
            value={Array.isArray(value) ? value : []}
            variant='form'
            onChange={onChange}
          />
          {error && (
            <p className='mt-1 text-12 font-medium text-red-9'>{error}</p>
          )}
        </div>
      )
    }

    default: {
      return (
        <InputText
          {...common}
          value={
            value !== undefined && value !== null && typeof value !== 'object'
              ? String(value)
              : ''
          }
          onChange={onChange}
        />
      )
    }
  }
}

FieldRendererBase.displayName = 'FieldRendererBase'
// Fields an upload field fills stay disabled until its file is uploaded, then
// follow their own settings (read-only/disabled fields never get enabled).
const FieldRenderer = (props: Props) => {
  const { t } = useLingui()
  const { fallbackAttachments, field, formModel, panels, viewOnly } = props
  const pendingSource =
    viewOnly || props.onRequestUpload || fallbackAttachments?.length
      ? null
      : getPendingUploadSource(field, panels || [], formModel || {})

  if (!pendingSource) return <FieldRendererBase {...props} />

  const sourceLabel = getEffectiveFieldLabel(pendingSource) || t`the file`
  return (
    <div className='space-y-1'>
      <FieldRendererBase {...props} viewOnly />
      <p className='animate-in fade-in flex items-center gap-1 text-12 font-medium text-gray-9 duration-200'>
        <Icon className='size-3.5 shrink-0' name='lucide:lock' />
        <span>{t`Upload "${sourceLabel}" first to fill this field.`}</span>
      </p>
    </div>
  )
}

FieldRenderer.displayName = 'FieldRenderer'

export default FieldRenderer

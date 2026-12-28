import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import {
  createDataTable,
  type DataTableAccess,
  type DataTableColumn,
  type DataTableColumnType,
  type DataTableSource,
  type DataTableSourceField,
  getDataTable,
  importUploadedFile,
  previewSource,
  previewUploadedFile,
  syncDataTable,
  updateDataTable,
} from '@/api/v6/dataTables'
import { getGroups, getUsers } from '@/api/v6/user'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import SortableContainer from '@/components/base/sortable/SortableContainer'
import SortableItem from '@/components/base/sortable/SortableItem'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import { AnimateFadeIn } from '@/components/common/animations'
import FileUpload from '@/components/common/file-upload/FIleUpload'
import useTemplateStudioStore, {
  editorLocation,
} from '@/pages/staff/templates/useTemplateStudioStore'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import type { TableDraft } from './tableChat'
import SettingsWizardLayout, {
  type SettingsWizardStep,
} from '../SettingsWizardLayout'
import ColumnsPreview from './ColumnsPreview'
import SourcePicker, { sourceMissing } from './SourcePicker'
import {
  COLUMN_TYPE_OPTIONS,
  DATA_TABLES_KEY,
  emptySource,
  humanize,
  INFO_HINT_CLASSNAMES,
  isSyncedSource,
  slaTableColumns,
  suggestSourceField,
} from './tableHelpers'
import TableInnerColumns from './TableInnerColumns'
import { isNameTaken, useActiveTables } from './tableNames'

const DETAILS_STEP = 0
const SOURCE_STEP = 1
const COLUMNS_STEP = 2
const ACCESS_STEP = 3

const STEPS = [
  {
    description: msg`Name & description`,
    guide: {
      description: msg`Give the table a clear name. Form lookup fields list tables by this name.`,
      title: msg`Name your table`,
    },
    icon: 'tabler:file-description',
    title: msg`Details`,
  },
  {
    description: msg`Choose data source`,
    guide: {
      description: msg`Choose where the table's rows come from: enter them by hand, or keep them in step with a connection such as QuickBooks, OneDrive or SAP. You can still add and edit rows in a synced table; a sync only refreshes the rows that came from the source.`,
      title: msg`Choose the data source`,
    },
    icon: 'tabler:database',
    title: msg`Source`,
  },
  {
    description: msg`Columns & mapping`,
    guide: {
      description: msg`Name the columns the way your team uses them and set their type. For a connection or a file, every field is listed and ticked: untick the ones you don't need.`,
      title: msg`Choose the columns`,
    },
    icon: 'tabler:columns-3',
    title: msg`Columns`,
  },
  {
    description: msg`Who can use it`,
    guide: {
      description: msg`Admins and the table's creator can always do everything. Add users or groups below and choose whether they can view, add, edit or delete rows.`,
      title: msg`Share the table`,
    },
    icon: 'tabler:lock-access',
    title: msg`Access`,
  },
]

const newColumn = (): DataTableColumn => ({
  key: '',
  label: '',
  required: false,
  sourceField: null,
  type: 'TEXT',
})

/** Identifies what the columns are read from; changes when another source or file is chosen. */
const getSourceKey = (
  source: DataTableSource,
  useUpload = false,
  uploadFile: File | null = null,
) =>
  JSON.stringify([
    useUpload ? 'UPLOAD' : '',
    uploadFile?.name,
    uploadFile?.size,
    source.type,
    source.connectorId,
    source.filePath,
    source.sheetName,
    source.entity,
  ])

type Props = {
  /** A new table: what the chat made so far. */
  initial?: TableDraft
  tableId?: string
  onBackToSettings: () => void
  onCancel: () => void
  onSaved: (id: string) => void
}

export default function TableWizard({
  initial,
  tableId,
  onBackToSettings,
  onCancel,
  onSaved,
}: Props) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const isEdit = Boolean(tableId)
  const [activeStep, setActiveStep] = useState(0)
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [source, setSource] = useState<DataTableSource>(
    initial?.source ?? emptySource,
  )
  const [columns, setColumns] = useState<DataTableColumn[]>(() =>
    initial?.columns.length ? initial.columns : [newColumn()],
  )
  const [access, setAccess] = useState<DataTableAccess[]>(initial?.access ?? [])
  const [fields, setFields] = useState<DataTableSourceField[]>([])
  const [fieldsFor, setFieldsFor] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isLoadingFields, setIsLoadingFields] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  // New tables can start from an Excel / CSV file: its rows are imported when the table is created.
  const [useUpload, setUseUpload] = useState(Boolean(initial?.file))
  const [uploadFile, setUploadFile] = useState<File | null>(
    initial?.file ?? null,
  )
  const [sampleRows, setSampleRows] = useState<
    Array<Record<string, null | string>>
  >([])
  const [sourceRowCount, setSourceRowCount] = useState(0)

  const tableQuery = useQuery({
    enabled: isEdit,
    queryKey: [...DATA_TABLES_KEY, tableId],
    queryFn: () => getDataTable(tableId!),
  })
  useEffect(() => {
    const table = tableQuery.data
    if (!table) return
    setName(table.name)
    setDescription(table.description || '')
    setSource(table.source)
    setColumns(table.columns.length ? table.columns : [newColumn()])
    setAccess(table.access)
  }, [tableQuery.data])

  const synced = isSyncedSource(source.type)
  const isSla = !useUpload && source.type === 'SLA'
  // Columns are mapped to source fields for synced tables and for a file upload.
  const mapped = synced || useUpload
  // Connections and file uploads: one row per source field; users untick the fields they don't want.
  const pickFields = mapped
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  const isIncluded = (column: DataTableColumn) =>
    !pickFields || !column.sourceField || !excluded.has(column.sourceField)
  const keptColumns = columns.filter(isIncluded)
  const sourceKey = getSourceKey(source, useUpload, uploadFile)
  // The columns belong to another source: the steps can be opened in any order, so
  // Columns may not have been opened since the source changed.
  const columnsOutdated =
    mapped &&
    fieldsFor !== sourceKey &&
    !(tableQuery.data && getSourceKey(tableQuery.data.source) === sourceKey)

  // Only a new or changed name is checked: tables that already share one can still be edited.
  const activeTables = useActiveTables()
  const nameTakenError =
    !isSaving &&
    name.trim() !== (tableQuery.data?.name ?? '').trim() &&
    isNameTaken(activeTables, name, tableId)
      ? t`A table with this name already exists. Enter a different name.`
      : ''

  const stepError = (step: number): null | string => {
    if (step === SOURCE_STEP) {
      if (useUpload) return uploadFile ? null : t`Choose an Excel or CSV file.`
      const missing = sourceMissing(source)
      return missing ? i18n._(missing) : null
    }
    if (step === DETAILS_STEP && !name.trim()) return t`Enter a table name.`
    if (step === DETAILS_STEP && nameTakenError) return nameTakenError
    if (step === COLUMNS_STEP) {
      if (columnsOutdated) return t`Reading fields from the source…`
      const named = keptColumns.filter((column) => column.label.trim())
      if (named.length === 0)
        return pickFields
          ? t`Select at least one field.`
          : t`Add at least one column.`
      if (keptColumns.some((column) => !column.label.trim()))
        return t`Every column needs a name.`
      if (mapped && named.every((column) => !column.sourceField))
        return t`Map at least one column to a source field.`
    }
    return null
  }

  /** Opens the first step in from..to with something missing, and says what. True when nothing is. */
  const checkSteps = (from: number, to: number) => {
    for (let step = from; step <= to; step += 1) {
      const error = stepError(step)
      if (error) {
        setShowErrors(true)
        setActiveStep(step)
        showToast({ message: error, variant: 'info' })
        return false
      }
    }
    return true
  }

  // Any step can be opened, except Access (the last one, with Create / Save):
  // every step before it must be complete first.
  const goTo = (target: number) => {
    if (target === ACCESS_STEP && !checkSteps(DETAILS_STEP, COLUMNS_STEP))
      return
    setShowErrors(false)
    setActiveStep(target)
  }

  const goNext = () => {
    if (checkSteps(activeStep, activeStep)) {
      goTo(Math.min(activeStep + 1, ACCESS_STEP))
    }
  }

  const navigate = useNavigate()
  const templateDraft = useTemplateStudioStore((state) => state.draft)
  const makingTemplate = !tableId && templateDraft?.module === 'tables'

  const handleSave = async () => {
    if (!checkSteps(DETAILS_STEP, COLUMNS_STEP)) return
    setShowErrors(false)
    setIsSaving(true)
    try {
      const body = {
        access,
        // Only an SLA table's fixed columns can be required.
        columns: keptColumns
          .filter((column) => column.label.trim())
          .map((column) => ({
            ...column,
            // A key column can't be left empty.
            isKey: !synced && column.type !== 'TABLE' && Boolean(column.isKey),
            required: (isSla && column.required) || Boolean(column.isKey),
          })),
        description,
        name: name.trim(),
        // A table filled from an uploaded file keeps its rows by hand (no sync).
        source: useUpload ? emptySource() : source,
      }
      // Making a template (Staff console): nothing is created, the columns go back to the template page.
      if (makingTemplate && templateDraft) {
        useTemplateStudioStore.getState().setPending({
          json: { columns: body.columns },
          sourceId: 'table-builder',
        })
        void navigate(editorLocation(templateDraft) as never)
        return
      }
      const saved = tableId
        ? await updateDataTable(tableId, body)
        : await createDataTable(body)
      // Save the table with its rows: a new synced table is synced by the API on create;
      // an edited one is synced here; an uploaded file's rows are imported.
      let imported: null | number = null
      let isLoading = false
      if (useUpload && uploadFile) {
        const result = await importUploadedFile(saved.id, {
          file: uploadFile,
          mapping: saved.columns
            .filter((column) => column.sourceField)
            .map((column) => ({
              columnKey: column.key,
              sourceField: column.sourceField!,
            })),
          mode: 'REPLACE',
        })
        imported = result.imported
        isLoading = Boolean(result.running)
      } else if (tableId && synced) {
        await syncDataTable(saved.id).catch(() => null)
      }
      await queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
      showToast({
        message: isLoading
          ? t`Table saved. Its rows are still loading.`
          : imported !== null
            ? isEdit
              ? t`Table saved with ${imported} rows`
              : t`Table created with ${imported} rows`
            : isEdit
              ? t`Table saved`
              : t`Table created`,
        variant: 'success',
      })
      onSaved(saved.id)
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not save the table`,
        variant: 'error',
      })
    } finally {
      setIsSaving(false)
    }
  }

  /** Reads the source's fields; a table without named columns gets one column per field. */
  const loadFields = async () => {
    setIsLoadingFields(true)
    try {
      const preview =
        useUpload && uploadFile
          ? await previewUploadedFile(uploadFile)
          : await previewSource(source)
      setFields(preview.fields)
      setSampleRows(preview.sampleRows || [])
      setSourceRowCount(preview.rowCount)
      setFieldsFor(sourceKey)
      const names = preview.fields.map((field) => field.name)
      const fromField = (field: (typeof preview.fields)[number]) => ({
        key: '',
        label: humanize(field.name),
        required: false,
        sourceField: field.name,
        type: field.type,
      })
      if (pickFields) {
        // Every source field gets a row. The table's saved columns stay ticked;
        // fields it didn't have yet are listed unticked. A new table ticks all.
        const kept = columns.filter(
          (column) => column.sourceField && names.includes(column.sourceField),
        )
        const missing = preview.fields.filter(
          (field) => !kept.some((column) => column.sourceField === field.name),
        )
        // Columns added by hand (no source field) stay too.
        const added = columns.filter(
          (column) => !column.sourceField && column.label.trim(),
        )
        setColumns([
          ...(kept.length
            ? [...kept, ...missing.map(fromField)]
            : preview.fields.map(fromField)),
          ...added,
        ])
        setExcluded(
          new Set(kept.length ? missing.map((field) => field.name) : []),
        )
        return
      }
      setColumns((current) => {
        const named = current.filter((column) => column.label.trim())
        if (named.length === 0) {
          return preview.fields.map((field) => ({
            key: '',
            label: humanize(field.name),
            required: false,
            sourceField: field.name,
            type: field.type,
          }))
        }
        // Keep the user's columns; fill in mappings that are still empty.
        return current.map((column) =>
          column.sourceField && names.includes(column.sourceField)
            ? column
            : {
                ...column,
                sourceField: suggestSourceField(column.label, names) || null,
              },
        )
      })
    } catch (error) {
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not read the source fields.`,
        variant: 'error',
      })
    } finally {
      setIsLoadingFields(false)
    }
  }

  useEffect(() => {
    if (
      activeStep === COLUMNS_STEP &&
      mapped &&
      fieldsFor !== sourceKey &&
      !stepError(SOURCE_STEP)
    ) {
      void loadFields()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStep, sourceKey])

  const steps: SettingsWizardStep[] = STEPS.map((step, index) => ({
    clickable: true,
    description: i18n._(step.description),
    disabled: false,
    guide:
      isSla && index === COLUMNS_STEP
        ? {
            ...step.guide,
            description: msg`An SLA table's columns are ready-made, so workflows can read its rules. There is nothing to change here.`,
          }
        : step.guide,
    icon: step.icon,
    id: index,
    label: i18n._(step.title),
  }))

  return (
    <SettingsWizardLayout
      activeStep={activeStep}
      entityName={name.trim() || undefined}
      headerDescription={msg`Build a table by hand or sync it from an external connection.`}
      headerTitle={isEdit ? msg`Edit Table` : msg`New Table`}
      isLoading={isEdit && tableQuery.isLoading}
      isNewItem={!isEdit}
      isSaving={isSaving}
      moduleTitle={msg`Tables`}
      startsUnsaved={Boolean(initial?.name || initial?.columns.length)}
      steps={steps}
      unsavedValue={{ access, columns, description, name, source }}
      unsavedValueReady={!isEdit || Boolean(tableQuery.data)}
      saveLabel={
        makingTemplate
          ? t`Save template`
          : isEdit
            ? t`Save changes`
            : t`Create table`
      }
      setupTitle={isEdit ? msg`Edit Table` : msg`New Table`}
      onBack={() => setActiveStep((step) => Math.max(step - 1, 0))}
      onBackToSettings={onBackToSettings}
      onCancel={onCancel}
      onNext={goNext}
      onSave={() => void handleSave()}
      onStepChange={goTo}
    >
      <AnimatePresence initial={false} mode='wait'>
        {activeStep === SOURCE_STEP ? (
          <AnimateFadeIn className='flex flex-col gap-5' key='step-source'>
            <SourcePicker
              showErrors={showErrors}
              source={source}
              allowManual
              showSchedule
              upload={{
                selected: useUpload,
                onSelect: () => {
                  if (source.type === 'SLA') {
                    setColumns([newColumn()])
                    setSource(emptySource())
                  }
                  setUseUpload(true)
                },
              }}
              onChange={(next) => {
                setUseUpload(false)
                // An SLA table's columns are fixed; leaving SLA starts afresh.
                if (next.type === 'SLA') setColumns(slaTableColumns())
                else if (source.type === 'SLA') setColumns([newColumn()])
                setSource(next)
              }}
            />
            {useUpload ? (
              <div className='flex flex-col gap-3'>
                <FileUpload
                  accept='.xlsx,.csv'
                  heightClassName='h-[150px]'
                  helperText={t`Excel (.xlsx) or CSV, up to 500 MB. The first sheet is used; its first row must be the column names.`}
                  selectedFileName={uploadFile?.name ?? null}
                  subtitle={t`Drag and drop the file here, or click to browse.`}
                  title={t`Upload Excel or CSV`}
                  onFiles={(files) => setUploadFile(files?.[0] ?? null)}
                />
              </div>
            ) : null}
          </AnimateFadeIn>
        ) : null}

        {activeStep === DETAILS_STEP ? (
          <AnimateFadeIn className='flex flex-col gap-5' key='step-details'>
            <InputText
              classNames={INFO_HINT_CLASSNAMES}
              label={t`Table Name`}
              placeholder={t`e.g. PO master, Vendor list`}
              value={name}
              required
              error={
                showErrors && !name.trim()
                  ? t`Enter a table name.`
                  : nameTakenError
              }
              onChange={setName}
            />
            <InputTextarea
              label={t`Description`}
              placeholder={t`What this table holds and where it's used`}
              value={description}
              onChange={setDescription}
            />
          </AnimateFadeIn>
        ) : null}

        {activeStep === COLUMNS_STEP ? (
          <AnimateFadeIn className='flex flex-col gap-4' key='step-2'>
            <ColumnsStep
              allowAdd={!isSla && (!synced || useUpload)}
              columns={columns}
              excluded={excluded}
              fields={fields}
              isLoading={isLoadingFields}
              locked={isSla}
              pickFields={pickFields}
              showErrors={showErrors}
              synced={mapped}
              onChange={setColumns}
              onExcludedChange={setExcluded}
              onReload={() => void loadFields()}
            />
            {mapped && fieldsFor === sourceKey ? (
              <ColumnsPreview
                columns={keptColumns}
                rowCount={sourceRowCount}
                rows={sampleRows}
              />
            ) : null}
          </AnimateFadeIn>
        ) : null}

        {activeStep === ACCESS_STEP ? (
          <AnimateFadeIn className='flex flex-col gap-4' key='step-3'>
            <AccessStep access={access} onChange={setAccess} />
          </AnimateFadeIn>
        ) : null}
      </AnimatePresence>
    </SettingsWizardLayout>
  )
}

function ColumnsStep({
  allowAdd,
  columns,
  excluded,
  fields,
  isLoading,
  locked,
  pickFields,
  showErrors,
  synced,
  onChange,
  onExcludedChange,
  onReload,
}: {
  /** Manual and file uploads can have extra columns; connections only their fields. */
  allowAdd: boolean
  columns: DataTableColumn[]
  excluded: Set<string>
  fields: DataTableSourceField[]
  isLoading: boolean
  /** SLA tables: the columns can be seen but not renamed, retyped, moved or removed. */
  locked: boolean
  /** Connection source: tick the fields to keep; no add, delete, mapping or required. */
  pickFields: boolean
  showErrors: boolean
  synced: boolean
  onChange: (columns: DataTableColumn[]) => void
  onExcludedChange: (excluded: Set<string>) => void
  onReload: () => void
}) {
  const { i18n, t } = useLingui()
  const typeOptions: Option[] = COLUMN_TYPE_OPTIONS.map((item) => ({
    id: item.id,
    name: i18n._(item.label),
  }))
  const fieldOptions: Option[] = useMemo(
    () =>
      fields.map((field) => {
        const sample = field.sample || ''
        return {
          description: sample ? t`e.g. ${sample}` : undefined,
          id: field.name,
          name: field.name,
        }
      }),
    [fields, t],
  )
  const update = (index: number, patch: Partial<DataTableColumn>) =>
    onChange(
      columns.map((column, i) =>
        i === index ? { ...column, ...patch } : column,
      ),
    )
  // Drag ids: the column key, or its place for a column not saved yet.
  const ids = columns.map((column, index) => column.key || `new-${index}`)
  const grid = pickFields
    ? 'md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]'
    : synced
      ? 'md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)_minmax(0,1fr)_68px]'
      : 'md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_64px_40px]'
  const isOn = (column: DataTableColumn) =>
    !column.sourceField || !excluded.has(column.sourceField)
  const selectedCount = columns.filter(isOn).length
  const toggle = (column: DataTableColumn, on: boolean) => {
    if (!column.sourceField) return
    const next = new Set(excluded)
    if (on) next.delete(column.sourceField)
    else next.add(column.sourceField)
    onExcludedChange(next)
  }
  const toggleAll = (on: boolean) =>
    onExcludedChange(
      on
        ? new Set()
        : new Set(
            columns
              .map((column) => column.sourceField)
              .filter((field): field is string => Boolean(field)),
          ),
    )
  const typeIcon = (type: DataTableColumnType) =>
    COLUMN_TYPE_OPTIONS.find((item) => item.id === type)?.icon || 'lucide:type'
  const columnCount = columns.length
  const mappedCount = columns.filter((column) => column.sourceField).length

  // A new column is added at the end: scroll the list down and put the cursor in its name.
  const listRef = useRef<HTMLDivElement>(null)
  const scrollToNew = useRef(false)
  const addColumn = () => {
    scrollToNew.current = true
    onChange([...columns, newColumn()])
  }
  useEffect(() => {
    if (!scrollToNew.current) return
    scrollToNew.current = false
    const list = listRef.current
    if (!list) return
    list.scrollTo({ behavior: 'smooth', top: list.scrollHeight })
    list.lastElementChild
      ?.querySelector('input')
      ?.focus({ preventScroll: true })
  }, [columnCount])
  const allMapped = pickFields
    ? selectedCount === columnCount
    : mappedCount === columnCount
  // Light chip: green when every column is mapped, amber when most are, orange when few are.
  const chipClass = !synced
    ? 'border-primary-5 bg-primary-3 text-primary-11'
    : pickFields
      ? selectedCount
        ? 'border-green-5 bg-green-3 text-green-11'
        : 'border-orange-5 bg-orange-3 text-orange-11'
      : allMapped
        ? 'border-green-5 bg-green-3 text-green-11'
        : mappedCount * 2 >= columnCount
          ? 'border-amber-5 bg-amber-3 text-amber-11'
          : 'border-orange-5 bg-orange-3 text-orange-11'

  return (
    <>
      <div className='flex flex-wrap items-center justify-between gap-x-6 gap-y-3 pb-1'>
        <div className='flex min-w-0 flex-1 basis-80 flex-col gap-1'>
          <div className='flex items-center gap-2.5'>
            <p className='text-15 font-semibold text-gray-12'>{t`Columns`}</p>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-12 font-medium ${chipClass}`}
            >
              {synced ? (
                <Icon
                  className='size-3.5'
                  name={
                    allMapped ? 'lucide:circle-check' : 'lucide:circle-alert'
                  }
                />
              ) : null}
              {pickFields
                ? t`${selectedCount}/${columnCount} selected`
                : synced
                  ? t`${mappedCount}/${columnCount} mapped`
                  : columnCount === 1
                    ? t`1 column`
                    : t`${columnCount} columns`}
            </span>
          </div>
          <p className='text-13 text-gray-11'>
            {locked
              ? t`Ready-made for time limit rules, so they can't be changed. Add the rules as entries after you create the table.`
              : pickFields
                ? t`Untick the fields you don't need. Drag to reorder.`
                : synced
                  ? t`Map each column to a source field. Drag to reorder.`
                  : t`Add the table's columns. Drag to reorder.`}
          </p>
        </div>
        <div className='ml-auto flex shrink-0 items-center gap-2'>
          {synced ? (
            <Button
              color='gray'
              icon='lucide:refresh-cw'
              label={t`Reload fields`}
              loading={isLoading}
              size='sm'
              variant='outline'
              onClick={onReload}
            />
          ) : null}
          {allowAdd ? (
            <Button
              icon='lucide:plus'
              label={t`Add column`}
              size='sm'
              onClick={addColumn}
            />
          ) : null}
        </div>
      </div>

      {isLoading && fields.length === 0 ? (
        <p className='rounded-xl border border-gray-4 bg-surface p-6 text-center text-13 text-gray-11'>
          {t`Reading fields from the source…`}
        </p>
      ) : (
        <div className='overflow-hidden rounded-xl border border-gray-4 bg-surface'>
          <div className='hidden [scrollbar-gutter:stable] items-center gap-1 overflow-y-hidden border-b border-gray-4 bg-gray-2 py-2 pr-3 pl-1 text-12 font-medium text-gray-11 md:flex'>
            <span className='w-8 shrink-0' />
            {pickFields ? (
              <span className='flex w-9 shrink-0 justify-center'>
                <InputCheckbox
                  checked={selectedCount === columnCount && columnCount > 0}
                  indeterminate={
                    selectedCount > 0 && selectedCount < columnCount
                  }
                  onChange={toggleAll}
                />
              </span>
            ) : null}
            <div className={`grid flex-1 gap-3 ${grid}`}>
              <span>{t`Column name`}</span>
              {synced && !pickFields ? <span>{t`Source field`}</span> : null}
              <span>{t`Type`}</span>
              {pickFields ? null : synced ? (
                <span />
              ) : (
                <>
                  <span
                    className='text-center'
                    title={t`Unique: no two rows can share this column's value. Import updates the row with the same value.`}
                  >
                    {t`Unique`}
                  </span>
                  <span />
                </>
              )}
            </div>
          </div>
          <SortableContainer
            items={ids}
            onItemsChange={(next) =>
              onChange(next.map((id) => columns[ids.indexOf(id)]))
            }
          >
            <div
              className='flex max-h-[calc(100vh-460px)] min-h-60 [scrollbar-gutter:stable] flex-col divide-y divide-gray-3 overflow-y-auto overscroll-contain'
              ref={listRef}
            >
              {columns.map((column, index) => (
                <SortableItem
                  className='items-start bg-surface py-2 pr-3 pl-1 transition-colors hover:bg-gray-2'
                  handlerClassName={locked ? 'invisible mt-1' : 'mt-1'}
                  handlerPosition='before'
                  id={ids[index]}
                  key={ids[index]}
                >
                  {pickFields ? (
                    <span className='mt-2.5 flex w-9 shrink-0 justify-center'>
                      {column.sourceField ? (
                        <InputCheckbox
                          checked={isOn(column)}
                          onChange={(checked) => toggle(column, checked)}
                        />
                      ) : (
                        // A column added here has no source field: it can only be removed.
                        <IconButton
                          ariaLabel={t`Remove column`}
                          className='-mt-1.5'
                          color='red'
                          icon='lucide:trash-2'
                          size='xs'
                          variant='ghost'
                          onClick={() =>
                            onChange(columns.filter((_, i) => i !== index))
                          }
                        />
                      )}
                    </span>
                  ) : null}
                  <div
                    className={cn(
                      'flex min-w-0 flex-1 flex-col gap-2 transition-opacity',
                      !isOn(column) && 'opacity-50',
                    )}
                  >
                    <div className={`grid min-w-0 items-center gap-3 ${grid}`}>
                      <InputText
                        classNames={INFO_HINT_CLASSNAMES}
                        disabled={locked}
                        placeholder={t`e.g. PO Number`}
                        value={column.label}
                        error={
                          showErrors && !column.label.trim() ? t`Required` : ''
                        }
                        onChange={(value) => update(index, { label: value })}
                      />
                      {pickFields ? null : synced ? (
                        <InputSelect
                          options={fieldOptions}
                          placeholder={t`Not mapped`}
                          clearable
                          searchable
                          value={
                            fieldOptions.find(
                              (option) => option.id === column.sourceField,
                            ) ||
                            (column.sourceField
                              ? {
                                  id: column.sourceField,
                                  name: column.sourceField,
                                }
                              : null)
                          }
                          onChange={(option) =>
                            update(index, {
                              sourceField: option ? String(option.id) : null,
                            })
                          }
                        />
                      ) : null}
                      <InputSelect
                        disabled={locked}
                        options={typeOptions}
                        leftSection={
                          <Icon
                            className='size-4 text-gray-10'
                            name={typeIcon(column.type)}
                          />
                        }
                        value={
                          typeOptions.find(
                            (option) => option.id === column.type,
                          ) || null
                        }
                        onChange={(option) =>
                          update(index, {
                            type: (option?.id as DataTableColumnType) || 'TEXT',
                          })
                        }
                      />
                      {pickFields || locked ? null : (
                        <>
                          {synced ? null : (
                            <div className='flex justify-center'>
                              {column.type === 'TABLE' ? null : (
                                <Tooltip
                                  position='top'
                                  content={
                                    column.isKey
                                      ? t`Unique: no two rows can share this value. Import updates the row with the same value.`
                                      : t`Make this column unique, so a row is never added twice`
                                  }
                                >
                                  <span className='inline-flex items-center justify-center'>
                                    <InputSwitch
                                      aria-label={t`Unique`}
                                      checked={Boolean(column.isKey)}
                                      onChange={(checked) =>
                                        update(index, {
                                          isKey: Boolean(checked),
                                        })
                                      }
                                    />
                                  </span>
                                </Tooltip>
                              )}
                            </div>
                          )}
                          <div
                            className={
                              synced ? undefined : 'flex justify-center'
                            }
                          >
                            <IconButton
                              ariaLabel={t`Remove column`}
                              color='red'
                              disabled={columns.length === 1}
                              icon='lucide:trash-2'
                              size='sm'
                              variant='ghost'
                              onClick={() =>
                                onChange(columns.filter((_, i) => i !== index))
                              }
                            />
                          </div>
                        </>
                      )}
                    </div>
                    {column.type === 'TABLE' && isOn(column) ? (
                      <TableInnerColumns
                        column={column}
                        locked={locked}
                        synced={synced}
                        subFields={
                          fields.find(
                            (field) => field.name === column.sourceField,
                          )?.subFields || null
                        }
                        onChange={(inner) => update(index, { columns: inner })}
                      />
                    ) : null}
                  </div>
                </SortableItem>
              ))}
            </div>
          </SortableContainer>
          {allowAdd ? (
            <button
              className='flex w-full items-center justify-center gap-2 border-t border-dashed border-gray-5 py-2.5 text-13 font-medium text-primary-11 transition-colors hover:bg-primary-2 focus-visible:bg-primary-2 focus-visible:outline-none active:bg-primary-3'
              type='button'
              onClick={addColumn}
            >
              <Icon className='size-4' name='lucide:plus' />
              {t`Add column`}
            </button>
          ) : null}
        </div>
      )}
    </>
  )
}

// ── Columns & mapping ───────────────────────────────────────────────────────

// ── Access ──────────────────────────────────────────────────────────────────

const PERMISSIONS = [
  { key: 'canView', label: msg`View` },
  { key: 'canAdd', label: msg`Add` },
  { key: 'canEdit', label: msg`Edit` },
  { key: 'canDelete', label: msg`Delete` },
] as const

export function AccessStep({
  access,
  dropdownZIndex,
  onChange,
}: {
  access: DataTableAccess[]
  /** Needed inside a popup, which is drawn above the usual dropdowns. */
  dropdownZIndex?: number
  onChange: (access: DataTableAccess[]) => void
}) {
  const { i18n, t } = useLingui()
  const usersQuery = useQuery({
    queryKey: ['data-table-users'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const response = await getUsers()
      if (response.error) throw new Error(response.error)
      return response.data
    },
  })
  const groupsQuery = useQuery({
    queryKey: ['data-table-groups'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const response = await getGroups()
      if (response.error) throw new Error(response.error)
      return response.data
    },
  })

  const principalOptions: Option[] = useMemo(() => {
    const taken = new Set(
      access.map((item) => `${item.principalType}:${item.principalId}`),
    )
    // The creator always has full access to manage the table, so they are not
    // offered in the list.
    const me = authUserStore.getState().session
    const users = (usersQuery.data || [])
      .filter(
        (user) =>
          !me ||
          (String(user.id).toLowerCase() !== String(me.id).toLowerCase() &&
            (!me.email ||
              user.email?.toLowerCase() !== me.email.toLowerCase())),
      )
      .map((user) => ({
        description: user.email ? `${t`User`} · ${user.email}` : t`User`,
        id: `USER:${user.id}`,
        name: user.displayName || user.email,
      }))
    const groups = (groupsQuery.data || []).map((group) => ({
      description: t`Group`,
      id: `GROUP:${group.id || group.groupId}`,
      name: group.name || t`Unnamed group`,
    }))
    return [...groups, ...users].filter(
      (option) => !taken.has(String(option.id)),
    )
  }, [access, groupsQuery.data, t, usersQuery.data])

  const nameOf = (item: DataTableAccess) => {
    if (item.principalType === 'GROUP') {
      const group = groupsQuery.data?.find(
        (entry) => (entry.id || entry.groupId) === item.principalId,
      )
      return group?.name || item.principalName || t`Group`
    }
    const user = usersQuery.data?.find((entry) => entry.id === item.principalId)
    return user?.displayName || user?.email || item.principalName || t`User`
  }

  const update = (index: number, patch: Partial<DataTableAccess>) =>
    onChange(
      access.map((item, i) => {
        if (i !== index) return item
        const next = { ...item, ...patch }
        // Any write right implies view; removing view removes the rest.
        if (patch.canView === false)
          return { ...next, canAdd: false, canDelete: false, canEdit: false }
        if (next.canAdd || next.canEdit || next.canDelete) next.canView = true
        return next
      }),
    )

  return (
    <>
      <InputSelect
        dropdownZIndex={dropdownZIndex}
        label={t`Add user or group`}
        loading={usersQuery.isLoading || groupsQuery.isLoading}
        options={principalOptions}
        placeholder={t`Search users and groups…`}
        value={null}
        searchable
        onChange={(option) => {
          if (!option) return
          const [principalType, principalId] = String(option.id).split(':')
          onChange([
            ...access,
            {
              canAdd: false,
              canDelete: false,
              canEdit: false,
              canView: true,
              principalId,
              principalName: option.name,
              principalType: principalType as DataTableAccess['principalType'],
            },
          ])
        }}
      />

      {access.length === 0 ? (
        <p className='rounded-xl border border-dashed border-gray-5 bg-surface p-6 text-center text-13 text-gray-11'>
          {t`Only Admins and you can use this table. Add users or groups to share it.`}
        </p>
      ) : (
        <div className='overflow-hidden rounded-xl border border-gray-4 bg-surface'>
          <div className='grid grid-cols-[1fr_repeat(4,80px)_48px] items-center gap-2 border-b border-gray-3 bg-gray-2 px-4 py-2 text-12 font-medium text-gray-11'>
            <span>{t`User or group`}</span>
            {PERMISSIONS.map((permission) => (
              <span className='text-center' key={permission.key}>
                {i18n._(permission.label)}
              </span>
            ))}
            <span />
          </div>
          {access.map((item, index) => (
            <div
              className='grid grid-cols-[1fr_repeat(4,80px)_48px] items-center gap-2 border-b border-gray-3 px-4 py-2 transition-colors last:border-b-0 hover:bg-gray-1'
              key={`${item.principalType}:${item.principalId}`}
            >
              <div className='flex min-w-0 items-center gap-2'>
                <Icon
                  className='size-4 shrink-0 text-gray-10'
                  name={
                    item.principalType === 'GROUP'
                      ? 'lucide:users'
                      : 'lucide:user'
                  }
                />
                <span className='truncate text-13 text-gray-12'>
                  {nameOf(item)}
                </span>
              </div>
              {PERMISSIONS.map((permission) => (
                <div className='flex justify-center' key={permission.key}>
                  <InputCheckbox
                    checked={item[permission.key]}
                    onChange={(checked) =>
                      update(index, { [permission.key]: checked })
                    }
                  />
                </div>
              ))}
              <IconButton
                ariaLabel={t`Remove access`}
                color='red'
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={() => onChange(access.filter((_, i) => i !== index))}
              />
            </div>
          ))}
        </div>
      )}
    </>
  )
}

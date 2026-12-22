import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import {
  type DataTableColumn,
  type DataTableImportMode,
  type DataTableSource,
  type DataTableSourcePreview,
  importDataTableRows,
  importUploadedFile,
  previewSource,
  previewUploadedFile,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
import FileUpload from '@/components/common/file-upload/FIleUpload'
import cn from '@/utils/cn'
import type { SettingsWizardStep } from '../SettingsWizardLayout'
import SettingsWizardLayout from '../SettingsWizardLayout'
import SourcePicker, { sourceMissing } from './SourcePicker'
import { emptySource, suggestSourceField } from './tableHelpers'

/**
 * Import rows into a manual table from an external connection: pick the
 * connection and file / record type, load its fields, map each table column
 * to a source field (PO Number ← DocNumber), then add or replace rows.
 */
/** Excel's sheet names: no []:*?/\ and at most 31 characters. The server reads a line-item sheet by the same name. */
const sheetNameFor = (label: string) => {
  const name = label.replaceAll(/[[\]:*?/\\]/g, ' ').trim()
  return name.length > 31 ? name.slice(0, 31).trim() : name
}

const uniqueColumns = (columns: DataTableColumn[]) =>
  columns.filter((column) => column.isKey && column.type !== 'TABLE')

/** Table columns that hold line items and can be filled from their own sheet: they need a Unique column to link by. */
const lineItemColumns = (columns: DataTableColumn[]) =>
  columns.filter(
    (column) => column.type === 'TABLE' && Boolean(column.columns?.length),
  )

/**
 * A blank .xlsx to fill in and upload: sheet "Data" has the table's column names in its first row. Each line-item
 * column gets a sheet of its own, named after it, with the Unique column(s) (else the first column) to say which row
 * a line belongs to, then the line's own columns.
 */
const downloadTemplate = async (
  columns: DataTableColumn[],
  tableName: string,
) => {
  const XLSX = await import('xlsx')
  const book = XLSX.utils.book_new()
  const addSheet = (name: string, headers: string[]) => {
    const sheet = XLSX.utils.aoa_to_sheet([headers])
    sheet['!cols'] = headers.map((header) => ({
      wch: Math.max(header.length + 4, 14),
    }))
    XLSX.utils.book_append_sheet(book, sheet, name)
  }
  addSheet(
    'Data',
    columns.filter((column) => column.type !== 'TABLE').map((c) => c.label),
  )
  // Lines say which row they belong to by the Unique column; a table without one shows its first column, and filled
  // lines ask for Unique to be turned on when uploaded.
  const unique = uniqueColumns(columns)
  const links = (
    unique.length
      ? unique
      : columns.filter((column) => column.type !== 'TABLE').slice(0, 1)
  ).map((column) => column.label)
  for (const column of lineItemColumns(columns)) {
    addSheet(sheetNameFor(column.label), [
      ...links,
      ...(column.columns ?? []).map((inner) => inner.label),
    ])
  }
  const name = tableName.replaceAll(/[\\/:*?"<>|]/g, ' ').trim() || 'table'
  XLSX.writeFile(book, `${name} template.xlsx`)
}

export default function ImportPanel({
  canReplace,
  columns,
  tableId,
  tableName,
  onImported,
}: {
  canReplace: boolean
  columns: DataTableColumn[]
  tableId: string
  tableName: string
  onImported: () => Promise<void> | void
}) {
  const { i18n, t } = useLingui()
  const [source, setSource] = useState<DataTableSource>(() => ({
    ...emptySource(),
    entity: 'Customer',
    type: 'QUICKBOOKS',
  }))
  const [method, setMethod] = useState<'CONNECTION' | 'UPLOAD'>('UPLOAD')
  // Step 1 picks the source, step 2 uploads / loads it, step 3 maps the columns and imports.
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<DataTableSourcePreview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [mode, setMode] = useState<DataTableImportMode>('APPEND')
  const [showErrors, setShowErrors] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  // Rows so far, for an import that takes long.
  const [importedSoFar, setImportedSoFar] = useState<null | number>(null)

  const fieldOptions: Option[] = useMemo(
    () =>
      (preview?.fields || []).map((field) => {
        const sample = field.sample || ''
        return {
          description: sample ? t`e.g. ${sample}` : undefined,
          id: field.name,
          name: field.name,
        }
      }),
    [preview, t],
  )
  const keyNames = columns
    .filter((column) => column.isKey)
    .map((column) => column.label)
    .join(' + ')
  const hasUnique = uniqueColumns(columns).length > 0
  // An uploaded Excel file's sheet that carries a line-item column's name: its rows are linked to the main sheet's rows by the Unique column.
  const lineSheetOf = (column: DataTableColumn) => {
    if (method !== 'UPLOAD' || !hasUnique || column.type !== 'TABLE')
      return null
    const wanted = [
      column.label.trim().toLowerCase(),
      sheetNameFor(column.label).toLowerCase(),
    ]
    return (
      preview?.sheets?.find((name) =>
        wanted.includes(name.trim().toLowerCase()),
      ) ?? null
    )
  }
  const linkedText = (column: DataTableColumn) => {
    const sheet = lineSheetOf(column)
    return t`Sheet "${sheet}", linked by ${keyNames}`
  }
  const mappedCount = columns.filter(
    (column) => mapping[column.key] || lineSheetOf(column),
  ).length
  const rowCount = preview?.rowCount ?? 0
  const hasMore = preview?.moreRows
  const soFar = i18n.number(importedSoFar ?? 0)

  const changeSource = (next: DataTableSource) => {
    setStep(1)
    setMethod('CONNECTION')
    setSource(next)
    setPreview(null)
    setMapping({})
  }

  const switchMethod = (next: 'CONNECTION' | 'UPLOAD') => {
    setStep(1)
    setMethod(next)
    setPreview(null)
    setMapping({})
  }

  const [loadError, setLoadError] = useState('')
  // Only the latest load may update the panel (an older, slower answer is ignored).
  const loadSeq = useRef(0)

  const loadFields = async (uploaded: File | null = file) => {
    if (method === 'UPLOAD' && !uploaded) {
      showToast({ message: t`Choose an Excel or CSV file.`, variant: 'error' })
      return
    }
    const missingMessage =
      method === 'CONNECTION' ? sourceMissing(source) : null
    const missing = missingMessage ? i18n._(missingMessage) : ''
    if (missing) {
      setShowErrors(true)
      showToast({ message: missing, variant: 'error' })
      return
    }
    const seq = ++loadSeq.current
    setIsLoading(true)
    setLoadError('')
    try {
      const result =
        method === 'UPLOAD' && uploaded
          ? await previewUploadedFile(uploaded)
          : await previewSource(source)
      if (seq !== loadSeq.current) return
      setPreview(result)
      const names = result.fields.map((field) => field.name)
      // Pre-fill each column with the closest field name; the user can change it.
      setMapping(
        Object.fromEntries(
          columns
            .map((column) => [
              column.key,
              suggestSourceField(column.label, names),
            ])
            .filter(([, field]) => field),
        ),
      )
    } catch (error) {
      if (seq !== loadSeq.current) return
      const message =
        error instanceof Error
          ? error.message
          : t`Could not read the source fields.`
      setPreview(null)
      setLoadError(message)
      showToast({ message, variant: 'error' })
    } finally {
      if (seq === loadSeq.current) setIsLoading(false)
    }
  }

  // Load the records as soon as a connection and a record type (or file) are chosen.
  const sourceKey = [
    source.type,
    source.connectorId,
    source.entity,
    source.filePath,
    source.sheetName,
  ].join('|')
  useEffect(() => {
    if (method !== 'CONNECTION' || sourceMissing(source)) return
    void loadFields()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, sourceKey])

  const sampleRows = preview?.sampleRows || []
  const previewFields = preview?.fields || []

  const runImport = async () => {
    if (!mappedCount) {
      showToast({
        message: t`Map at least one column to a source field.`,
        variant: 'error',
      })
      return
    }
    setIsImporting(true)
    try {
      const mapped = Object.entries(mapping)
        .filter(([, field]) => field)
        .map(([columnKey, sourceField]) => ({ columnKey, sourceField }))
      const result =
        method === 'UPLOAD' && file
          ? await importUploadedFile(
              tableId,
              { file, mapping: mapped, mode },
              setImportedSoFar,
            )
          : await importDataTableRows(
              tableId,
              { mapping: mapped, mode, source },
              setImportedSoFar,
            )
      const imported = result.imported
      const skipped = result.skipped
      showToast({
        message: skipped
          ? t`Imported ${imported} rows. Skipped ${skipped} with missing required values.`
          : t`Imported ${imported} rows.`,
        variant: 'success',
      })
      await onImported()
    } catch (error) {
      showToast({
        message: error instanceof Error ? error.message : t`Import failed.`,
        variant: 'error',
      })
    } finally {
      setIsImporting(false)
      setImportedSoFar(null)
    }
  }

  const importSteps: SettingsWizardStep[] = [
    {
      description: t`Where the rows come from`,
      guide: {
        description: msg`Choose a file on your computer or a connection to import the rows from.`,
        title: msg`Choose the source`,
      },
      icon: 'tabler:database',
      id: 0,
      label: t`Choose source`,
    },
    {
      description:
        method === 'UPLOAD' ? t`Select the file` : t`Read the records`,
      guide: {
        description:
          method === 'UPLOAD'
            ? msg`Upload an Excel (.xlsx) or CSV file. Its first rows are shown so you can check them.`
            : msg`Load the records from the connection. Its first rows are shown so you can check them.`,
        title:
          method === 'UPLOAD' ? msg`Upload the file` : msg`Load the records`,
      },
      icon: method === 'UPLOAD' ? 'tabler:file-upload' : 'tabler:plug',
      id: 1,
      label: method === 'UPLOAD' ? t`Upload file` : t`Load records`,
    },
    {
      description: t`Match columns and import`,
      guide: {
        description: msg`Match each table column to a field in the source, then add the rows or replace the existing ones.`,
        title: msg`Map and import`,
      },
      icon: 'tabler:columns-3',
      id: 2,
      label: t`Map and import`,
    },
  ]

  const goNext = () => {
    if (step === 1) {
      const missingMessage =
        method === 'CONNECTION' ? sourceMissing(source) : null
      if (missingMessage) {
        setShowErrors(true)
        showToast({ message: i18n._(missingMessage), variant: 'error' })
        return
      }
    }
    setStep((step + 1) as 2 | 3)
  }

  return (
    <SettingsWizardLayout
      activeStep={step - 1}
      headerTitle={t`Import`}
      isBackDisabled={importedSoFar !== null}
      isNextDisabled={step === 2 ? !preview : false}
      isSaving={isImporting}
      saveLabel={t`Import`}
      steps={importSteps}
      hideHeader
      keepBreadcrumb
      onBack={() => setStep(step === 3 ? 2 : 1)}
      onNext={goNext}
      onSave={() => {
        if (preview && mappedCount) void runImport()
      }}
      onStepChange={(index) => setStep((index + 1) as 1 | 2 | 3)}
    >
      {step === 1 ? (
        <>
          <SourcePicker
            allowManual={false}
            showErrors={showErrors && method === 'CONNECTION'}
            showSchedule={false}
            source={source}
            upload={{
              selected: method === 'UPLOAD',
              onSelect: () => switchMethod('UPLOAD'),
            }}
            onChange={changeSource}
          />
        </>
      ) : null}

      {step === 2 ? (
        <>
          {method === 'UPLOAD' ? (
            <div className='mt-4 flex flex-col gap-3'>
              <FileUpload
                accept='.xlsx,.csv'
                heightClassName='h-[170px]'
                isLoading={isLoading}
                loadingText={t`Reading the file…`}
                selectedFileName={file?.name ?? null}
                subtitle={t`Drag and drop the file here, or click to browse.`}
                title={t`Upload Excel or CSV`}
                footerAction={
                  <button
                    className='inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-13 font-medium text-primary-11 transition-colors hover:bg-primary-3 active:scale-[0.97]'
                    title={t`A blank Excel file with this table's column names. Fill it in and upload it here.`}
                    type='button'
                    onClick={() => void downloadTemplate(columns, tableName)}
                  >
                    <Icon className='size-4' name='lucide:download' />
                    {t`Download template`}
                  </button>
                }
                helperText={
                  lineItemColumns(columns).length
                    ? hasUnique
                      ? t`Excel (.xlsx) or CSV, up to 500 MB. The first row must be the column names. Line items go on their own sheet, linked by the Unique column.`
                      : t`Excel (.xlsx) or CSV, up to 500 MB. The first row must be the column names. To import line items, turn on Unique for a column first.`
                    : t`Excel (.xlsx) or CSV, up to 500 MB. The first row must be the column names.`
                }
                onFiles={(files) => {
                  const next = files?.[0] ?? null
                  setFile(next)
                  setPreview(null)
                  setMapping({})
                  if (next) void loadFields(next)
                }}
              />
            </div>
          ) : (
            <>
              <div className='mt-4 flex flex-wrap items-center justify-between gap-2'>
                <p className='text-12 text-gray-11'>
                  {isLoading
                    ? t`Loading records from the connection…`
                    : loadError
                      ? ''
                      : preview
                        ? hasMore
                          ? t`The first ${rowCount} records are shown. Import adds them all.`
                          : t`${rowCount} records loaded from the connection.`
                        : t`Choose a connection and records to load them.`}
                </p>
                <Button
                  color='gray'
                  icon='lucide:refresh-cw'
                  label={preview ? t`Reload records` : t`Load records`}
                  loading={isLoading}
                  variant='outline'
                  onClick={() => void loadFields()}
                />
              </div>
            </>
          )}

          {loadError && !isLoading ? (
            <div className='mt-3 flex items-start gap-2 rounded-lg border border-red-4 bg-red-2 p-3 text-12 text-red-11'>
              <Icon
                className='mt-0.5 size-4 shrink-0'
                name='lucide:triangle-alert'
              />
              <span>{loadError}</span>
            </div>
          ) : null}
        </>
      ) : null}

      {step === 2 && preview && sampleRows.length ? (
        <div className='mt-4 flex flex-col gap-2'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-13 font-semibold text-gray-12'>{t`Preview`}</p>
            <p className='text-12 text-gray-11'>
              {t`First ${sampleRows.length} records · ${previewFields.length} fields (scroll sideways to see all)`}
            </p>
          </div>
          <div className='overflow-x-auto rounded-xl border border-gray-4 text-12'>
            <div className='flex min-w-max border-b border-gray-3 bg-gray-2 font-medium text-gray-11'>
              {previewFields.map((field) => (
                <span
                  className='w-44 shrink-0 truncate px-3 py-2'
                  key={field.name}
                  title={field.name}
                >
                  {field.name}
                </span>
              ))}
            </div>
            {sampleRows.map((row, index) => (
              <div
                className='flex min-w-max border-b border-gray-3 text-gray-12 last:border-b-0'
                key={index}
              >
                {previewFields.map((field) => (
                  <span
                    className='w-44 shrink-0 truncate px-3 py-2'
                    key={field.name}
                    title={row[field.name] ?? ''}
                  >
                    {row[field.name] || '-'}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {step === 3 && preview ? (
        <div className='mt-4 flex flex-col gap-3'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <p className='text-13 font-semibold text-gray-12'>
              {t`Map columns`}
            </p>
            <p className='text-12 text-gray-11'>
              {hasMore
                ? t`More than ${rowCount} rows found`
                : t`${rowCount} rows found`}
            </p>
          </div>
          <div className='overflow-hidden rounded-xl border border-gray-4'>
            <div className='grid grid-cols-[1fr_24px_1fr] items-center gap-3 border-b border-gray-3 bg-gray-2 px-4 py-2 text-12 font-medium text-gray-11'>
              <span>{t`Table column`}</span>
              <span />
              <span>{t`Source field`}</span>
            </div>
            {columns.map((column) => (
              <div
                className='grid grid-cols-[1fr_24px_1fr] items-center gap-3 border-b border-gray-3 px-4 py-2 last:border-b-0'
                key={column.key}
              >
                <span className='truncate text-13 text-gray-12'>
                  {column.label}
                  {column.required ? (
                    <span className='text-red-11'> *</span>
                  ) : null}
                </span>
                <Icon className='size-4 text-gray-9' name='lucide:arrow-left' />
                {lineSheetOf(column) ? (
                  <span className='truncate text-12 text-gray-11'>
                    {linkedText(column)}
                  </span>
                ) : (
                  <InputSelect
                    options={fieldOptions}
                    placeholder={t`Don't import`}
                    clearable
                    searchable
                    value={
                      fieldOptions.find(
                        (option) => option.id === mapping[column.key],
                      ) || null
                    }
                    onChange={(option) =>
                      setMapping((current) => ({
                        ...current,
                        [column.key]: option ? String(option.id) : '',
                      }))
                    }
                  />
                )}
              </div>
            ))}
          </div>

          <div className='flex flex-wrap gap-3'>
            {(
              [
                {
                  description: keyNames
                    ? t`Keep existing rows. A record with the same ${keyNames} updates that row; others are added.`
                    : t`Keep existing rows and add the imported ones.`,
                  id: 'APPEND',
                  label: t`Add to existing rows`,
                },
                {
                  description: t`Delete all rows first, then import.`,
                  id: 'REPLACE',
                  label: t`Replace all rows`,
                },
              ] as const
            ).map((option) => {
              const disabled = option.id === 'REPLACE' && !canReplace
              return (
                <button
                  aria-pressed={mode === option.id}
                  disabled={disabled}
                  key={option.id}
                  type='button'
                  className={cn(
                    'flex min-w-56 flex-1 flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all',
                    disabled
                      ? 'cursor-not-allowed opacity-50'
                      : 'hover:border-primary-7 active:scale-[0.99]',
                    mode === option.id
                      ? 'border-primary-9 ring-2 ring-primary-4'
                      : 'border-gray-4',
                  )}
                  onClick={() => setMode(option.id)}
                >
                  <span className='text-13 font-semibold text-gray-12'>
                    {option.label}
                  </span>
                  <span className='text-12 text-gray-11'>
                    {option.description}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      {importedSoFar !== null ? (
        <p
          className='mt-4 text-right text-12 text-gray-11'
          role='status'
        >{t`Importing: ${soFar} rows so far. You can close this; the import goes on.`}</p>
      ) : null}
    </SettingsWizardLayout>
  )
}

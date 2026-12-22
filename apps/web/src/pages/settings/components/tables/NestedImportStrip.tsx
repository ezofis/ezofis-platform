import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import type { DataTableColumn, DataTableRowValue } from '@/api/v6/dataTables'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import cn from '@/utils/cn'
import { exportRowsFile, type ImportMode, readRowsFile } from './tableRowsFile'

type Values = Record<string, DataTableRowValue>

/** Choosing a file to import into the pop-up's lines: get the template, pick the file, then say what it does. */
export default function NestedImportStrip({
  columns,
  dropdownZIndex,
  name,
  rowCount,
  onClose,
  onImport,
}: {
  columns: DataTableColumn[]
  dropdownZIndex: number
  /** The table's name, for the template's file name. */
  name: string
  rowCount: number
  onClose: () => void
  onImport: (rows: Values[], mode: ImportMode, matchKey: string) => void
}) {
  const { t } = useLingui()
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<null | { name: string; rows: Values[] }>(
    null,
  )
  const [mode, setMode] = useState<ImportMode>('APPEND')
  // Why the chosen file cannot be imported: information on what to fix, or an error when it cannot be read.
  const [notice, setNotice] = useState<null | {
    text: string
    variant: 'primary' | 'red'
  }>(null)
  const matchable = columns.filter((column) => column.type !== 'TABLE')
  const [matchKey, setMatchKey] = useState(
    () => (matchable.find((column) => column.isKey) ?? matchable[0])?.key ?? '',
  )

  const matchOptions = matchable.map(({ key, label }) => ({
    id: key,
    name: label,
  }))

  const read = async (picked: File) => {
    const pickedName = picked.name
    setFile(null)
    setNotice(null)
    try {
      const { hasLines, rows } = await readRowsFile(picked, columns)
      if (rows.length) setFile({ name: pickedName, rows })
      else
        setNotice({
          text: hasLines
            ? t`No column names in ${pickedName} match this table. Use the column names in the template.`
            : t`${pickedName} has no rows. Fill in the template and choose it again.`,
          variant: 'primary',
        })
    } catch {
      setNotice({
        text: t`${pickedName} could not be read. Choose an Excel or CSV file.`,
        variant: 'red',
      })
    }
  }

  const found = file?.rows.length ?? 0
  const matchLabel =
    matchOptions.find((option) => option.id === matchKey)?.name ?? ''
  const removesRows = mode === 'REPLACE' && rowCount > 0
  // Each way of importing says what it will do, before it is done.
  const modes: {
    description: string
    icon: string
    id: ImportMode
    name: string
  }[] = [
    {
      description: t`Keeps the current rows`,
      icon: 'lucide:list-plus',
      id: 'APPEND',
      name: t`Add rows`,
    },
    {
      description: rowCount
        ? t`Current rows removed: ${rowCount}`
        : t`The table is empty now`,
      icon: 'lucide:replace',
      id: 'REPLACE',
      name: t`Replace all`,
    },
    {
      description: t`Same ${matchLabel} is updated, others added`,
      icon: 'lucide:refresh-cw',
      id: 'UPDATE',
      name: t`Update matching`,
    },
  ]

  return (
    <div
      className='flex shrink-0 flex-col gap-3 rounded-xl border border-gray-4 bg-surface p-3'
      data-testid='nested-import'
    >
      <input
        accept='.csv,.xlsx,.xls'
        className='hidden'
        data-testid='nested-import-file'
        ref={fileRef}
        type='file'
        onChange={(event) => {
          const picked = event.target.files?.[0]
          // The same file can be picked again.
          event.target.value = ''
          if (picked) void read(picked)
        }}
      />
      <div className='flex flex-wrap items-center gap-3'>
        <div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-2 text-primary-11'>
          <Icon
            className='size-5'
            name={file ? 'lucide:file-spreadsheet' : 'lucide:file-up'}
          />
        </div>
        <div className='mr-auto min-w-0'>
          <p className='truncate text-13 font-medium text-gray-12'>
            {file ? file.name : t`Import from Excel or CSV`}
          </p>
          <p className='text-12 text-gray-11'>
            {file
              ? t`Rows found: ${found}`
              : t`The first line holds the column names.`}
          </p>
        </div>
        <div className='flex items-center gap-2'>
          {file ? null : (
            <Button
              color='gray'
              icon='lucide:file-down'
              label={t`Download template`}
              size='sm'
              variant='ghost'
              onClick={() =>
                void exportRowsFile(columns, [], `${name} template`)
              }
            />
          )}
          <Button
            color='gray'
            icon={file ? 'lucide:refresh-cw' : 'lucide:file-up'}
            label={file ? t`Change file` : t`Choose file`}
            size='sm'
            variant={file ? 'ghost' : 'outline'}
            onClick={() => fileRef.current?.click()}
          />
          <IconButton
            ariaLabel={t`Cancel import`}
            color='gray'
            icon='lucide:x'
            size='sm'
            variant='ghost'
            onClick={onClose}
          />
        </div>
      </div>
      {notice ? <Alert text={notice.text} variant={notice.variant} /> : null}
      {file ? (
        <div className='flex flex-col gap-3 border-t border-gray-4 pt-3'>
          <div className='grid gap-2 sm:grid-cols-3'>
            {modes.map((option) => {
              const selected = option.id === mode
              const warns = option.id === 'REPLACE' && removesRows
              return (
                <Button
                  aria-pressed={selected}
                  color='gray'
                  key={option.id}
                  variant='outline'
                  className={cn(
                    'h-auto items-start justify-start gap-2.5 p-3 text-left whitespace-normal',
                    selected && 'border-primary-9 bg-primary-2',
                  )}
                  onClick={() => setMode(option.id)}
                >
                  <Icon
                    name={option.icon}
                    className={cn(
                      'mt-0.5 size-4 shrink-0',
                      selected ? 'text-primary-11' : 'text-gray-11',
                    )}
                  />
                  <span className='min-w-0'>
                    <span className='block text-13 font-medium text-gray-12'>
                      {option.name}
                    </span>
                    <span
                      className={cn(
                        'block text-12 font-normal',
                        warns ? 'text-red-11' : 'text-gray-11',
                      )}
                    >
                      {option.description}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
          <div className='flex flex-wrap items-center justify-end gap-3'>
            {mode === 'UPDATE' ? (
              <div className='flex items-center gap-2'>
                <span className='text-13 text-gray-11'>{t`Match on`}</span>
                <div className='w-44'>
                  <InputSelect
                    dropdownZIndex={dropdownZIndex}
                    options={matchOptions}
                    value={
                      matchOptions.find((option) => option.id === matchKey) ??
                      null
                    }
                    onChange={(option) =>
                      option && setMatchKey(String(option.id))
                    }
                  />
                </div>
              </div>
            ) : null}
            <Button
              icon='lucide:check'
              label={found === 1 ? t`Import 1 row` : t`Import ${found} rows`}
              onClick={() => onImport(file.rows, mode, matchKey)}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}

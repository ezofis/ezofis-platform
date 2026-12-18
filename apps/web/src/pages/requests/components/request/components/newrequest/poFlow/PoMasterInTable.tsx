import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import type { DataTableImportMode } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import { importPoWorkbook } from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable'
import { downloadPoMasterTemplate } from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTemplate'

interface Props {
  tableId: string
  onClose: () => void
}

/** PO Setup of a workflow that keeps its PO master in a table: imports a PO file into it, or opens Tables. */
export default function PoMasterInTable({ tableId, onClose }: Props) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [importing, setImporting] = useState<DataTableImportMode | null>(null)

  const fileName = file?.name ?? ''

  const runImport = async (mode: DataTableImportMode) => {
    if (!file || importing) return
    setImporting(mode)
    try {
      const count = await importPoWorkbook(tableId, file, mode)
      await queryClient.invalidateQueries({ queryKey: ['data-tables'] })
      showToast({
        message: t`${count} purchase orders imported.`,
        variant: 'success',
      })
      onClose()
    } catch (error) {
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not import the file.`,
        variant: 'error',
      })
      setImporting(null)
    }
  }

  return (
    <div
      className='flex h-full w-full flex-1 flex-col items-center justify-center gap-4 bg-surface-muted p-6 text-center'
      data-testid='po-master-in-table'
    >
      <div className='flex size-10 items-center justify-center rounded-lg bg-accent-soft'>
        <Icon className='size-5 text-primary-9' name='lucide:table-2' />
      </div>
      <div className='max-w-md space-y-1.5'>
        <h1 className='text-16 font-semibold text-gray-13'>
          {t`Purchase orders are kept in a table`}
        </h1>
        <p className='text-13 text-gray-11'>
          {file
            ? t`Import ${fileName}: add its purchase orders to the table, or replace everything in it?`
            : t`Import an Excel file with the purchase orders on the first sheet and their lines on the second, or open the table to add them by hand.`}
        </p>
      </div>
      <input
        accept='.xlsx,.xls'
        aria-label={t`PO file`}
        className='hidden'
        ref={fileInput}
        type='file'
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null)
          e.target.value = ''
        }}
      />
      {file ? (
        <div className='flex flex-wrap justify-center gap-2'>
          <Button
            color='gray'
            disabled={!!importing}
            label={t`Back`}
            variant='ghost'
            onClick={() => setFile(null)}
          />
          <Button
            color='gray'
            disabled={!!importing}
            label={t`Replace all rows`}
            loading={importing === 'REPLACE'}
            variant='outline'
            onClick={() => void runImport('REPLACE')}
          />
          <Button
            disabled={!!importing}
            label={t`Add to the table`}
            loading={importing === 'APPEND'}
            onClick={() => void runImport('APPEND')}
          />
        </div>
      ) : (
        <div className='flex flex-wrap justify-center gap-2'>
          <Button
            color='gray'
            label={t`Close`}
            variant='ghost'
            onClick={onClose}
          />
          <Button
            color='gray'
            label={t`Download template`}
            variant='outline'
            onClick={downloadPoMasterTemplate}
          />
          <Button
            color='gray'
            label={t`Open Tables`}
            variant='outline'
            onClick={() => {
              onClose()
              void navigate({ to: '/tables' })
            }}
          />
          <Button
            label={t`Import PO file`}
            onClick={() => fileInput.current?.click()}
          />
        </div>
      )}
    </div>
  )
}

import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import { downloadPoMasterTemplate } from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTemplate'
import { isNameTaken } from '@/pages/settings/components/tables/tableNames'
import cn from '@/utils/cn'

interface Props {
  opened: boolean
  /** The active tables, when a new one is about to be made: a taken name is asked for again. */
  tables: { id: string; name: string }[]
  onClose: () => void
  /** Saves the file's purchase orders. Resolves to an error text, or '' when done. */
  onImport: (file: File, newName?: string) => Promise<string>
}

/** The name the new PO table gets unless it is taken. */
const PO_TABLE_NAME = 'PO Master'

const isExcel = (file: File) => /\.(xlsx|xls)$/i.test(file.name)

const Step = ({
  children,
  number,
  title,
}: {
  children: ReactNode
  number: number
  title: string
}) => (
  <section className='space-y-2'>
    <h3 className='flex items-center gap-2 text-13 font-semibold text-gray-13'>
      <span className='flex size-5 shrink-0 items-center justify-center rounded-full bg-primary-3 text-12 text-primary-11'>
        {number}
      </span>
      {title}
    </h3>
    <div className='pl-7'>{children}</div>
  </section>
)

/** Collects the PO file over the upload page, so the person can carry on with their invoice straight after. */
export default function PoImportModal({
  opened,
  tables,
  onClose,
  onImport,
}: Props) {
  const { t } = useLingui()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState('')
  const [isImporting, setIsImporting] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)

  const [newName, setNewName] = useState('')
  // Not asked while importing: the table being made would count as taking the name.
  const needsName = !isImporting && isNameTaken(tables, PO_TABLE_NAME)
  const nameTaken = needsName && isNameTaken(tables, newName)
  const isNameReady = !needsName || (Boolean(newName.trim()) && !nameTaken)
  const first = needsName ? 2 : 1

  const close = () => {
    if (isImporting) return
    setFile(null)
    setNewName('')
    setError('')
    onClose()
  }

  const pick = (picked: File | undefined) => {
    if (!picked || isImporting) return
    if (!isExcel(picked)) {
      setError(t`Choose an Excel file (.xlsx or .xls).`)
      return
    }
    setError('')
    setFile(picked)
  }

  const submit = async () => {
    if (!file || !isNameReady || isImporting) return
    setIsImporting(true)
    setError('')
    const failed = await onImport(file, needsName ? newName.trim() : undefined)
    setIsImporting(false)
    if (failed) {
      setError(failed)
      return
    }
    setFile(null)
    setNewName('')
    onClose()
  }

  return (
    <Modal
      closeOnInteractOutside={!isImporting}
      opened={opened}
      width={520}
      onClose={close}
    >
      <header className='flex items-start gap-3 border-b border-gray-3 px-5 py-4'>
        <div className='flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-3'>
          <Icon className='size-5 text-primary-10' name='lucide:table-2' />
        </div>
        <div className='min-w-0 flex-1'>
          <h2 className='text-16 font-semibold text-gray-13'>
            {t`Add your purchase orders`}
          </h2>
          <p className='text-13 text-gray-11'>
            {t`Your invoices are matched against these.`}
          </p>
        </div>
        <IconButton
          ariaLabel={t`Close`}
          color='gray'
          disabled={isImporting}
          icon='lucide:x'
          size='sm'
          variant='ghost'
          onClick={close}
        />
      </header>

      <div className='space-y-5 px-5 py-4'>
        {needsName && (
          <Step number={1} title={t`Name your table`}>
            <p className='mb-2 text-13 text-gray-11'>
              {t`A table named "PO Master" already exists. Enter a different name.`}
            </p>
            <InputText
              error={nameTaken ? t`A table with this name already exists.` : ''}
              placeholder={t`Table Name`}
              value={newName}
              onChange={setNewName}
            />
          </Step>
        )}

        <Step number={first} title={t`Prepare your file`}>
          <p className='text-13 text-gray-11'>
            {t`An Excel file with one purchase order per row on the first sheet, and order lines on the second. PO Number is required.`}
          </p>
          <div className='mt-2'>
            <Button
              color='gray'
              disabled={isImporting}
              icon='lucide:download'
              label={t`Download template`}
              variant='outline'
              onClick={downloadPoMasterTemplate}
            />
          </div>
        </Step>

        <Step number={first + 1} title={t`Upload it`}>
          <button
            disabled={isImporting}
            type='button'
            className={cn(
              'flex min-h-28 w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed border-primary-4 px-4 py-4 text-center transition-colors hover:bg-primary-2 active:bg-primary-3 disabled:cursor-not-allowed disabled:opacity-60',
              isDragOver && 'bg-primary-2',
              file && 'border-solid bg-primary-2',
            )}
            onClick={() => input.current?.click()}
            onDragLeave={() => setIsDragOver(false)}
            onDragOver={(e) => {
              e.preventDefault()
              setIsDragOver(true)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setIsDragOver(false)
              pick(e.dataTransfer.files[0])
            }}
          >
            <Icon
              className='size-6 text-primary-9'
              name={file ? 'lucide:file-spreadsheet' : 'tabler:cloud-upload'}
            />
            <span className='w-full truncate text-13 font-medium text-gray-13'>
              {file ? file.name : t`Drop your PO file here, or browse`}
            </span>
            <span className='text-12 text-gray-10'>
              {file ? t`Click to choose another file` : t`.xlsx or .xls`}
            </span>
          </button>
          <input
            accept='.xlsx,.xls'
            aria-label={t`PO file`}
            className='hidden'
            ref={input}
            type='file'
            onChange={(e) => {
              pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {error && (
            <p
              className='mt-2 flex items-start gap-1.5 text-13 text-red-11'
              role='alert'
            >
              <Icon
                className='mt-0.5 size-4 shrink-0'
                name='lucide:alert-circle'
              />
              {error}
            </p>
          )}
        </Step>
      </div>

      <footer className='flex flex-wrap items-center justify-end gap-2 border-t border-gray-3 px-5 py-3'>
        {isImporting && (
          <p className='mr-auto text-12 text-gray-10' role='status'>
            {t`Importing. This can take a moment.`}
          </p>
        )}
        <Button
          color='gray'
          disabled={isImporting}
          label={t`Cancel`}
          variant='outline'
          onClick={close}
        />
        <Button
          disabled={!file || !isNameReady}
          label={t`Import and continue`}
          loading={isImporting}
          onClick={() => void submit()}
        />
      </footer>
    </Modal>
  )
}

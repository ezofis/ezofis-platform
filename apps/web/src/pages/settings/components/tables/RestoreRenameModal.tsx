import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import { isNameTaken } from './tableNames'

interface Props {
  isSaving: boolean
  /** The deleted table's name, which another table now has. */
  name: string
  tables: { id: string; name: string }[]
  onCancel: () => void
  onRestore: (name: string) => void
}

/** Collects a new name before a deleted table comes back. */
export default function RestoreRenameModal({
  isSaving,
  name,
  tables,
  onCancel,
  onRestore,
}: Props) {
  const { t } = useLingui()
  const [newName, setNewName] = useState('')
  const taken = isNameTaken(tables, newName)
  const canRestore = Boolean(newName.trim()) && !taken && !isSaving

  return (
    <Modal width={420} opened onClose={onCancel}>
      <div className='space-y-4 p-5'>
        <div className='space-y-1'>
          <h2 className='text-15 font-semibold text-gray-13'>
            {t`Choose a new name`}
          </h2>
          <p className='text-13 break-words text-gray-11'>
            {t`A table named "${name}" already exists. Give this one a different name to restore it.`}
          </p>
        </div>
        <InputText
          error={taken ? t`A table with this name already exists.` : ''}
          label={t`Table Name`}
          value={newName}
          required
          onChange={setNewName}
        />
        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            disabled={isSaving}
            label={t`Cancel`}
            variant='outline'
            onClick={onCancel}
          />
          <Button
            disabled={!canRestore}
            label={t`Restore`}
            loading={isSaving}
            onClick={() => onRestore(newName.trim())}
          />
        </div>
      </div>
    </Modal>
  )
}

import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import Tooltip from '@/components/base/Tooltip'
import {
  getFileIcon,
  getFileIconClasses,
} from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import cn from '@/utils/cn'
import { formatUtcToLocalDateTime } from '@/utils/utcDate'
import type { DocumentVersion } from '../utils/versionFamily'

type Props = {
  /** The version shown in the other viewer (can't be picked here too). */
  otherId: string
  value: DocumentVersion | null
  versions: DocumentVersion[]
  onChange: (id: string) => void
}

/**
 * Viewer title: file icon + name. The pencil turns it into a version dropdown; picking one
 * loads only this viewer's file.
 */
export function VersionPicker({ otherId, value, versions, onChange }: Props) {
  const { t } = useLingui()
  const [editing, setEditing] = useState(false)
  const fileName = value?.fileName ?? ''
  const ext = (fileName.split('.').pop() || '').toLowerCase()

  if (editing) {
    const options = [...versions].reverse().map((version) => ({
      description: formatUtcToLocalDateTime(version.createdAtUtc, ''),
      disabled: version.id === otherId,
      id: version.id,
      name: version.fileName,
    }))
    return (
      <div className='min-w-0 flex-1'>
        <InputSelect
          options={options}
          placeholder={t`Select version`}
          value={options.find((option) => option.id === value?.id) ?? null}
          autoOpen
          onChange={(option) => {
            setEditing(false)
            if (option && option.id !== value?.id) onChange(String(option.id))
          }}
          onDropdownClose={() => setEditing(false)}
        />
      </div>
    )
  }

  return (
    <div className='group/picker flex min-w-0 flex-1 items-center gap-2'>
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md',
          getFileIconClasses(ext).wrap,
        )}
      >
        <Icon className='size-4' name={getFileIcon(fileName)} />
      </span>
      <span
        className='min-w-0 truncate text-[14px] font-semibold text-gray-12'
        title={fileName}
      >
        {fileName || '…'}
      </span>
      <Tooltip content={t`Change version`} position='bottom'>
        <button
          aria-label={t`Change version`}
          className='inline-flex size-7 shrink-0 items-center justify-center rounded-md text-gray-10 transition-all hover:bg-gray-2 hover:text-primary-11 active:scale-95'
          disabled={versions.length < 2}
          type='button'
          onClick={() => setEditing(true)}
        >
          <Icon className='size-3.5' name='lucide:pencil' />
        </button>
      </Tooltip>
    </div>
  )
}

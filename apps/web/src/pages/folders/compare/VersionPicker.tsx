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
 * Viewer title: file icon + name with a chevron; clicking opens the version dropdown; picking one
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
    <div className='flex min-w-0 flex-1 items-center gap-2'>
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-md',
          getFileIconClasses(ext).wrap,
        )}
      >
        <Icon className='size-4' name={getFileIcon(fileName)} />
      </span>
      <Tooltip content={t`Change version`} position='bottom'>
        <button
          aria-label={t`Change version`}
          className='group/picker -mx-1.5 inline-flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 text-gray-12 transition-all hover:bg-gray-2 hover:text-primary-11 active:scale-[0.98] disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-gray-12'
          disabled={versions.length < 2}
          title={fileName}
          type='button'
          onClick={() => setEditing(true)}
        >
          <span className='min-w-0 truncate text-[14px] font-semibold'>
            {fileName || '…'}
          </span>
          <Icon
            className='size-4 shrink-0 text-gray-10 transition-transform group-hover/picker:translate-y-0.5 group-hover/picker:text-primary-11'
            name='lucide:chevron-down'
          />
        </button>
      </Tooltip>
    </div>
  )
}

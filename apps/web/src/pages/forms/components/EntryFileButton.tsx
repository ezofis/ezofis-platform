import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { axiosV6 } from '@/api/axios'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'

export type EntryFile = {
  fileName: string
  itemId: string
  repositoryId: string
}

/** The stored file in an entry's file field, or null for any other value. */
export const entryFileOf = (value: unknown): EntryFile | null => {
  let raw = value
  if (typeof raw === 'string' && raw.trim().startsWith('{')) {
    try {
      raw = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const { fileName, itemId, repositoryId } = raw as Record<string, unknown>
  return fileName && itemId && repositoryId
    ? {
        fileName: String(fileName),
        itemId: String(itemId),
        repositoryId: String(repositoryId),
      }
    : null
}

/** Opens the file from its folder in a new tab (the folder's own access rules apply). */
const EntryFileButton = ({ file }: { file: EntryFile }) => {
  const { t } = useLingui()
  const [busy, setBusy] = useState(false)

  const open = async () => {
    // Opened before the download, or the browser blocks it as a pop-up.
    const tab = globalThis.open('', '_blank')
    if (!tab) {
      showToast({
        message: t`Your browser blocked the new tab. Allow pop-ups for this site and try again.`,
        variant: 'error',
      })
      return
    }
    setBusy(true)
    try {
      const { data } = await axiosV6.get<Blob>(
        `/repositories/${encodeURIComponent(file.repositoryId)}/items/${encodeURIComponent(file.itemId)}/file`,
        { params: { disposition: 'inline' }, responseType: 'blob' },
      )
      const url = URL.createObjectURL(data)
      tab.location.href = url
      globalThis.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch {
      tab.close()
      showToast({
        message: t`The file could not be opened. You may not have access to its folder.`,
        variant: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      className='inline-flex max-w-full items-center gap-1.5 text-13 font-medium text-primary-11 hover:underline disabled:opacity-60'
      disabled={busy}
      title={file.fileName}
      type='button'
      onClick={(event) => {
        event.stopPropagation()
        void open()
      }}
    >
      <Icon className='size-3.5 shrink-0' name='lucide:paperclip' />
      <span className='truncate'>{file.fileName}</span>
    </button>
  )
}

export default EntryFileButton

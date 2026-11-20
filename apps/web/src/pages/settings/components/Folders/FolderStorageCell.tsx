import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import { startStorageSwitch } from '@/api/storageSwitch'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import useStorageMoveStore, {
  isMoveFinished,
} from '@/stores/useStorageMoveStore'
import { providerName } from './StorageSwitchProgress'

type Props = {
  folderName: string
  /** Storage label from the folder list ("Default", "OneDrive", ...). */
  label: string
  repositoryId: string
}

/**
 * Storage cell of the Folder Configuration list. While a storage move runs for the folder it shows
 * "Moving to OneDrive · 12 of 40 files" with a progress bar, and a failed state with Retry when files were not moved.
 * The progress comes from the same store the topbar storage-move pill polls, so there is no extra polling here.
 */
export default function FolderStorageCell({
  folderName,
  label,
  repositoryId,
}: Props) {
  const { t } = useLingui()
  const move = useStorageMoveStore((state) =>
    state.moves.find((item) => item.repositoryId === repositoryId),
  )
  const [retrying, setRetrying] = useState(false)

  const badge = (
    <span className='inline-flex items-center rounded-[10px] border border-[var(--border-default)] bg-surface px-3 py-1 font-medium text-[var(--gray-13)]'>
      {label === 'Default' ? t`Default` : label}
    </span>
  )

  if (!move || move.status?.status === 'Completed') return badge

  const status = move.status
  const target = status ? providerName(status.toProviderCode) : ''
  const isMove = move.mode === 'move'

  if (!isMoveFinished(move)) {
    const handled = status ? status.doneFiles + status.failedFiles : 0
    const total = status?.totalFiles ?? 0
    const percent = total > 0 ? Math.round((handled / total) * 100) : 0
    const text = !status
      ? isMove
        ? t`Starting move...`
        : t`Starting delete...`
      : total === 0 || status.status === 'Queued'
        ? isMove
          ? t`Moving to ${target}...`
          : t`Deleting old files...`
        : isMove
          ? t`Moving to ${target} · ${handled} of ${total} files`
          : t`Deleting old files · ${handled} of ${total}`
    return (
      <div aria-live='polite' className='flex w-full max-w-56 flex-col gap-1'>
        <span className='flex items-center gap-1.5 text-xs font-medium text-[var(--primary-11)]'>
          <Icon
            className='size-3.5 shrink-0 animate-spin'
            name='lucide:loader-circle'
          />
          <span className='truncate' title={text}>
            {text}
          </span>
        </span>
        <div className='h-1 overflow-hidden rounded-full bg-[var(--gray-3)]'>
          <div
            className='h-full rounded-full bg-[var(--primary-9)] transition-all'
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>
    )
  }

  // Finished with errors, or the job stopped.
  const failedText = !status
    ? t`Storage move stopped`
    : status.status === 'CompletedWithErrors'
      ? isMove
        ? t`${status.failedFiles} of ${status.totalFiles} files not moved`
        : t`${status.failedFiles} of ${status.totalFiles} files not deleted`
      : isMove
        ? t`Move to ${target} failed`
        : t`Deleting old files failed`

  const retry = async () => {
    if (!status) return
    setRetrying(true)
    const { error } = await startStorageSwitch(repositoryId, {
      mode: 'move',
      storageProviderCode: status.toProviderCode,
    })
    setRetrying(false)
    if (error) {
      showToast({ message: error, variant: 'error' })
      return
    }
    useStorageMoveStore
      .getState()
      .track({ folderName, mode: 'move', repositoryId })
  }

  return (
    <div className='flex w-full max-w-56 flex-col items-start gap-1'>
      {badge}
      <span
        className='flex items-center gap-1 text-xs text-[var(--red-11)]'
        title={status?.lastError || failedText}
      >
        <Icon className='size-3.5 shrink-0' name='lucide:circle-alert' />
        <span className='truncate'>{failedText}</span>
        {isMove && status ? (
          <button
            className='ml-1 shrink-0 font-semibold underline hover:text-[var(--red-12)] disabled:opacity-50'
            disabled={retrying}
            type='button'
            onClick={() => void retry()}
          >
            {retrying ? t`Retrying...` : t`Retry`}
          </button>
        ) : null}
      </span>
    </div>
  )
}

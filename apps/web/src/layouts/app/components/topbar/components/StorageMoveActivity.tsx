import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import { getStorageSwitch } from '@/api/storageSwitch'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import { providerName } from '@/pages/settings/components/Folders/StorageSwitchProgress'
import useStorageMoveStore, {
  isMoveFinished,
  type TrackedStorageMove,
} from '@/stores/useStorageMoveStore'
import cn from '@/utils/cn'

/** How often running moves are checked. */
const POLL_MS = 4000

/**
 * Topbar pill for folder storage moves running in the background ("Moving 12 of 30 files..."), next to the export
 * pill. Opens a list of the folders with their progress; hidden when nothing is moving or recently finished.
 */
const StorageMoveActivity = () => {
  const { t } = useLingui()
  const moves = useStorageMoveStore((state) => state.moves)
  const update = useStorageMoveStore((state) => state.update)
  const remove = useStorageMoveStore((state) => state.remove)
  const clearFinished = useStorageMoveStore((state) => state.clearFinished)
  const [opened, setOpened] = useState(false)

  const pendingIds = moves
    .filter((move) => !isMoveFinished(move))
    .map((move) => move.repositoryId)
    .join(',')

  useEffect(() => {
    if (!pendingIds) return
    let stopped = false
    const poll = async () => {
      for (const repositoryId of pendingIds.split(',')) {
        const { data, error } = await getStorageSwitch(repositoryId)
        if (stopped) return
        if (error) continue // try again next round
        if (data) update(repositoryId, data)
        else remove(repositoryId) // the folder has no switch (deleted folder, other tenant)
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), POLL_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [pendingIds, remove, update])

  if (moves.length === 0) return null

  const active = moves.filter((move) => !isMoveFinished(move))
  const withErrors = moves.filter((move) =>
    ['CompletedWithErrors', 'Failed'].includes(move.status?.status ?? ''),
  ).length

  const label = (() => {
    if (active.length === 1) {
      const status = active[0].status
      const verb =
        active[0].mode === 'replace' ? t`Deleting old files` : t`Moving`
      return status && status.totalFiles > 0
        ? t`${verb} ${status.doneFiles + status.failedFiles} of ${status.totalFiles} files...`
        : t`${verb} files...`
    }
    if (active.length > 1) return t`Moving files in ${active.length} folders...`
    if (withErrors > 0) return t`Storage move finished with errors`
    return t`Storage move complete`
  })()

  const pill = (
    <button
      aria-live='polite'
      type='button'
      className={cn(
        'mr-2 flex h-8 items-center gap-2 rounded-full border px-3 text-xs font-medium transition-colors',
        active.length > 0
          ? 'border-primary-6 bg-primary-2 text-primary-11 hover:bg-primary-3'
          : withErrors > 0
            ? 'border-red-6 bg-red-2 text-red-11 hover:bg-red-3'
            : 'border-green-6 bg-green-2 text-green-11 hover:bg-green-3',
      )}
    >
      <Icon
        className={cn('size-4', active.length > 0 && 'animate-spin')}
        name={
          active.length > 0
            ? 'lucide:loader-circle'
            : withErrors > 0
              ? 'lucide:circle-alert'
              : 'lucide:circle-check'
        }
      />
      <span className='whitespace-nowrap'>{label}</span>
    </button>
  )

  const describe = (move: TrackedStorageMove) => {
    const status = move.status
    if (!status) return t`Starting...`
    const target = providerName(status.toProviderCode)
    const handled = status.doneFiles + status.failedFiles
    switch (status.status) {
      case 'Queued':
        return t`Waiting to start...`
      case 'Running':
        return move.mode === 'replace'
          ? t`Deleting old files: ${handled} of ${status.totalFiles}`
          : t`To ${target}: ${handled} of ${status.totalFiles} files`
      case 'Completed':
        return move.mode === 'replace'
          ? t`Old files deleted. Now on ${target}`
          : t`All ${status.doneFiles} files moved to ${target}`
      case 'CompletedWithErrors':
        return t`${status.doneFiles} done, ${status.failedFiles} not moved. Retry in the folder's Storage settings.`
      default:
        return status.lastError || t`The storage move stopped`
    }
  }

  return (
    <Popover
      opened={opened}
      position='bottom-end'
      target={<div onClick={() => setOpened((value) => !value)}>{pill}</div>}
      width={340}
      onChange={setOpened}
    >
      <div className='flex items-center justify-between border-b border-gray-3 px-3 py-2'>
        <span className='text-sm font-semibold text-gray-12'>{t`Storage moves`}</span>
        {moves.some(isMoveFinished) ? (
          <button
            className='text-xs text-gray-11 hover:text-gray-12'
            type='button'
            onClick={clearFinished}
          >
            {t`Clear finished`}
          </button>
        ) : null}
      </div>
      <ul className='max-h-72 overflow-y-auto py-1'>
        {moves.map((move) => {
          const status = move.status
          const finished = isMoveFinished(move)
          const failed = ['CompletedWithErrors', 'Failed'].includes(
            status?.status ?? '',
          )
          const percent =
            status && status.totalFiles > 0
              ? Math.round(
                  ((status.doneFiles + status.failedFiles) /
                    status.totalFiles) *
                    100,
                )
              : 0
          return (
            <li
              className='flex items-start gap-2 px-3 py-2'
              key={move.repositoryId}
            >
              <Icon
                className={cn(
                  'mt-0.5 size-4 shrink-0',
                  !finished && 'animate-spin text-primary-11',
                  finished && (failed ? 'text-red-11' : 'text-green-11'),
                )}
                name={
                  !finished
                    ? 'lucide:loader-circle'
                    : failed
                      ? 'lucide:circle-alert'
                      : 'lucide:circle-check'
                }
              />
              <div className='min-w-0 flex-1'>
                <p
                  className='truncate text-sm text-gray-12'
                  title={move.folderName}
                >
                  {move.folderName}
                </p>
                <p
                  className={cn(
                    'text-xs',
                    failed ? 'text-red-11' : 'text-gray-11',
                  )}
                >
                  {describe(move)}
                </p>
                {!finished && status ? (
                  <div className='mt-1.5 h-1 overflow-hidden rounded-full bg-gray-3'>
                    <div
                      className='h-full rounded-full bg-primary-9 transition-all'
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </Popover>
  )
}

StorageMoveActivity.displayName = 'StorageMoveActivity'
export default StorageMoveActivity

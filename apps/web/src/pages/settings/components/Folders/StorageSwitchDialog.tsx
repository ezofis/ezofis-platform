import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { StorageSwitchPreview } from '@/api/storageSwitch'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'

export type StorageSwitchChoice = 'move' | 'replace'

type Props = {
  busy?: boolean
  /** Name of the storage the folder uses now, e.g. "OneDrive (finance)". */
  currentLabel: string
  opened: boolean
  preview: StorageSwitchPreview | null
  /** Name of the storage the user picked. */
  targetLabel: string
  onCancel: () => void
  onChoose: (choice: StorageSwitchChoice) => void
}

export const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export const formatDuration = (seconds: number) => {
  if (seconds < 60) return 'under 1 minute'
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `about ${minutes} min`
  return `about ${Math.round((seconds / 3600) * 2) / 2} hours`
}

/**
 * Asked when someone changes the storage of a folder that already has files: move the files to the new storage in
 * the background, or switch now and delete the old files. Shows the file count, size and estimated move time.
 */
export default function StorageSwitchDialog({
  busy,
  currentLabel,
  opened,
  preview,
  targetLabel,
  onCancel,
  onChoose,
}: Props) {
  const { t } = useLingui()
  const [choice, setChoice] = useState<StorageSwitchChoice>('move')
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (opened) {
      setChoice('move')
      setConfirmed(false)
    }
  }, [opened])

  if (!preview) return null

  const files = preview.fileCount + preview.draftCount
  const size = formatBytes(preview.totalBytes)
  const duration = formatDuration(preview.estimatedSeconds)
  const draftNote =
    preview.draftCount > 0
      ? t`${preview.fileCount} files and ${preview.draftCount} drafts`
      : t`${preview.fileCount} files`
  const canConfirm = choice === 'move' || confirmed

  return (
    <Modal opened={opened} width={640} onClose={() => !busy && onCancel()}>
      <div className='flex flex-col gap-5 p-6'>
        <div className='flex items-start justify-between gap-4'>
          <div>
            <h2 className='text-lg font-semibold text-gray-12'>
              {t`This folder already has ${files} files`}
            </h2>
            <p className='mt-1 text-sm text-gray-11'>
              {t`You're changing its storage from ${currentLabel} to ${targetLabel}. What should happen to the files already in it?`}
            </p>
          </div>
          <button
            aria-label={t`Close`}
            className='rounded-md p-1 text-gray-10 hover:bg-gray-2 hover:text-gray-12'
            disabled={busy}
            type='button'
            onClick={onCancel}
          >
            <Icon className='size-5' name='lucide:x' />
          </button>
        </div>

        <div className='grid gap-3'>
          <label
            className={cn(
              'flex cursor-pointer gap-3 rounded-xl border p-4 transition-colors',
              choice === 'move'
                ? 'border-primary-8 bg-primary-1'
                : 'border-gray-3 hover:border-gray-5',
            )}
          >
            <input
              checked={choice === 'move'}
              className='mt-1 accent-[var(--primary-9)]'
              name='storage-switch-choice'
              type='radio'
              onChange={() => setChoice('move')}
            />
            <div className='flex min-w-0 flex-col gap-1.5'>
              <span className='flex flex-wrap items-center gap-2 text-sm font-semibold text-gray-12'>
                {t`Move the files to ${targetLabel}`}
                <span className='rounded-full bg-green-3 px-2 py-0.5 text-11 font-semibold text-green-11'>
                  {t`Recommended`}
                </span>
              </span>
              <span className='text-13 text-gray-11'>
                {t`Every file, including older versions, is copied to the new storage in the background with the same folders and names. The folder switches when they are all there. People can keep working meanwhile.`}
              </span>
              <span className='flex flex-wrap gap-x-4 gap-y-1 text-13 text-gray-12'>
                <span className='flex items-center gap-1.5'>
                  <Icon className='size-4 text-gray-10' name='lucide:files' />
                  {draftNote}
                </span>
                <span className='flex items-center gap-1.5'>
                  <Icon
                    className='size-4 text-gray-10'
                    name='lucide:hard-drive'
                  />
                  {size}
                </span>
                <span className='flex items-center gap-1.5'>
                  <Icon className='size-4 text-gray-10' name='lucide:timer' />
                  {t`Takes ${duration}`}
                </span>
              </span>
              <span className='text-12 text-gray-10'>
                {t`The old copies stay in ${currentLabel}. Files that can't be moved are listed so you can retry them.`}
              </span>
            </div>
          </label>

          <label
            className={cn(
              'flex cursor-pointer gap-3 rounded-xl border p-4 transition-colors',
              choice === 'replace'
                ? 'border-red-8 bg-red-1'
                : 'border-gray-3 hover:border-gray-5',
            )}
          >
            <input
              checked={choice === 'replace'}
              className='mt-1 accent-[var(--red-9)]'
              name='storage-switch-choice'
              type='radio'
              onChange={() => setChoice('replace')}
            />
            <div className='flex min-w-0 flex-col gap-1.5'>
              <span className='text-sm font-semibold text-gray-12'>
                {t`Change now and delete the old files`}
              </span>
              <span className='text-13 text-gray-11'>
                {t`The folder uses ${targetLabel} right away and new files are saved there. The ${files} existing files are deleted from ${currentLabel} and removed from this folder.`}
              </span>
            </div>
          </label>

          {choice === 'replace' ? (
            <label className='flex items-start gap-2 rounded-lg bg-red-2 p-3 text-13 text-red-11'>
              <input
                checked={confirmed}
                className='mt-0.5 accent-[var(--red-9)]'
                type='checkbox'
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>
                {t`I understand that ${files} files will be deleted from ${currentLabel} and removed from this folder. This can't be undone.`}
              </span>
            </label>
          ) : null}
        </div>

        <div className='flex items-center justify-end gap-2'>
          <Button
            color='gray'
            disabled={busy}
            label={t`Cancel`}
            size='sm'
            variant='outline'
            onClick={onCancel}
          />
          <Button
            color={choice === 'replace' ? 'red' : 'primary'}
            disabled={!canConfirm}
            loading={busy}
            size='sm'
            icon={
              choice === 'replace' ? 'lucide:trash-2' : 'lucide:arrow-right'
            }
            label={
              choice === 'replace'
                ? t`Delete ${files} files and change`
                : t`Move ${files} files`
            }
            onClick={() => onChoose(choice)}
          />
        </div>
      </div>
    </Modal>
  )
}

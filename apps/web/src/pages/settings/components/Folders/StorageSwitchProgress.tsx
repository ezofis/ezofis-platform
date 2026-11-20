import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getStorageSwitch,
  startStorageSwitch,
  type StorageSwitchStatus,
} from '@/api/storageSwitch'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { formatBytes } from './StorageSwitchDialog'

const PROVIDER_NAMES: Record<string, string> = {
  EZOFIS: 'EZOFIS storage',
  GCP: 'GCP Storage',
  GOOGLEDRIVE: 'Google Drive',
  ONEDRIVE: 'OneDrive',
}
/** Short storage name for a provider code; codes compare without case or separators (ONE_DRIVE === ONEDRIVE). */
export const providerName = (code?: string | null) =>
  PROVIDER_NAMES[
    String(code || 'EZOFIS')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
  ] || String(code || '')

const ACTIVE = new Set(['Queued', 'Running'])
/** A switch that stopped with errors stays visible for a day (it offers Retry); older ones are history. */
const SHOW_FAILED_MS = 24 * 60 * 60 * 1000

type Props = {
  /** Bumped by the parent after it starts a switch, to load it at once. */
  refreshKey?: number
  repositoryId: string
}

/**
 * Progress of a folder's storage switch ("Moving 120 of 450 files to Google Drive..."), polled every 3 seconds
 * while it runs. Lists files that could not be moved, with Retry.
 */
export default function StorageSwitchProgress({
  refreshKey,
  repositoryId,
}: Props) {
  const { t } = useLingui()
  const [status, setStatus] = useState<StorageSwitchStatus | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [showFailures, setShowFailures] = useState(false)
  const [dismissedId, setDismissedId] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Switches seen running during this visit: only these show their "done" card. */
  const seenActive = useRef(new Set<string>())
  const initialRefreshKey = useRef(refreshKey)

  const load = useCallback(async () => {
    const { data } = await getStorageSwitch(repositoryId)
    if (data && ACTIVE.has(data.status)) seenActive.current.add(data.id)
    setStatus(data)
    if (timer.current) clearTimeout(timer.current)
    if (data && ACTIVE.has(data.status)) {
      timer.current = setTimeout(() => void load(), 3000)
    }
  }, [repositoryId])

  useEffect(() => {
    void load()
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [load, refreshKey])

  if (!status || status.id === dismissedId) return null
  const finishedAt = status.completedAtUtc
    ? new Date(status.completedAtUtc).getTime()
    : 0
  // A switch that ran (or was started) during this visit shows its result; an old one does not come back.
  const fromThisVisit =
    seenActive.current.has(status.id) ||
    refreshKey !== initialRefreshKey.current
  if (!ACTIVE.has(status.status) && !fromThisVisit) {
    if (status.status === 'Completed') return null
    if (finishedAt && Date.now() - finishedAt > SHOW_FAILED_MS) return null
  }

  const target = providerName(status.toProviderCode)
  const from = providerName(status.fromProviderCode)
  const total = Math.max(
    status.totalFiles,
    status.doneFiles + status.failedFiles,
  )
  const handled = status.doneFiles + status.failedFiles
  const percent = total
    ? Math.min(100, Math.round((handled / total) * 100))
    : 100
  const isMove = status.mode === 'move'
  const active = ACTIVE.has(status.status)

  const title = active
    ? isMove
      ? t`Moving ${handled} of ${total} files to ${target}...`
      : t`Deleting old files from ${from}: ${handled} of ${total}...`
    : status.status === 'Completed'
      ? isMove
        ? t`All ${status.doneFiles} files moved to ${target}`
        : t`Old files deleted. The folder now uses ${target}`
      : status.status === 'CompletedWithErrors'
        ? isMove
          ? t`${status.doneFiles} files moved, ${status.failedFiles} could not be moved`
          : t`${status.doneFiles} files deleted, ${status.failedFiles} could not be deleted`
        : t`The storage switch stopped`

  const retry = async () => {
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
    showToast({
      message: t`Retrying the files that were not moved.`,
      variant: 'info',
    })
    void load()
  }

  const tone = active
    ? 'border-primary-6 bg-primary-1'
    : status.status === 'Completed'
      ? 'border-green-6 bg-green-1'
      : 'border-red-6 bg-red-1'

  return (
    <div
      className={cn('flex flex-col gap-3 rounded-xl border p-4', tone)}
      role='status'
    >
      <div className='flex items-start gap-3'>
        <Icon
          className={cn(
            'mt-0.5 size-5 shrink-0',
            active
              ? 'animate-spin text-primary-11'
              : status.status === 'Completed'
                ? 'text-green-11'
                : 'text-red-11',
          )}
          name={
            active
              ? 'lucide:loader-circle'
              : status.status === 'Completed'
                ? 'lucide:circle-check'
                : 'lucide:circle-alert'
          }
        />
        <div className='flex min-w-0 flex-1 flex-col gap-1'>
          <span className='text-sm font-semibold text-gray-12'>{title}</span>
          <span className='text-13 text-gray-11'>
            {active
              ? isMove
                ? t`Runs in the background. New uploads already go to ${target}.`
                : t`This runs in the background. You can close this page; the folder keeps working.`
              : isMove && status.status === 'Completed'
                ? t`The old copies are still in ${from}.`
                : status.lastError || ''}
            {isMove && status.totalBytes > 0
              ? ` · ${formatBytes(status.doneBytes)} / ${formatBytes(status.totalBytes)}`
              : ''}
          </span>
        </div>
        {active ? null : (
          <button
            aria-label={t`Dismiss`}
            className='-m-1 rounded-md p-1 text-gray-11 hover:bg-gray-4 hover:text-gray-12'
            type='button'
            onClick={() => setDismissedId(status.id)}
          >
            <Icon className='size-4' name='lucide:x' />
          </button>
        )}
      </div>

      {active || status.failedFiles > 0 ? (
        <div className='h-2 overflow-hidden rounded-full bg-gray-3' aria-hidden>
          <div
            className='h-full rounded-full bg-primary-9 transition-[width]'
            style={{ width: `${percent}%` }}
          />
        </div>
      ) : null}

      {!active && status.failedFiles > 0 ? (
        <div className='flex flex-col gap-2'>
          <div className='flex flex-wrap items-center gap-2'>
            <Button
              color='gray'
              icon={showFailures ? 'lucide:chevron-up' : 'lucide:chevron-down'}
              label={t`${status.failedFiles} files not done`}
              size='sm'
              variant='outline'
              onClick={() => setShowFailures((value) => !value)}
            />
            {isMove ? (
              <Button
                icon='lucide:rotate-cw'
                label={t`Retry`}
                loading={retrying}
                size='sm'
                onClick={() => void retry()}
              />
            ) : null}
          </div>
          {showFailures ? (
            <ul className='max-h-48 space-y-1 overflow-y-auto rounded-lg bg-surface p-2 text-13'>
              {status.failures.map((failure) => (
                <li className='flex flex-col' key={failure.itemId}>
                  <span className='truncate font-medium text-gray-12'>
                    {failure.fileName}
                  </span>
                  <span className='text-12 text-red-11'>{failure.error}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

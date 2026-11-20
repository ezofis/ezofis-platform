import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { StorageSwitchPreview } from '@/api/storageSwitch'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import cn from '@/utils/cn'
import { providerName } from './StorageSwitchProgress'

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
  if (seconds < 60) return '< 1 min'
  const minutes = Math.round(seconds / 60)
  if (minutes < 90) return `~${minutes} min`
  return `~${Math.round((seconds / 3600) * 2) / 2} hrs`
}

type Option = {
  badge?: string
  danger?: boolean
  icon: string
  points: { danger?: boolean; icon: string; text: string }[]
  title: string
  value: StorageSwitchChoice
}

/**
 * Asked when someone changes the storage of a folder that already has files: move the files to the new storage in
 * the background, or switch now and delete the old files. Shows from -> to, the file count, size and move time, and
 * the two choices as short, scannable cards.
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

  const { draftCount, fileCount } = preview
  const files = fileCount + draftCount
  const size = formatBytes(preview.totalBytes)
  const duration = formatDuration(preview.estimatedSeconds)
  const canConfirm = choice === 'move' || confirmed
  // Short names for the sentences below ("OneDrive", not "OneDrive (finance)").
  const from = providerName(preview.currentProviderCode) || currentLabel
  const to = providerName(preview.targetProviderCode) || targetLabel

  const options: Option[] = [
    {
      badge: t`Recommended`,
      icon: 'lucide:arrow-right-left',
      points: [
        {
          icon: 'lucide:copy-check',
          text: t`All ${files} files and their versions are copied to ${to}`,
        },
        { icon: 'lucide:users', text: t`You can keep working while it moves` },
        {
          icon: 'lucide:shield-check',
          text: t`The old copies stay in ${from} as a backup`,
        },
      ],
      title: t`Move files`,
      value: 'move',
    },
    {
      danger: true,
      icon: 'lucide:trash-2',
      points: [
        { icon: 'lucide:zap', text: t`The folder uses ${to} right away` },
        {
          danger: true,
          icon: 'lucide:file-x',
          text: t`The ${files} existing files are not moved to ${to}`,
        },
        {
          danger: true,
          icon: 'lucide:trash-2',
          text: t`They are deleted from ${from} and from this folder`,
        },
        {
          danger: true,
          icon: 'lucide:triangle-alert',
          text: t`Can't be undone`,
        },
      ],
      title: t`Switch and delete`,
      value: 'replace',
    },
  ]

  return (
    <Modal opened={opened} width={500} onClose={() => !busy && onCancel()}>
      <div className='flex flex-col gap-4 p-5'>
        <div className='flex items-start justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <span className='flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-3 text-primary-11'>
              <Icon className='size-5' name='lucide:folder-sync' />
            </span>
            <div>
              <h2 className='text-base font-semibold text-gray-12'>
                {t`Change folder storage`}
              </h2>
              <p className='text-12 text-gray-11'>
                {t`This folder has ${files} files. Choose what happens to them.`}
              </p>
            </div>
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

        <div className='rounded-xl border border-gray-3 bg-gray-1 p-3'>
          <div className='flex items-center gap-2'>
            <StorageChip label={currentLabel} sub={t`From`} />
            <Icon
              className='size-4 shrink-0 text-primary-10'
              name='lucide:arrow-right'
            />
            <StorageChip label={targetLabel} sub={t`To`} highlight />
          </div>
          <div className='mt-3 grid grid-cols-3 divide-x divide-gray-3 border-t border-gray-3 pt-2.5 text-center'>
            <Stat
              value={String(files)}
              label={
                draftCount > 0
                  ? t`${fileCount} files, ${draftCount} drafts`
                  : t`Files`
              }
            />
            <Stat label={t`Total size`} value={size} />
            <Stat label={t`Move time`} value={duration} />
          </div>
        </div>

        <div
          aria-label={t`What should happen to the files?`}
          className='grid gap-2.5 sm:grid-cols-2'
          role='radiogroup'
        >
          {options.map((option) => {
            const selected = choice === option.value
            return (
              <label
                key={option.value}
                className={cn(
                  'flex cursor-pointer flex-col gap-2.5 rounded-xl border-2 p-3 transition-all has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary-6',
                  selected
                    ? option.danger
                      ? 'border-red-8 bg-red-1 shadow-sm'
                      : 'border-primary-8 bg-primary-1 shadow-sm'
                    : 'border-gray-3 bg-white hover:border-gray-6',
                )}
              >
                <input
                  checked={selected}
                  className='sr-only'
                  name='storage-switch-choice'
                  type='radio'
                  value={option.value}
                  onChange={() => setChoice(option.value)}
                />
                <div className='flex items-center gap-2'>
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-lg',
                      option.danger
                        ? 'bg-red-3 text-red-11'
                        : 'bg-primary-3 text-primary-11',
                    )}
                  >
                    <Icon className='size-4' name={option.icon} />
                  </span>
                  <span className='flex min-w-0 flex-1 flex-wrap items-center gap-1.5'>
                    <span className='text-13 font-semibold text-gray-12'>
                      {option.title}
                    </span>
                    {option.badge ? (
                      <span className='rounded-full bg-green-3 px-1.5 py-px text-11 font-semibold text-green-11'>
                        {option.badge}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full border-2 text-white',
                      selected
                        ? option.danger
                          ? 'border-red-9 bg-red-9'
                          : 'border-primary-9 bg-primary-9'
                        : 'border-gray-6',
                    )}
                  >
                    {selected ? (
                      <Icon className='size-3' name='lucide:check' />
                    ) : null}
                  </span>
                </div>
                <ul className='flex flex-col gap-1.5'>
                  {option.points.map((point) => (
                    <li
                      key={point.text}
                      className={cn(
                        'flex items-start gap-1.5 text-12',
                        point.danger ? 'text-red-11' : 'text-gray-11',
                      )}
                    >
                      <Icon
                        name={point.icon}
                        className={cn(
                          'mt-px size-3.5 shrink-0',
                          point.danger ? 'text-red-9' : 'text-gray-9',
                        )}
                      />
                      {point.text}
                    </li>
                  ))}
                </ul>
              </label>
            )
          })}
        </div>

        {choice === 'replace' ? (
          <label className='flex cursor-pointer items-start gap-2 rounded-lg border border-red-5 bg-red-2 px-3 py-2 text-12 text-red-11'>
            <input
              checked={confirmed}
              className='mt-0.5 accent-[var(--red-9)]'
              type='checkbox'
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              {t`I understand the ${files} files will not be moved to ${to}. They will be permanently deleted from ${from}.`}
            </span>
          </label>
        ) : null}

        <div className='flex items-center justify-end gap-2 border-t border-gray-3 pt-3'>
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
                ? t`Delete and switch`
                : t`Move ${files} files`
            }
            onClick={() => onChoose(choice)}
          />
        </div>
      </div>
    </Modal>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className='min-w-0 px-2'>
      <div className='text-sm font-semibold text-gray-12'>{value}</div>
      <div className='truncate text-11 text-gray-10' title={label}>
        {label}
      </div>
    </div>
  )
}

function StorageChip({
  highlight,
  label,
  sub,
}: {
  highlight?: boolean
  label: string
  sub: string
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 flex-1 items-center gap-2 rounded-lg border bg-white px-2.5 py-1.5',
        highlight ? 'border-primary-6' : 'border-gray-4',
      )}
    >
      <Icon
        name='lucide:hard-drive'
        className={cn(
          'size-4 shrink-0',
          highlight ? 'text-primary-10' : 'text-gray-10',
        )}
      />
      <div className='min-w-0'>
        <div className='text-11 font-medium tracking-wide text-gray-10 uppercase'>
          {sub}
        </div>
        <div
          className='truncate text-13 font-semibold text-gray-12'
          title={label}
        >
          {label}
        </div>
      </div>
    </div>
  )
}

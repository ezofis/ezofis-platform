import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import Skeleton from '@/components/base/Skeleton'
import { formatBytes } from '@/lib/largeUpload/constants'
import {
  getFileIcon,
  getFileIconClasses,
} from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import cn from '@/utils/cn'
import { formatUtcToLocalDateTime } from '@/utils/utcDate'
import {
  useVersionFamily,
  type VersionSibling,
} from '../../hooks/useVersionFamily'
import {
  type DocumentVersion,
  orderVersionPair,
} from '../../utils/versionFamily'
import { Card } from '../Ui'

const MAX_SELECTED = 2

type Props = {
  fileName?: string
  itemId: string
  repositoryId: string
  /** Files in the open folder: only used when the API has no version data. */
  siblings?: VersionSibling[]
  /** Earlier version first. */
  onCompare: (leftId: string, rightId: string) => void
  onOpenVersion: (version: DocumentVersion) => void
}

export function VersionHistoryCard({
  fileName,
  itemId,
  repositoryId,
  siblings,
  onCompare,
  onOpenVersion,
}: Props) {
  const { t } = useLingui()
  const { family, isLoading } = useVersionFamily({
    fileName,
    itemId,
    repositoryId,
    siblings,
  })
  const [selected, setSelected] = useState<string[]>([])

  if (isLoading) {
    return (
      <Card className='overflow-hidden p-0'>
        <div className='border-b border-gray-3 px-4 py-3'>
          <Skeleton className='h-4 w-32' />
        </div>
        <div aria-busy='true' className='space-y-3 px-4 py-3'>
          <Skeleton className='h-10 w-full' />
          <Skeleton className='h-10 w-full' />
        </div>
      </Card>
    )
  }

  // Only files with more than one version get the card.
  if (!family || family.versions.length < 2) return null

  const versions = [...family.versions].reverse()
  const validSelected = selected.filter((id) =>
    family.versions.some((version) => version.id === id),
  )

  const toggle = (id: string, checked: boolean) => {
    setSelected((current) => {
      const kept = current.filter((value) => value !== id)
      if (!checked) return kept
      if (kept.length >= MAX_SELECTED) return current
      return [...kept, id]
    })
  }

  const statusLabel = (status: DocumentVersion['status']) =>
    status === 'latest'
      ? t`Latest`
      : status === 'original'
        ? t`Original`
        : t`Previous`

  const count = validSelected.length
  const versionCount = family.versions.length
  const canCompare = count === MAX_SELECTED

  return (
    <Card className='overflow-hidden p-0'>
      <div className='flex items-start gap-2 border-b border-gray-3 px-4 py-3'>
        <Icon className='mt-0.5 size-4 text-blue-11' name='lucide:history' />
        <div className='min-w-0'>
          <h3 className='text-[15px] font-semibold text-gray-13'>
            {t`Version History`}
          </h3>
          <p className='text-xs text-gray-10'>
            {t`${versionCount} versions available`}
          </p>
        </div>
      </div>
      <ul className='space-y-2 bg-gray-1 p-3'>
        {versions.map((version) => {
          const isOpened = version.id === itemId
          const versionLabel = version.label
          const isChecked = validSelected.includes(version.id)
          const disabled = !isChecked && count >= MAX_SELECTED
          const uploaded = formatUtcToLocalDateTime(version.createdAtUtc, '')
          const ext = (version.fileName.split('.').pop() || '').toLowerCase()
          const iconStyles = getFileIconClasses(ext)
          return (
            <li
              key={version.id}
              className={cn(
                'group flex items-start gap-3 rounded-xl border bg-surface p-3 transition-all hover:shadow-sm',
                isOpened
                  ? 'border-primary-6 ring-1 ring-primary-4'
                  : isChecked
                    ? 'border-primary-8'
                    : 'border-gray-3 hover:border-blue-4',
              )}
            >
              <div
                className={cn(
                  'relative flex size-10 shrink-0 items-center justify-center rounded-lg',
                  iconStyles.wrap,
                )}
              >
                <Icon className='size-5' name={getFileIcon(version.fileName)} />
                <span
                  className={cn(
                    'absolute -right-1.5 -bottom-1.5 rounded px-1 text-[9px] leading-4 font-bold ring-2 ring-surface',
                    isOpened
                      ? 'bg-primary-9 text-white'
                      : 'bg-gray-12 text-gray-1',
                  )}
                >
                  {versionLabel}
                </span>
              </div>

              <div className='min-w-0 flex-1'>
                <div className='flex flex-wrap items-baseline gap-1.5'>
                  <button
                    className='line-clamp-1 text-left text-13 font-semibold break-all text-gray-12 transition-all hover:text-primary-9 hover:underline disabled:cursor-default disabled:no-underline disabled:hover:text-gray-12'
                    disabled={isOpened}
                    title={version.fileName}
                    type='button'
                    onClick={() => onOpenVersion(version)}
                  >
                    {version.fileName}
                  </button>
                  {version.fileSize ? (
                    <span className='shrink-0 text-[11px] text-gray-8'>
                      ({formatBytes(version.fileSize)})
                    </span>
                  ) : null}
                </div>
                <div className='mt-0.5 flex min-w-0 items-center gap-2'>
                  {uploaded ? (
                    <span className='shrink-0 text-[11px] text-gray-8'>
                      {uploaded}
                    </span>
                  ) : null}
                  {version.createdBy ? (
                    <>
                      <span className='size-0.5 shrink-0 rounded-full bg-gray-4' />
                      <span
                        className='min-w-0 truncate text-[11px] font-medium text-gray-9'
                        title={version.createdBy}
                      >
                        {version.createdBy}
                      </span>
                    </>
                  ) : null}
                </div>
                <div className='mt-1.5 flex items-center gap-1.5'>
                  {isOpened ? (
                    <span className='rounded-full bg-primary-3 px-1.5 py-px text-[10px] font-semibold text-primary-11'>
                      {t`Opened`}
                    </span>
                  ) : null}
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-px text-[10px] font-semibold',
                      version.status === 'latest'
                        ? 'bg-green-3 text-green-11'
                        : version.status === 'original'
                          ? 'bg-blue-3 text-blue-11'
                          : 'bg-gray-3 text-gray-11',
                    )}
                  >
                    {statusLabel(version.status)}
                  </span>
                </div>
              </div>

              <InputCheckbox
                checked={isChecked}
                className='pt-0.5'
                disabled={disabled}
                labelClassName='pl-0'
                label={
                  <span className='sr-only'>{t`Select ${versionLabel} for comparison`}</span>
                }
                onChange={(checked) => toggle(version.id, checked)}
              />
            </li>
          )
        })}
      </ul>
      <div className='space-y-2 border-t border-gray-3 px-4 py-3'>
        <p className='text-xs text-gray-10'>
          {t`${count} of ${MAX_SELECTED} versions selected`}
        </p>
        <Button
          className='w-full justify-center'
          disabled={!canCompare}
          icon='lucide:git-compare'
          label={t`Compare Selected Versions`}
          size='md'
          onClick={() => {
            if (!canCompare) return
            const [left, right] = orderVersionPair(
              family,
              validSelected[0],
              validSelected[1],
            )
            onCompare(left, right)
          }}
        />
      </div>
    </Card>
  )
}

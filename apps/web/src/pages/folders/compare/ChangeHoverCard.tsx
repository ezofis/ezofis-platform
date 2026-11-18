import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { DocumentChange } from '../utils/documentCompare/types'
import {
  categoryLabel,
  changeTypeLabel,
  formatChangeLabel,
} from './compareLabels'

const TYPE_BADGE: Record<DocumentChange['type'], string> = {
  added: 'bg-green-3 text-green-11',
  modified: 'bg-orange-3 text-orange-11',
  removed: 'bg-red-3 text-red-11',
}

/** Hover card for a highlighted change: what changed, who changed it, when. */
export function ChangeHoverCard({
  afterLabel,
  beforeLabel,
  change,
  changedAt,
  changedBy,
  differentPercent,
}: {
  /** "After · V7" (newer version). */
  afterLabel: string
  /** "Before · V6" (older version). */
  beforeLabel: string
  change: DocumentChange
  changedAt?: string
  changedBy?: string
  /** Set when the versions are completely different documents: how much matches (0-100). */
  differentPercent?: number
}) {
  const { t } = useLingui()
  const isFormat = change.category === 'format'
  const visual = Boolean(change.oldImage || change.newImage)
  const number = change.number
  const different = differentPercent !== undefined

  return (
    <div className='w-72 overflow-hidden rounded-xl border border-gray-3 bg-surface-primary text-left shadow-2xl'>
      <div className='flex items-center gap-2 border-b border-gray-3 px-3 py-2'>
        <span className='flex size-5 shrink-0 items-center justify-center rounded-full bg-yellow-9 text-[10px] font-bold text-gray-13'>
          {number}
        </span>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] font-semibold',
            different
              ? 'bg-red-3 text-red-11'
              : isFormat
                ? 'bg-yellow-3 text-yellow-11'
                : TYPE_BADGE[change.type],
          )}
        >
          {different
            ? t`Completely different`
            : isFormat
              ? t`Formatting`
              : changeTypeLabel(change.type)}
        </span>
        <span className='min-w-0 truncate text-[12px] font-semibold text-gray-12'>
          {change.field || categoryLabel(change)}
        </span>
      </div>

      <div className='space-y-1.5 px-3 py-2.5 text-[12px] leading-snug'>
        {different ? (
          <p className='text-red-11'>
            {t`Completely different documents: only ${differentPercent}% of the content matches.`}
          </p>
        ) : isFormat ? (
          <>
            {change.newText ? (
              <p className='line-clamp-2 text-gray-12'>{change.newText}</p>
            ) : null}
            <div className='flex flex-wrap gap-1'>
              {(change.formatChanges ?? []).map((item) => {
                const label = formatChangeLabel(item)
                return (
                  <span
                    className='rounded-full bg-yellow-3 px-2 py-0.5 text-[11px] font-medium text-yellow-11'
                    key={label}
                  >
                    {label}
                  </span>
                )
              })}
            </div>
          </>
        ) : visual ? (
          <p className='text-gray-11'>
            {change.type === 'added'
              ? t`New content in this area (${afterLabel}).`
              : change.type === 'removed'
                ? t`Content in this area was removed (${beforeLabel}).`
                : t`The content in this area changed.`}
          </p>
        ) : (
          <>
            {change.oldText ? (
              <div className='flex gap-2'>
                <span className='w-20 shrink-0 text-[10px] font-semibold tracking-wide text-gray-10 uppercase'>
                  {beforeLabel}
                </span>
                <span className='line-clamp-3 min-w-0 text-red-11 line-through decoration-red-9/40'>
                  {change.oldText}
                </span>
              </div>
            ) : null}
            {change.newText ? (
              <div className='flex gap-2'>
                <span className='w-20 shrink-0 text-[10px] font-semibold tracking-wide text-gray-10 uppercase'>
                  {afterLabel}
                </span>
                <span className='line-clamp-3 min-w-0 text-green-11'>
                  {change.newText}
                </span>
              </div>
            ) : null}
          </>
        )}
      </div>

      {changedAt || changedBy ? (
        <div className='flex items-center justify-between gap-2 border-t border-gray-3 bg-gray-1 px-3 py-1.5 text-[11px] text-gray-10'>
          <span className='flex min-w-0 items-center gap-1'>
            <Icon className='size-3 shrink-0' name='lucide:clock' />
            <span className='truncate'>{changedAt}</span>
          </span>
          {changedBy ? (
            <span className='flex min-w-0 items-center gap-1 font-medium text-gray-11'>
              <Icon className='size-3 shrink-0' name='lucide:user' />
              <span className='truncate'>{changedBy}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

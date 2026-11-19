import { plural } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import cn from '@/utils/cn'
import type {
  ComparisonResult,
  DocumentChange,
} from '../utils/documentCompare/types'
import { isCompletelyDifferent } from '../utils/documentCompare/runComparison'
import {
  changeTitle,
  changeTypeLabel,
  formatChangeLabel,
} from './compareLabels'

type Props = {
  /** When the change was made: upload time of the newer version. */
  /** "After · V7" (newer version). */
  afterLabel: string
  /** "Before · V6" (older version). */
  beforeLabel: string
  changedAt?: string
  /** Who made it: uploader of the newer version. */
  changedBy?: string
  collapsed: boolean
  result: ComparisonResult
  selectedId: null | string
  onCollapsedChange: (collapsed: boolean) => void
  onSelect: (change: DocumentChange) => void
}

/** Colour per change type (card edge). */
const TYPE_STYLE: Record<
  DocumentChange['type'],
  { badge: string; dot: string; edge: string; icon: string }
> = {
  added: {
    badge: 'bg-green-3 text-green-11',
    dot: 'bg-green-9',
    edge: 'before:bg-green-9',
    icon: 'lucide:plus',
  },
  modified: {
    badge: 'bg-orange-3 text-orange-11',
    dot: 'bg-orange-9',
    edge: 'before:bg-orange-9',
    icon: 'lucide:pencil',
  },
  removed: {
    badge: 'bg-red-3 text-red-11',
    dot: 'bg-red-9',
    edge: 'before:bg-red-9',
    icon: 'lucide:minus',
  },
}

const SECTION_ORDER: Array<DocumentChange['type']> = [
  'added',
  'modified',
  'removed',
]

/** Section colours: green added, orange modified, red removed. */
const SECTION_STYLE: Record<
  DocumentChange['type'],
  { count: string; dot: string; openBorder: string; openHeader: string }
> = {
  added: {
    count: 'bg-green-3 text-green-11',
    dot: 'bg-green-9',
    openBorder: 'border-green-6',
    openHeader: 'bg-green-2',
  },
  modified: {
    count: 'bg-orange-3 text-orange-11',
    dot: 'bg-orange-9',
    openBorder: 'border-orange-6',
    openHeader: 'bg-orange-2',
  },
  removed: {
    count: 'bg-red-3 text-red-11',
    dot: 'bg-red-9',
    openBorder: 'border-red-6',
    openHeader: 'bg-red-2',
  },
}

/** One side of a change: text value or image crop. */
function ChangeSide({
  image,
  label,
  text,
  tone,
}: {
  image?: string
  label: string
  text: string
  tone: 'new' | 'old'
}) {
  return (
    <div className='min-w-0'>
      <p className='mb-1 flex items-center gap-1 text-[10px] font-semibold tracking-wide text-gray-10 uppercase'>
        <span
          className={cn(
            'size-1.5 rounded-full',
            tone === 'old' ? 'bg-red-9' : 'bg-green-9',
          )}
        />
        {label}
      </p>
      {image ? (
        <div className='flex h-20 items-center justify-center overflow-hidden rounded-md border border-gray-3 bg-gray-1 p-1'>
          <img
            alt={label}
            className='max-h-full max-w-full rounded-sm object-contain'
            src={image}
          />
        </div>
      ) : (
        <p
          className={cn(
            'line-clamp-4 rounded-md px-2 py-1.5 text-[12px] leading-snug break-words',
            tone === 'old'
              ? 'bg-red-2 text-red-11 line-through decoration-red-9/40'
              : 'bg-green-2 text-green-11',
          )}
        >
          {text}
        </p>
      )}
    </div>
  )
}

const ChangeCard = memo(function ChangeCard({
  afterLabel,
  beforeLabel,
  change,
  changedAt,
  changedBy,
  selected,
  onSelect,
}: {
  /** When the newer of the two versions was uploaded (where the change was made). */
  /** "After · V7": the newer version's side. */
  afterLabel: string
  /** "Before · V6": the older version's side. */
  beforeLabel: string
  change: DocumentChange
  changedAt?: string
  /** Who uploaded it. */
  changedBy?: string
  selected: boolean
  onSelect: (change: DocumentChange) => void
}) {
  const { t } = useLingui()
  const style = TYPE_STYLE[change.type]
  const { field, section } = change
  const formatWords = change.formatWordCount ?? 0
  // Only the side(s) the change exists in: the coloured edge already says added/removed.
  const hasOld = Boolean(change.oldImage || change.oldText)
  const hasNew = Boolean(change.newImage || change.newText)

  return (
    <button
      aria-pressed={selected}
      data-change-id={change.id}
      type='button'
      className={cn(
        'group relative w-full overflow-hidden rounded-lg border bg-surface-primary py-2.5 pr-2.5 pl-3.5 text-left transition-all duration-200 ease-out outline-none focus-visible:ring-2 focus-visible:ring-primary-6',
        // Coloured edge = change type (green added, red removed, amber modified).
        'before:absolute before:inset-y-0 before:left-0 before:w-1',
        style.edge,
        selected
          ? 'border-primary-8 shadow-lg ring-1 shadow-primary-9/15 ring-primary-6'
          : 'border-gray-3 hover:-translate-y-0.5 hover:border-primary-5 hover:shadow-md active:translate-y-0 active:scale-[0.99]',
      )}
      onClick={() => onSelect(change)}
    >
      <div className='flex items-center gap-2'>
        <span
          className={cn(
            'flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums',
            selected
              ? 'bg-primary-9 text-white'
              : 'bg-gray-3 text-gray-12 group-hover:bg-primary-3 group-hover:text-primary-11',
          )}
        >
          {change.number}
        </span>
        <span className='sr-only'>{changeTypeLabel(change.type)}</span>
        <span className='truncate text-[12px] font-semibold text-gray-12'>
          {changeTitle(change)}
        </span>
      </div>

      {!field && section ? (
        <p className='mt-0.5 truncate text-[11px] text-gray-10'>{section}</p>
      ) : null}

      {change.category === 'format' ? (
        <div className='mt-2 space-y-1.5'>
          {change.formatScope === 'document' ? (
            <p className='text-[12px] text-gray-11'>
              {t`The style changed across the document (${formatWords} words).`}
            </p>
          ) : (
            <p className='line-clamp-3 rounded-md bg-gray-2 px-2 py-1.5 text-[12px] leading-snug break-words text-gray-12'>
              {change.newText}
            </p>
          )}
          <div className='flex flex-wrap gap-1'>
            {(change.formatChanges ?? []).map((item) => {
              const label = formatChangeLabel(item)
              return (
                <span
                  className='inline-flex items-center gap-1 rounded-full bg-orange-3 px-2 py-0.5 text-[11px] font-medium text-orange-11'
                  key={label}
                >
                  <Icon className='size-3' name='lucide:type' />
                  {label}
                </span>
              )
            })}
          </div>
        </div>
      ) : (
        <div
          className={cn(
            'mt-2 grid gap-2',
            hasOld && hasNew ? 'grid-cols-2' : 'grid-cols-1',
          )}
        >
          {hasOld ? (
            <ChangeSide
              image={change.oldImage}
              label={beforeLabel}
              text={change.oldText}
              tone='old'
            />
          ) : null}
          {hasNew ? (
            <ChangeSide
              image={change.newImage}
              label={afterLabel}
              text={change.newText}
              tone='new'
            />
          ) : null}
        </div>
      )}

      {changedAt || changedBy ? (
        <div className='mt-2 flex items-center justify-between gap-2 border-t border-gray-3 pt-1.5 text-[11px] text-gray-10'>
          <span className='flex min-w-0 items-center gap-1'>
            <Icon className='size-3 shrink-0' name='lucide:clock' />
            <span className='truncate'>{changedAt}</span>
          </span>
          {changedBy ? (
            <span
              className='flex min-w-0 items-center gap-1 font-medium text-gray-11'
              title={changedBy}
            >
              <Icon className='size-3 shrink-0' name='lucide:user' />
              <span className='truncate'>{changedBy}</span>
            </span>
          ) : null}
        </div>
      ) : null}
    </button>
  )
})

export function ChangeAnalysisPanel({
  afterLabel,
  beforeLabel,
  changedAt,
  changedBy,
  collapsed,
  result,
  selectedId,
  onCollapsedChange,
  onSelect,
}: Props) {
  const { t } = useLingui()
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return result.changes.filter((change) => {
      if (!needle) return true
      return [
        change.oldText,
        change.newText,
        change.field ?? '',
        change.section ?? '',
        `#${change.number}`,
      ].some((value) => value.toLowerCase().includes(needle))
    })
  }, [result.changes, search])

  const selectedIndex = visible.findIndex((change) => change.id === selectedId)
  const visibleCount = visible.length
  const position = selectedIndex + 1

  const [closed, setClosed] = useState<Set<DocumentChange['type']>>(
    () => new Set(),
  )
  const toggleSection = (type: DocumentChange['type']) =>
    setClosed((current) => {
      const next = new Set(current)
      if (next.has(type)) next.delete(type)
      else next.add(type)
      return next
    })

  // Keep the selected card in view (selection may come from clicking a highlight):
  // open its section, then scroll to it once the section has expanded.
  useEffect(() => {
    if (!selectedId) return
    const type = result.changes.find((change) => change.id === selectedId)?.type
    if (type)
      setClosed((current) => {
        if (!current.has(type)) return current
        const next = new Set(current)
        next.delete(type)
        return next
      })
    const timer = setTimeout(
      () =>
        listRef.current
          ?.querySelector(`[data-change-id="${selectedId}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }),
      320,
    )
    return () => clearTimeout(timer)
  }, [result.changes, selectedId])

  const totalChanges = result.counts.total

  if (collapsed) {
    return (
      <button
        aria-label={t`Show change analysis`}
        className='group flex h-full w-full flex-col items-center gap-3 bg-surface-primary py-3 text-gray-11 transition-colors hover:bg-primary-2 hover:text-primary-11'
        type='button'
        onClick={() => onCollapsedChange(false)}
      >
        <span className='inline-flex size-8 items-center justify-center rounded-lg transition-transform group-hover:scale-110'>
          <Icon className='size-4' name='lucide:panel-right-open' />
        </span>
        <span className='rounded-full bg-primary-9 px-1.5 text-[11px] font-semibold text-white'>
          {totalChanges}
        </span>
        <span className='text-[12px] font-semibold tracking-wide whitespace-nowrap [writing-mode:vertical-rl]'>
          {t`Change Analysis`}
        </span>
      </button>
    )
  }

  const similarityPercent = Math.round(result.similarity * 100)
  const different = isCompletelyDifferent(result)
  const changesLabel = plural(totalChanges, {
    other: '# changes',
    one: '# change',
  })
  const positionLabel =
    selectedIndex >= 0 ? t`Change ${position} of ${visibleCount}` : changesLabel

  // Different documents: listing "changes" would just be the whole of both files.
  if (different) {
    return (
      <div className='flex h-full min-h-0 flex-col bg-surface-primary'>
        <div className='flex h-12 shrink-0 items-center gap-2 border-b border-gray-3 px-3.5'>
          <span className='min-w-0 flex-1' />
          <Tooltip content={t`Hide change analysis`} position='bottom'>
            <button
              aria-label={t`Hide change analysis`}
              className='inline-flex size-8 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-12 active:scale-95'
              type='button'
              onClick={() => onCollapsedChange(true)}
            >
              <Icon className='size-4' name='lucide:panel-right-close' />
            </button>
          </Tooltip>
        </div>
        <div className='p-3'>
          <div className='flex items-center gap-2.5 rounded-lg border border-red-6 bg-red-2 px-3 py-2.5'>
            <Icon className='size-5 shrink-0 text-red-11' name='lucide:files' />
            <div className='min-w-0'>
              <p className='text-[13px] font-semibold text-red-11'>
                {t`Completely different documents`}
              </p>
              <p className='truncate text-[12px] text-red-11'>
                {t`Only ${similarityPercent}% of the content matches.`}
              </p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col overflow-hidden bg-surface-primary'>
      {/* Header */}
      <div className='flex h-12 shrink-0 items-center gap-2 border-b border-gray-3 px-3.5'>
        <h2 className='min-w-0 flex-1 truncate text-sm font-semibold text-gray-13 tabular-nums'>
          {positionLabel}
        </h2>
        <div className='flex shrink-0 items-center gap-0.5'>
          <Tooltip content={t`Search changes`} position='bottom'>
            <button
              aria-label={t`Search changes`}
              aria-pressed={searchOpen}
              type='button'
              className={cn(
                'inline-flex size-8 items-center justify-center rounded-lg transition-all active:scale-95',
                searchOpen || search
                  ? 'bg-primary-3 text-primary-11'
                  : 'text-gray-11 hover:bg-gray-2 hover:text-gray-12',
              )}
              onClick={() => setSearchOpen((open) => !open)}
            >
              <Icon className='size-4' name='lucide:search' />
            </button>
          </Tooltip>
          <Tooltip content={t`Hide change analysis`} position='bottom'>
            <button
              aria-label={t`Hide change analysis`}
              className='inline-flex size-8 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-12 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40'
              type='button'
              onClick={() => onCollapsedChange(true)}
            >
              <Icon className='size-4' name='lucide:panel-right-close' />
            </button>
          </Tooltip>
        </div>
      </div>

      {searchOpen ? (
        <div className='flex h-10 shrink-0 items-center gap-1.5 border-b border-gray-3 px-3.5'>
          <Icon className='size-3.5 text-gray-9' name='lucide:search' />
          <input
            aria-label={t`Search changes`}
            className='min-w-0 flex-1 bg-transparent text-[12px] text-gray-12 outline-none'
            placeholder={t`Search changes`}
            value={search}
            autoFocus
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearchOpen(false)
            }}
          />
          {search ? (
            <button
              aria-label={t`Clear search`}
              className='text-gray-9 hover:text-gray-12'
              type='button'
              onClick={() => setSearch('')}
            >
              <Icon className='size-3.5' name='lucide:x' />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Changes */}
      <div
        className='min-h-0 flex-1 space-y-2 overflow-y-auto bg-gray-1 px-3 py-3'
        ref={listRef}
      >
        {visible.length === 0 ? (
          <div className='flex flex-col items-center gap-2 py-10 text-center'>
            <Icon
              className='size-8 text-gray-8'
              name={
                result.changes.length
                  ? 'lucide:search-x'
                  : 'lucide:check-circle'
              }
            />
            <p className='text-xs text-gray-10'>
              {result.changes.length
                ? t`No changes match your search.`
                : t`No differences found.`}
            </p>
          </div>
        ) : (
          SECTION_ORDER.map((type) => {
            const items = visible.filter((change) => change.type === type)
            if (!items.length) return null
            const open = !closed.has(type)
            const style = SECTION_STYLE[type]
            return (
              <section
                key={type}
                className={cn(
                  'overflow-hidden rounded-xl border bg-surface-primary transition-colors duration-200',
                  open ? style.openBorder : 'border-gray-3',
                )}
              >
                <button
                  aria-expanded={open}
                  type='button'
                  className={cn(
                    'group flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary-6 focus-visible:ring-inset',
                    open ? style.openHeader : 'hover:bg-gray-1',
                  )}
                  onClick={() => toggleSection(type)}
                >
                  <span
                    className={cn('size-2.5 shrink-0 rounded-full', style.dot)}
                  />
                  <span className='min-w-0 flex-1 truncate text-[13px] font-semibold text-gray-13'>
                    {changeTypeLabel(type)}
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-1.5 py-px text-[11px] font-semibold tabular-nums',
                      style.count,
                    )}
                  >
                    {items.length}
                  </span>
                  <Icon
                    name='lucide:chevron-down'
                    className={cn(
                      'size-4 shrink-0 text-gray-10 transition-transform duration-300 ease-out',
                      open && 'rotate-180',
                    )}
                  />
                </button>
                {/* Grid rows 0fr -> 1fr animates the section open and closed. */}
                <div
                  aria-hidden={!open}
                  inert={!open}
                  className={cn(
                    'grid transition-[grid-template-rows,opacity] duration-300 ease-out',
                    open
                      ? 'grid-rows-[1fr] opacity-100'
                      : 'grid-rows-[0fr] opacity-0',
                  )}
                >
                  <div className='min-h-0 overflow-hidden'>
                    <div className='space-y-2 border-t border-gray-3 bg-gray-1 p-2'>
                      {items.map((change) => (
                        <ChangeCard
                          afterLabel={afterLabel}
                          beforeLabel={beforeLabel}
                          change={change}
                          changedAt={changedAt}
                          changedBy={changedBy}
                          key={change.id}
                          selected={change.id === selectedId}
                          onSelect={onSelect}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              </section>
            )
          })
        )}
      </div>
    </div>
  )
}

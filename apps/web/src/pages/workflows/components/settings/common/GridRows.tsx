import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import cn from '@/utils/cn'

const ON_HOVER =
  'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'

/** The small x at the end of a row. */
export function RowDelete({
  disabled,
  label,
  onClick,
}: {
  disabled?: boolean
  label: string
  onClick: () => void
}) {
  const { t } = useLingui()
  // A row that cannot be deleted shows nothing.
  if (disabled) return null
  return (
    <IconButton
      ariaLabel={label}
      className={ON_HOVER}
      color='gray'
      icon='lucide:x'
      size='xs'
      tooltip={t`Delete row`}
      variant='ghost'
      onClick={onClick}
    />
  )
}

/** A small tick box that shows on the row under the pointer, and on every row once one is ticked. */
export function RowTick({
  checked,
  disabled,
  label,
  shown,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  label: string
  /** Keep it visible: some row is already ticked. */
  shown: boolean
  onChange: () => void
}) {
  return (
    <input
      aria-label={label}
      checked={checked}
      disabled={disabled}
      type='checkbox'
      className={cn(
        'mx-auto block size-4 accent-primary-9',
        !shown && !checked && ON_HOVER,
      )}
      onChange={onChange}
    />
  )
}

/** Shown above a table while rows are ticked. */
export function SelectionBar({
  count,
  onClear,
  onDelete,
}: {
  count: number
  onClear: () => void
  onDelete: () => void
}) {
  const { t } = useLingui()
  if (!count) return null
  return (
    <div className='animate-in fade-in flex items-center gap-2 text-12 text-gray-11'>
      <span>{t`${count} selected`}</span>
      <Button
        color='red'
        data-testid='rows-delete'
        icon='lucide:trash-2'
        label={t`Delete selected`}
        size='xs'
        variant='outline'
        onClick={onDelete}
      />
      <Button
        color='gray'
        label={t`Clear`}
        size='xs'
        variant='ghost'
        onClick={onClear}
      />
    </div>
  )
}

/**
 * Which rows are ticked. `stamp` changes when rows move (one added or removed),
 * which clears the ticks of a table whose rows are known only by position.
 */
export function useRowSelection<K>(stamp: unknown = 0) {
  const [state, setState] = useState({ keys: new Set<K>(), stamp })
  const selected = state.stamp === stamp ? state.keys : new Set<K>()
  const set = (keys: Set<K>) => setState({ keys, stamp })
  return {
    selected,
    clear: () => set(new Set()),
    toggle: (key: K) => {
      const next = new Set(selected)
      if (!next.delete(key)) next.add(key)
      set(next)
    },
    setAll: (keys: K[], on: boolean) => set(new Set(on ? keys : [])),
  }
}

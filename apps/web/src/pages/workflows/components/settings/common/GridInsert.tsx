import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

/** Gridlines for every cell of an editable table. */
export const GRID_CELL = 'relative border border-gray-4'

/**
 * The small "+" that sits on a table line: under a row (left edge) or after a
 * column (header). It shows when the pointer is over that row or header, on
 * keyboard focus, and always on touch screens. The cell it is in needs
 * `relative`, its row `group/row` and its header cell `group/col`.
 */
export default function GridInsert({
  axis,
  disabled,
  label,
  testId,
  onClick,
}: {
  axis: 'column' | 'row'
  disabled?: boolean
  label: string
  testId?: string
  onClick: () => void
}) {
  if (disabled) return null
  return (
    <button
      aria-label={label}
      data-testid={testId}
      title={label}
      type='button'
      className={cn(
        'absolute z-[2] flex size-4 items-center justify-center rounded-full bg-primary-9 text-white opacity-0 shadow-sm transition-opacity hover:scale-110 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
        axis === 'row'
          ? '-bottom-2 -left-2 group-hover/row:opacity-100'
          : '-right-2 -bottom-2 group-hover/col:opacity-100',
      )}
      onClick={onClick}
    >
      <Icon className='size-3' name='lucide:plus' />
    </button>
  )
}

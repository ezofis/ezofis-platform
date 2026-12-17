import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

/**
 * The look of an editable table, the same as the tables in a request: rounded
 * corners, a shaded header and light gridlines. The corners are drawn by the
 * cells, so nothing clips the "+" that sits on a line.
 */
export const GRID_TABLE =
  'w-full border-separate border-spacing-0 text-left [&_thead_th]:border-t [&_thead_th]:bg-gray-1 [&_thead_th:first-child]:rounded-tl-lg [&_thead_th:last-child]:rounded-tr-lg [&_tbody_tr:last-child>td]:!border-b [&_tbody_tr:last-child>td:first-child]:rounded-bl-lg [&_tbody_tr:last-child>td:last-child]:rounded-br-lg'

/** Gridlines for every cell: each draws its right and bottom line. */
export const GRID_CELL =
  'relative border-r border-b border-gray-3 first:border-l'

/** The tick column, with the box in the middle of it. */
export const GRID_TICK = `${GRID_CELL} w-11 min-w-11 px-1 text-center align-middle`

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
        'absolute z-[2] flex size-5 cursor-pointer items-center justify-center rounded-full border border-primary-6 bg-surface text-primary-11 opacity-0 shadow-sm transition-all hover:scale-110 hover:bg-primary-2 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
        axis === 'row'
          ? '-bottom-2.5 -left-2.5 group-hover/row:opacity-100'
          : '-right-2.5 -bottom-2.5 group-hover/col:opacity-100',
      )}
      onClick={onClick}
    >
      <Icon className='size-3' name='lucide:plus' />
    </button>
  )
}

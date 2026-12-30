import { motion } from 'motion/react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Option {
  id: number | string
  name: string
  /** Optional number shown after the name in its own badge: green from 1, grey at 0. */
  count?: number
  /** Optional icon shown before the name. */
  icon?: string
}

interface Props {
  options: Option[]
  value: Option
  className?: string
  label?: string
  /** pill (default): fully round. rounded: the workflow builder's rounded rectangle with a plain dark active label. */
  shape?: 'pill' | 'rounded'
  /** `compact`: a small squared track with a white thumb, for settings rows. */
  variant?: 'compact' | 'pill'
  onChange: (value: Option) => void
}

export default function InputSegmentedControl({
  className,
  label,
  options,
  shape = 'pill',
  value,
  variant = 'pill',
  onChange,
}: Props) {
  const compact = variant === 'compact'
  const rounded = !compact && shape === 'rounded'
  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => String(opt.id) === String(value.id)),
  )
  const count = Math.max(1, options.length)

  return (
    <div className={cn(label ? 'space-y-1.5' : undefined, className)}>
      {label ? (
        <div className='text-[10px] font-bold tracking-wider text-gray-9 uppercase'>
          {label}
        </div>
      ) : null}

      <div
        aria-label={label}
        role='tablist'
        className={cn(
          'relative flex w-full items-stretch p-0.5',
          compact
            ? 'h-7 rounded-lg bg-gray-3'
            : rounded
              ? 'h-9 rounded-[10px] bg-gray-2'
              : 'h-9 rounded-full border border-gray-3 bg-gray-2',
        )}
      >
        <motion.div
          initial={false}
          transition={{ damping: 32, stiffness: 420, type: 'spring' }}
          aria-hidden
          animate={{
            left: `calc(${(activeIndex / count) * 100}% + 2px)`,
            width: `calc(${100 / count}% - 4px)`,
          }}
          className={cn(
            'pointer-events-none absolute inset-y-0.5 bg-surface-contrast shadow-sm',
            compact
              ? 'rounded-md'
              : rounded
                ? 'rounded-lg'
                : 'rounded-full border border-gray-3',
          )}
        />

        {options.map((option) => {
          const isActive = String(option.id) === String(value.id)
          return (
            <button
              aria-selected={isActive}
              key={String(option.id)}
              role='tab'
              type='button'
              className={cn(
                'relative z-10 flex flex-1 items-center justify-center gap-1.5 px-2 text-[12px] transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-primary-4',
                compact
                  ? 'rounded-md'
                  : rounded
                    ? 'rounded-lg'
                    : 'rounded-full',
                isActive
                  ? compact || rounded
                    ? 'font-semibold text-gray-13'
                    : 'font-semibold text-primary-10'
                  : compact
                    ? 'font-medium text-gray-12 hover:text-gray-13'
                    : 'font-semibold text-gray-10 hover:text-gray-12',
              )}
              onClick={() => onChange(option)}
            >
              {option.icon ? (
                <Icon className='size-3.5 shrink-0' name={option.icon} />
              ) : null}
              {option.name}
              {option.count !== undefined && (
                <span
                  className={cn(
                    'flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-11 font-bold',
                    option.count > 0
                      ? 'bg-green-9 text-white'
                      : 'bg-gray-4 text-gray-11',
                  )}
                >
                  {option.count}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

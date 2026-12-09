import { motion } from 'motion/react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Option {
  id: number | string
  name: string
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
  onChange: (value: Option) => void
}

export default function InputSegmentedControl({
  className,
  label,
  options,
  shape = 'pill',
  value,
  onChange,
}: Props) {
  const rounded = shape === 'rounded'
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
          'relative flex h-9 w-full items-stretch p-0.5',
          rounded
            ? 'rounded-[10px] bg-gray-2'
            : 'rounded-full border border-gray-3 bg-gray-2',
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
            rounded ? 'rounded-lg' : 'rounded-full border border-gray-3',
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
                'relative z-10 flex flex-1 items-center justify-center gap-1.5 px-2 text-[12px] font-semibold transition-colors duration-200 outline-none focus-visible:ring-2 focus-visible:ring-primary-4',
                rounded ? 'rounded-lg' : 'rounded-full',
                isActive
                  ? rounded
                    ? 'text-gray-13'
                    : 'text-primary-10'
                  : 'text-gray-10 hover:text-gray-12',
              )}
              onClick={() => onChange(option)}
            >
              {option.icon ? (
                <Icon className='size-3.5 shrink-0' name={option.icon} />
              ) : null}
              {option.name}
            </button>
          )
        })}
      </div>
    </div>
  )
}

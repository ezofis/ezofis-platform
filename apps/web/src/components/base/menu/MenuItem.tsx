import type { ReactNode } from 'react'
import { Menu as Base } from '@mantine/core'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  label: string
  className?: string
  /** Optional second line under the label, in smaller grey text. */
  description?: string
  disabled?: boolean
  icon?: string
  iconClass?: string
  leftSection?: ReactNode
  rightSection?: ReactNode
  suffixIcon?: string
  suffixIconClass?: string
  onClick?: () => void
}

const MenuItem = ({
  className,
  description,
  disabled,
  icon,
  iconClass,
  label,
  leftSection,
  rightSection,
  suffixIcon,
  suffixIconClass,
  onClick,
}: Props) => {
  return (
    <Base.Item
      // Two-line items (label + description) need more than the fixed one-line height.
      className={cn(description && '!h-auto py-2', className)}
      disabled={disabled}
      leftSection={
        leftSection ??
        (icon && (
          <Icon
            className={cn('size-4 shrink-0 transition-colors', iconClass)}
            height={16}
            name={icon}
            width={16}
          />
        ))
      }
      rightSection={
        rightSection ??
        (suffixIcon && (
          <Icon
            className={cn('size-4 shrink-0 transition-colors', suffixIconClass)}
            height={16}
            name={suffixIcon}
            width={16}
          />
        ))
      }
      onClick={onClick}
    >
      {description ? (
        <span className='flex flex-col gap-0.5'>
          <span className='font-medium text-gray-13'>{label}</span>
          <span className='text-12/4 whitespace-nowrap text-gray-10'>
            {description}
          </span>
        </span>
      ) : (
        label
      )}
    </Base.Item>
  )
}

MenuItem.displayName = 'MenuItem'
export default MenuItem

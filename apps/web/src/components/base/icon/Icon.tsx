import { Icon as Base } from '@iconify/react'
import { forwardRef, type SVGProps } from 'react'
import AiBrandIcon, {
  type AiBrandIconVariant,
} from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'

interface Props extends SVGProps<SVGSVGElement> {
  name: string
  className?: string
  title?: string
  variant?: AiBrandIconVariant
}

const Icon = forwardRef<SVGSVGElement, Props>(
  ({ className, name, variant = 'outline-purple', ...props }, ref) => {
    if (!name || typeof name !== 'string') return null

    if (
      name === 'aibrand' ||
      name === 'ai-brand' ||
      name === 'ezofis:ai' ||
      name === 'tabler:sparkles' ||
      name === 'lucide:sparkles'
    ) {
      return (
        <AiBrandIcon
          alt={props.title ?? 'AI Brand'}
          className={cn('inline-block size-4 shrink-0', className)}
          variant={variant}
        />
      )
    }

    if (
      name === 'brand:quickbooks' ||
      name === 'logos:quickbooks' ||
      name === 'simple-icons:quickbooks'
    ) {
      return (
        <svg
          className={cn('inline-block size-4 shrink-0', className)}
          fill='none'
          viewBox='0 0 24 24'
          xmlns='http://www.w3.org/2000/svg'
        >
          {/* QuickBooks mark: green circle with the white "qb" letters. */}
          <circle cx='12' cy='12' fill='#2CA01C' r='12' />
          <path
            d='M10.8 8.6H8.9a3.4 3.4 0 0 0 0 6.8M10.8 8.6v10M13.2 15.4h1.9a3.4 3.4 0 0 0 0-6.8M13.2 5.4v10'
            stroke='white'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeWidth='1.6'
          />
        </svg>
      )
    }

    if (name === 'brand:google-sheets' || name === 'logos:google-sheets') {
      // Google Sheets mark: green sheet with a folded corner and a white table.
      return (
        <svg
          className={cn('inline-block size-4 shrink-0', className)}
          fill='none'
          viewBox='0 0 24 24'
          xmlns='http://www.w3.org/2000/svg'
        >
          <path
            d='M14.5 1.5H5.5A1.5 1.5 0 0 0 4 3v18a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 21V7z'
            fill='#0F9D58'
          />
          <path d='M14.5 1.5V7H20z' fill='#87CEAC' />
          <path
            d='M7.5 10.5h9v8h-9zM7.5 13.17h9M7.5 15.83h9M11 10.5v8'
            stroke='white'
            strokeWidth='1.2'
          />
        </svg>
      )
    }

    if (
      name === 'brand:sap' ||
      name === 'logos:sap' ||
      name === 'simple-icons:sap'
    ) {
      return (
        <svg
          className={cn('inline-block size-4 shrink-0', className)}
          fill='none'
          viewBox='0 0 24 24'
          xmlns='http://www.w3.org/2000/svg'
        >
          <path
            d='M2 6C2 4.89543 2.89543 4 4 4H20C21.1046 4 22 4.89543 22 6V18C22 19.1046 21.1046 20 20 20H4C2.89543 20 2 19.1046 2 18V6Z'
            fill='#008FD3'
          />
          <path
            d='M6.5 15L8.2 9H9.8L11.5 15H10.1L9.7 13.5H8.3L7.9 15H6.5ZM8.6 12.3H9.4L9 10.7L8.6 12.3ZM12.2 15V9H14.5C15.5 9 16.2 9.6 16.2 10.5C16.2 11.2 15.7 11.7 14.9 11.9C15.8 12.1 16.4 12.7 16.4 13.6C16.4 14.5 15.6 15 14.5 15H12.2ZM13.5 11.4H14.3C14.8 11.4 15.1 11.1 15.1 10.6C15.1 10.1 14.8 9.9 14.3 9.9H13.5V11.4ZM13.5 14.1H14.4C15 14.1 15.3 13.8 15.3 13.3C15.3 12.8 15 12.5 14.4 12.5H13.5V14.1Z'
            fill='white'
          />
        </svg>
      )
    }

    return (
      <Base
        className={cn('inline-block size-4 shrink-0 text-inherit', className)}
        icon={name}
        ref={ref}
        {...(props as any)}
      />
    )
  },
)

Icon.displayName = 'Icon'
export default Icon

import { useLingui } from '@lingui/react/macro'
import { Fragment } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { SettingsBreadcrumbItem } from '../helpers/settingsBreadcrumbs'

type Props = {
  items: SettingsBreadcrumbItem[]
  onNavigate?: (key: string) => void
}

export default function SettingsBreadcrumbs({ items, onNavigate }: Props) {
  const { t } = useLingui()
  if (!items?.length) return null

  const localizeLabel = (label: string) => {
    switch (label) {
      case 'Settings':
        return t`Settings`
      case 'Folders':
        return t`Folders`
      case 'User Management':
        return t`User Management`
      case 'Roles & Permissions':
        return t`Roles & Permissions`
      case 'Group Management':
        return t`Group Management`
      case 'Folder Configuration':
        return t`Folder Configuration`
      case 'Form Configuration':
      case 'Forms':
        return t`Forms`
      case 'Workflow Configuration':
      case 'Workflows':
        return t`Workflows`
      case 'Portal Configuration':
        return t`Portal Configuration`
      case 'Branding':
        return t`Branding`
      case 'Audit & Monitoring':
      case 'Audit & Logs':
        return t`Audit & Logs`
      case 'Credit Usage':
        return t`Credit Usage`
      case 'Playground API':
        return t`Playground API`
      case 'Accounts Payable':
      case 'Accounts payable':
        return label
      default:
        return label
    }
  }

  return (
    <nav
      aria-label={t`Breadcrumb`}
      className='flex min-w-0 items-center gap-2 text-15/5 font-semibold'
    >
      {items.map((item, index) => {
        const isLast = index === items.length - 1
        const isClickable = Boolean(item.key && !isLast && onNavigate)
        const label = localizeLabel(item.label)
        // Phone: only the current page, with the one before it as a back arrow.
        const isParent = index === items.length - 2
        const hideOnPhone = !isLast && !(isParent && isClickable)

        return (
          <Fragment key={`${item.label}-${index}`}>
            {index > 0 ? (
              <Icon
                className={cn('shrink-0 text-gray-8', 'max-md:hidden')}
                name='lucide:chevron-right'
              />
            ) : null}

            {isClickable ? (
              <button
                aria-label={label}
                type='button'
                className={cn(
                  'truncate text-gray-10 transition hover:text-primary-9 hover:underline',
                  hideOnPhone && 'max-md:hidden',
                  isParent && 'max-md:shrink-0 max-md:p-1',
                )}
                onClick={() => onNavigate?.(item.key!)}
              >
                {isParent ? (
                  <>
                    <Icon className='md:hidden' name='lucide:chevron-left' />
                    <span className='max-md:hidden'>{label}</span>
                  </>
                ) : (
                  label
                )}
              </button>
            ) : (
              <span
                className={cn(
                  'truncate',
                  isLast ? 'text-gray-13' : 'text-gray-10',
                  hideOnPhone && 'max-md:hidden',
                )}
              >
                {label}
              </span>
            )}
          </Fragment>
        )
      })}
    </nav>
  )
}

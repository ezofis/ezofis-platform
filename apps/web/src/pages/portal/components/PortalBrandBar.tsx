import type { ReactNode } from 'react'
import type { PortalConfig } from '@/pages/settings/helpers/portalConfigStorage'
import {
  isDarkHeaderColor,
  isPortalHeaderColor,
} from '@/pages/portal/helpers/portalHeaderTheme'
import cn from '@/utils/cn'

type Props = {
  children?: ReactNode
  className?: string
  portal: PortalConfig
}

// Top of the portal sign-in page: the portal's own logo and name on the banner
// color chosen in Portal Configuration → Branding (same bar as after sign-in);
// never the EZOFIS mark.
const PortalBrandBar = ({ children, className, portal }: Props) => {
  const logo = portal.branding?.headerLogo || ''
  const headerColor = isPortalHeaderColor(portal.branding?.headerColor)
    ? portal.branding.headerColor
    : ''
  // Banner text color: the one chosen, else white on a dark banner
  const headerTextColor = isPortalHeaderColor(portal.branding?.headerTextColor)
    ? portal.branding.headerTextColor
    : headerColor && isDarkHeaderColor(headerColor)
      ? '#ffffff'
      : ''
  const onDark = Boolean(headerTextColor)

  return (
    <header
      className={cn(
        'flex min-h-14 items-center justify-between gap-3 px-6 py-3',
        className,
      )}
      style={{
        ...(headerColor ? { backgroundColor: headerColor } : {}),
        ...(headerTextColor ? { color: headerTextColor } : {}),
      }}
    >
      <div className='flex min-w-0 items-center gap-3'>
        {logo ? (
          <img
            alt=''
            className='h-9 w-auto max-w-40 shrink-0 object-contain object-left'
            src={logo}
          />
        ) : null}
        <span
          className={cn(
            'truncate text-15 font-semibold',
            onDark ? 'text-inherit' : 'text-gray-13',
          )}
        >
          {portal.name?.trim() || portal.branding?.brandName?.trim() || ''}
        </span>
      </div>
      {/* Buttons in the bar (theme switcher) follow the banner text color */}
      <div className={cn(onDark && '[&_button]:!text-inherit')}>{children}</div>
    </header>
  )
}

export default PortalBrandBar

import type { ReactNode } from 'react'
import type { PortalConfig } from '@/pages/settings/helpers/portalConfigStorage'
import cn from '@/utils/cn'

type Props = {
  children?: ReactNode
  className?: string
  portal: PortalConfig
}

// Top of the portal sign-in page: the portal's own logo (Portal Configuration →
// Branding) and name, on the plain page background (no banner color here);
// never the EZOFIS mark.
const PortalBrandBar = ({ children, className, portal }: Props) => {
  const logo = portal.branding?.headerLogo || ''

  return (
    <header
      className={cn(
        'flex min-h-14 items-center justify-between gap-3 px-6 py-3',
        className,
      )}
    >
      <div className='flex min-w-0 items-center gap-3'>
        {logo ? (
          <img
            alt=''
            className='h-9 w-auto max-w-40 shrink-0 object-contain object-left'
            src={logo}
          />
        ) : null}
        <span className='truncate text-15 font-semibold text-gray-13'>
          {portal.name?.trim() || portal.branding?.brandName?.trim() || ''}
        </span>
      </div>
      {children}
    </header>
  )
}

export default PortalBrandBar

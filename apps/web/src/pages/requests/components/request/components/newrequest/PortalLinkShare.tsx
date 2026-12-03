import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { PortalShareLink } from '@/pages/portal/helpers/portalLinks'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import copyText from '@/pages/settings/components/mcp/copyText'
import PortalSharePanel from './PortalSharePanel'

const PortalLinkPill = ({ link }: { link: PortalShareLink }) => {
  const { t } = useLingui()
  const [isSharing, setIsSharing] = useState(false)

  return (
    <li className='flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-[var(--gray-4)] bg-surface pr-0.5 pl-2 transition-colors hover:border-[var(--primary-7)]'>
      <Icon
        className='size-3.5 shrink-0 text-[var(--primary-9)]'
        name='lucide:globe'
      />
      <span
        className='min-w-0 truncate text-12 font-medium text-[var(--gray-13)]'
        title={link.url}
      >
        {link.name}
      </span>
      <span className='h-3.5 w-px shrink-0 bg-[var(--gray-4)]' aria-hidden />
      <IconButton
        ariaLabel={t`Copy link`}
        className='shrink-0'
        icon='lucide:copy'
        size='xs'
        tooltip={t`Copy link`}
        type='button'
        variant='ghost'
        onClick={() =>
          void copyText(link.url, t`Portal URL copied`, t`Could not copy URL`)
        }
      />
      <Popover
        opened={isSharing}
        position='bottom'
        width={340}
        target={
          <IconButton
            aria-expanded={isSharing}
            ariaLabel={t`Share`}
            className='shrink-0'
            icon='tabler:user-share'
            size='xs'
            type='button'
            variant={isSharing ? 'subtle' : 'ghost'}
            onClick={() => setIsSharing((opened) => !opened)}
          />
        }
      >
        <PortalSharePanel link={link} onClose={() => setIsSharing(false)} />
      </Popover>
    </li>
  )
}

// Copy or share the link of each portal connected to this workflow
const PortalLinkShare = ({ links }: { links: PortalShareLink[] }) => {
  const { t } = useLingui()

  return (
    <ul
      aria-label={t`Share the portal link`}
      className='animate-in fade-in relative z-10 flex max-h-[62px] w-full flex-col items-center gap-1.5 overflow-y-auto duration-300'
    >
      {links.map((link) => (
        <PortalLinkPill key={link.id} link={link} />
      ))}
    </ul>
  )
}

PortalLinkShare.displayName = 'PortalLinkShare'
export default PortalLinkShare

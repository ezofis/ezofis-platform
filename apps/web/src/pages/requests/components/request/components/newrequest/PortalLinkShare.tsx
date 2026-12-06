import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { PortalShareLink } from '@/pages/portal/helpers/portalLinks'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import Popover from '@/components/base/Popover'
import copyText from '@/pages/settings/components/mcp/copyText'
import PortalSharePanel from './PortalSharePanel'

const PortalLinkRow = ({ link }: { link: PortalShareLink }) => {
  const { t } = useLingui()
  const [isSharing, setIsSharing] = useState(false)
  const portalName = link.name

  return (
    <li className='flex items-center gap-1 rounded-xl border border-[var(--gray-4)] bg-surface py-1 pr-1 pl-2.5 transition-colors hover:border-[var(--primary-7)]'>
      <span className='flex min-w-0 flex-1 items-center gap-1.5'>
        <Icon
          className='size-3.5 shrink-0 text-[var(--primary-9)]'
          name='lucide:globe'
        />
        <span
          className='min-w-0 truncate text-12 font-medium text-[var(--gray-13)]'
          title={link.url}
        >
          {t`Portal: ${portalName}`}
        </span>
      </span>
      <IconButton
        ariaLabel={t`Copy link`}
        className='shrink-0'
        icon='lucide:copy'
        size='sm'
        tooltip={t`Copy link`}
        type='button'
        variant='ghost'
        onClick={() =>
          void copyText(link.url, t`Portal URL copied`, t`Could not copy URL`)
        }
      />
      <Popover
        opened={isSharing}
        // Beside the card: below or above it the box does not fit
        position='left'
        width={460}
        target={
          <IconButton
            aria-expanded={isSharing}
            ariaLabel={t`Invite by email`}
            className='shrink-0'
            icon='tabler:user-share'
            size='sm'
            tooltip={t`Invite by email`}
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

// For someone else to fill: copy or email the link of each portal connected to
// this workflow
const PortalLinkShare = ({ links }: { links: PortalShareLink[] }) => {
  const { t } = useLingui()

  return (
    <section className='animate-in fade-in flex w-full flex-col gap-2.5 rounded-2xl border border-[var(--gray-3)] bg-surface p-3 shadow-sm duration-300'>
      <div className='flex items-center gap-2.5'>
        <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-3)] text-[var(--primary-9)]'>
          <Icon className='size-4' name='lucide:send' />
        </span>
        <span className='min-w-0'>
          <h3 className='text-13/5 font-semibold text-[var(--gray-13)]'>
            {t`Send to someone else to fill`}
          </h3>
          <p className='text-11/4 text-[var(--gray-10)]'>
            {t`For people outside your organisation. They fill it in a portal.`}
          </p>
        </span>
      </div>
      <ul className='ez-scrollbar flex max-h-[132px] flex-col gap-1.5 overflow-y-auto'>
        {links.map((link) => (
          <PortalLinkRow key={link.id} link={link} />
        ))}
      </ul>
    </section>
  )
}

PortalLinkShare.displayName = 'PortalLinkShare'
export default PortalLinkShare

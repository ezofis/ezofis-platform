import type { PortalPageExtra } from '@/api/v6/portals'
import Icon from '@/components/base/icon/Icon'

/** The text and link blocks a portal shows on its home. Text is shown as written. */
const PortalHomePages = ({ pages }: { pages?: PortalPageExtra[] }) => {
  if (!pages?.length) return null

  return (
    <div className='mb-4 flex flex-col gap-3'>
      {pages.map((page) =>
        page.kind === 'link' && page.settings.url?.startsWith('https://') ? (
          <a
            className='flex items-center gap-2 text-13 font-medium text-primary-11 hover:underline'
            href={page.settings.url}
            key={page.page_id}
            rel='noopener noreferrer'
            target='_blank'
          >
            <Icon className='size-4' name='lucide:external-link' />
            {page.title}
          </a>
        ) : page.kind === 'content' ? (
          <section key={page.page_id}>
            <h2 className='text-15 font-semibold text-gray-13'>{page.title}</h2>
            <p className='text-13 whitespace-pre-wrap text-gray-11'>
              {page.settings.markdown}
            </p>
          </section>
        ) : null,
      )}
    </div>
  )
}

PortalHomePages.displayName = 'PortalHomePages'
export default PortalHomePages

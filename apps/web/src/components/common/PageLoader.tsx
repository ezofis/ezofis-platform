/**
 * Shown while a page is still loading (its files or data), so the screen is never blank in between: for example right
 * after "Activate workspace", while the app starts up and opens the first setup page. Plain markup on purpose: it must
 * paint before any icon set or font has loaded.
 */
const PageLoader = () => (
  <div
    aria-label='Loading'
    className='flex min-h-[60vh] w-full flex-1 items-center justify-center'
    role='status'
  >
    <div className='size-8 animate-spin rounded-full border-[3px] border-primary-4 border-t-primary-9' />
  </div>
)

PageLoader.displayName = 'PageLoader'
export default PageLoader

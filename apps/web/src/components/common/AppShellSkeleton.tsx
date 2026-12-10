import cn from '@/utils/cn'

/**
 * The app's outline (sidebar, top bar, page header, cards) in grey, shown while the signed-in app starts: after
 * sign-in, on a reload, and while the app shell's code loads. The real layout then appears in the same places instead
 * of a blank page with a spinner. Same shapes as the boot splash in index.html (#boot-splash.shell), so nothing jumps
 * when one replaces the other. Plain markup on purpose: it must paint before any icon set or font has loaded. No logo:
 * white-label sites must not show an EZOFIS brand here.
 */
const Block = ({ className }: { className: string }) => (
  <div className={cn('animate-pulse rounded-md bg-gray-3', className)} />
)

const AppShellSkeleton = () => (
  <div
    aria-busy='true'
    aria-label='Loading'
    className='fixed inset-0 z-200 flex bg-surface'
    role='status'
  >
    {/* Sidebar: icons only, from 1280 px up like the real one. */}
    <div className='hidden w-14 shrink-0 flex-col items-center gap-1.5 border-r border-gray-3 pt-3 xl:flex'>
      <Block className='mb-3 size-8 rounded-lg' />
      {Array.from({ length: 6 }, (_, i) => (
        <Block className='size-9' key={i} />
      ))}
    </div>
    <div className='flex min-w-0 flex-1 flex-col'>
      {/* Top bar */}
      <div className='flex h-14 shrink-0 items-center justify-between border-b border-gray-3 bg-gray-1 px-4'>
        <Block className='h-3.5 w-28' />
        <div className='flex items-center gap-3'>
          {Array.from({ length: 4 }, (_, i) => (
            <Block className='size-6 rounded-full' key={i} />
          ))}
          <Block className='size-8 rounded-full' />
        </div>
      </div>
      {/* Page */}
      <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-4 pt-3'>
        <div className='flex items-start justify-between gap-4'>
          <div className='flex flex-col gap-2'>
            <Block className='h-4 w-40' />
            <Block className='h-3 w-64 max-w-[50vw]' />
          </div>
          <Block className='h-9 w-48 max-w-[35vw]' />
        </div>
        <div className='flex gap-2'>
          {Array.from({ length: 5 }, (_, i) => (
            <Block className='h-7 w-24 rounded-full' key={i} />
          ))}
        </div>
        <div className='grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6'>
          {Array.from({ length: 6 }, (_, i) => (
            <Block className='h-24' key={i} />
          ))}
        </div>
        <div className='grid min-h-0 flex-1 grid-cols-1 gap-4 pb-6 lg:grid-cols-3'>
          <Block className='min-h-48 lg:col-span-2' />
          <Block className='hidden min-h-48 lg:block' />
        </div>
      </div>
    </div>
  </div>
)

AppShellSkeleton.displayName = 'AppShellSkeleton'
export default AppShellSkeleton

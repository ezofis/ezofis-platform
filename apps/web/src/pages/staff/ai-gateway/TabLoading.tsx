import Skeleton from '@/components/base/Skeleton'
import { card } from './styles'

type Props = { cards?: number; rows?: number }

/** What a staff console tab shows while its data loads: the title, optional cards, and table rows in the final layout. */
const TabLoading = ({ cards = 0, rows = 6 }: Props) => (
  <div aria-busy='true' className='space-y-4' role='status'>
    <div className='space-y-2'>
      <Skeleton className='h-6 w-48' />
      <Skeleton className='h-4 w-96 max-w-full' />
    </div>
    {cards > 0 && (
      <div className='grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6'>
        {Array.from({ length: cards }, (_, i) => (
          <Skeleton className='h-[104px] rounded-xl' key={i} />
        ))}
      </div>
    )}
    <div className={card}>
      <Skeleton className='h-[46px] rounded-none rounded-t-xl' />
      <div className='space-y-3 p-4'>
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton className='h-9' key={i} />
        ))}
      </div>
    </div>
  </div>
)

TabLoading.displayName = 'TabLoading'
export default TabLoading

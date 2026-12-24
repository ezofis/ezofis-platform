import Skeleton from '@/components/base/Skeleton'
import { card } from '../ai-gateway/styles'

type Props = { cards?: number; rows?: number }

/** What a tenant tab shows while its data loads: stat cards and table rows in the final layout. */
const TenantTabLoading = ({ cards = 0, rows = 5 }: Props) => (
  <div aria-busy='true' className='space-y-4' role='status'>
    {cards > 0 && (
      <div className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
        {Array.from({ length: cards }, (_, i) => (
          <Skeleton className='h-[76px] rounded-xl' key={i} />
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

TenantTabLoading.displayName = 'TenantTabLoading'
export default TenantTabLoading

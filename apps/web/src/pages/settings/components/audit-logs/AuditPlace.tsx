import { Icon } from '@iconify/react'
import type { AuditEventRow } from '@/api/v6/auditLogs'
import { auditPlace } from './auditLabels'

export default function AuditPlace({
  event,
}: {
  event: Pick<AuditEventRow, 'place' | 'placeType'>
}) {
  const place = auditPlace(event)
  if (!place) return <span className='text-gray-9'>-</span>
  return (
    <span className='flex min-w-0 items-center gap-1.5 text-gray-12'>
      <Icon
        className='shrink-0 text-gray-10'
        height={14}
        icon={place.icon}
        width={14}
      />
      <span className='truncate'>{place.name}</span>
    </span>
  )
}

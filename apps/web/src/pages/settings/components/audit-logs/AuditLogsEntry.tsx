import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getAuditStatus } from '@/api/v6/auditLogs'
import AuditMonitoring from '../AuditMonitoring'
import AuditLogs from './AuditLogs'

/**
 * Settings › Audit & Monitoring entry: the new Audit & Logs page once the customer has a log database
 * (AuditLogDatabase:Enabled on the API), otherwise the old Event Log page.
 */
export default function AuditLogsEntry({ onBack }: { onBack?: () => void }) {
  const { t } = useLingui()
  const status = useQuery({
    queryFn: getAuditStatus,
    queryKey: ['audit-logs', 'status'],
    retry: false,
    staleTime: 60_000,
  })

  if (status.isLoading)
    return (
      <div className='flex h-full items-center justify-center text-13 text-gray-9'>
        {t`Loading…`}
      </div>
    )
  if (status.data?.enabled)
    return <AuditLogs status={status.data} onBack={onBack} />
  return <AuditMonitoring onBack={onBack} />
}

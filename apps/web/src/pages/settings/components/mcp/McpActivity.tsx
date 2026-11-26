import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import useMcpLabels from './useMcpLabels'

interface Props {
  /** Opens Audit & Monitoring, where every change is logged. */
  onOpenAudit?: () => void
}

/** The last 100 MCP calls in the organization (design 4.4). Tenant Admins only. */
export default function McpActivity({ onOpenAudit }: Props) {
  const { t } = useLingui()
  const labels = useMcpLabels()
  const activity = useQuery({
    queryKey: mcpKeys.activity,
    retry: false,
    queryFn: () => mcpApi.activity(100),
  })
  const rows = activity.data ?? []

  return (
    <section aria-label={t`Recent MCP activity`} className='space-y-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-14 font-semibold text-gray-12'>{t`Recent MCP activity`}</h2>
        <div className='flex gap-2'>
          <Button
            color='gray'
            label={t`Refresh`}
            size='xs'
            variant='outline'
            onClick={() => void activity.refetch()}
          />
          {onOpenAudit ? (
            <Button
              color='gray'
              label={t`Open Audit & Monitoring`}
              size='xs'
              variant='ghost'
              onClick={onOpenAudit}
            />
          ) : null}
        </div>
      </div>
      {activity.isLoading ? (
        <Skeleton className='h-24' />
      ) : activity.isError ? (
        <p className='text-13 text-gray-11'>{t`Could not load the activity.`}</p>
      ) : rows.length === 0 ? (
        <p className='text-13 text-gray-10'>{t`No MCP calls yet.`}</p>
      ) : (
        <div className='max-h-96 overflow-auto rounded-xl border border-gray-4'>
          <Table data-testid='mcp-activity'>
            <thead>
              <tr>
                <Th>{t`When`}</Th>
                <Th>{t`Who`}</Th>
                <Th>{t`Tool`}</Th>
                <Th>{t`Result`}</Th>
                <Th>{t`Client`}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a, i) => (
                <tr key={`${a.at}-${a.tool}-${i}`}>
                  <Td>{labels.date(a.at)}</Td>
                  <Td>{a.user}</Td>
                  <Td className='font-mono text-12'>{a.tool}</Td>
                  <Td>{labels.result(a.status)}</Td>
                  <Td>{a.client || '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </section>
  )
}

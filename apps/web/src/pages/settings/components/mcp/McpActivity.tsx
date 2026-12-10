import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import Button from '@/components/base/button/Button'
import Skeleton from '@/components/base/Skeleton'
import Table from '@/components/base/table/Table'
import Td from '@/components/base/table/Td'
import Th from '@/components/base/table/Th'
import McpSection from './McpSection'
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
    <McpSection
      description={t`Every call a coding assistant made to EZOFIS.`}
      title={t`Recent MCP activity`}
      flush
      actions={
        <>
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
              variant='outline'
              onClick={onOpenAudit}
            />
          ) : null}
        </>
      }
    >
      {activity.isLoading ? (
        <Skeleton className='h-24' />
      ) : activity.isError ? (
        <p className='px-4 py-3 text-13 text-gray-11'>{t`Could not load the activity.`}</p>
      ) : rows.length === 0 ? (
        <p className='px-4 py-3 text-13 text-gray-10'>{t`No MCP calls yet.`}</p>
      ) : (
        // No inner vertical scroll: the page scrolls, so the table has no clipped rows or scrollbar gutter.
        <div className='overflow-x-auto'>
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
                  <Td>{a.tool}</Td>
                  <Td>{labels.result(a.status)}</Td>
                  <Td>{a.client || '—'}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </McpSection>
  )
}

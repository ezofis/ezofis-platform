import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getGatewayOverview } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Card from '@/components/base/Card'
import { formatMs, percent } from './helpers'

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className='rounded-lg border border-gray-3 bg-surface px-4 py-3'>
    <div className='text-12 text-gray-10'>{label}</div>
    <div className='text-20/7 font-semibold text-gray-13'>{value}</div>
  </div>
)

const OverviewTab = () => {
  const { t } = useLingui()
  const { data, error, isLoading } = useQuery({
    queryFn: getGatewayOverview,
    queryKey: ['staff', 'ai-gateway', 'overview'],
    refetchInterval: 15_000,
    retry: false,
  })

  if (isLoading) return null
  if (error || !data) {
    return (
      <Alert
        text={t`The AI service did not answer. Check that the gateway admin key is set on both the API and the AI service.`}
        variant='red'
      />
    )
  }

  const { stats } = data
  const { checked, escalated, failed } = data.answer_checks
  const models = Object.entries(stats.by_model ?? {})

  return (
    <div className='space-y-4'>
      {!data.burgr.configured && (
        <Alert
          text={t`Burgr is not configured (no API key). Requests use the catalog order.`}
          variant='red'
        />
      )}
      {data.burgr.status.breaker_open && (
        <Alert
          text={t`Burgr stopped answering, so it is skipped for a short time and the default order is used.`}
          variant='red'
        />
      )}
      <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
        <Stat label={t`Recent calls`} value={String(stats.calls)} />
        <Stat
          label={t`Failed`}
          value={`${stats.failed ?? 0} (${percent(stats.failed, stats.calls)})`}
        />
        <Stat
          label={t`Used a fallback`}
          value={`${stats.fell_back ?? 0} (${percent(stats.fell_back, stats.calls)})`}
        />
        <Stat
          label={t`Needed a retry`}
          value={`${stats.retried ?? 0} (${percent(stats.retried, stats.calls)})`}
        />
        <Stat label={t`Used a pin`} value={String(stats.pinned ?? 0)} />
        <Stat
          label={t`Burgr skipped or down`}
          value={String(stats.burgr_skipped_or_down ?? 0)}
        />
        <Stat label={t`Median time`} value={formatMs(stats.p50_ms)} />
        <Stat label={t`Slowest 5%`} value={formatMs(stats.p95_ms)} />
      </div>
      <p className='text-12 text-gray-10'>
        {t`Based on the last calls since the AI service started (up to 1,000). Prompts and answers are never kept here.`}
      </p>

      <Card title={t`Which models answered`}>
        {models.length === 0 ? (
          <p className='text-13 text-gray-10'>{t`No calls yet.`}</p>
        ) : (
          <ul className='space-y-1'>
            {models.map(([name, count]) => (
              <li className='flex justify-between text-13' key={name}>
                <span className='text-gray-12'>{name}</span>
                <span className='text-gray-10'>
                  {count} ({percent(count, stats.calls)})
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={t`Our own models`}>
        <table className='w-full text-left text-13'>
          <thead className='text-12 text-gray-10'>
            <tr>
              <th className='pb-2 font-medium'>{t`Burgr entry`}</th>
              <th className='pb-2 font-medium'>{t`Model`}</th>
              <th className='pb-2 font-medium'>{t`Address`}</th>
              <th className='pb-2 font-medium'>{t`Key`}</th>
            </tr>
          </thead>
          <tbody>
            {data.private_boxes.map((box) => (
              <tr className='border-t border-gray-3' key={box.key}>
                <td className='py-2 text-gray-12'>{box.key}</td>
                <td className='py-2'>{box.model}</td>
                <td className='py-2'>{box.address}</td>
                <td className='py-2'>
                  <Badge
                    color={box.has_key ? 'green' : 'red'}
                    label={box.has_key ? t`set` : t`missing`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card title={t`Smart retry (answer checks)`}>
        <p className='text-13 text-gray-12'>
          {t`Checked ${checked}, failed ${failed}, escalated ${escalated}.`}
        </p>
        {Object.keys(data.answer_checks.reasons).length > 0 && (
          <p className='mt-1 text-12 text-gray-10'>
            {Object.entries(data.answer_checks.reasons)
              .map(([reason, count]) => `${reason}: ${count}`)
              .join(' · ')}
          </p>
        )}
      </Card>
    </div>
  )
}

OverviewTab.displayName = 'OverviewTab'
export default OverviewTab

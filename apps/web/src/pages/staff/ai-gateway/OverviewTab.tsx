import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { getGatewayDecisions, getGatewayOverview } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import cn from '@/utils/cn'
import { formatMs, percent } from './helpers'
import { card, h2, muted } from './styles'
import TabLoading from './TabLoading'

const tones = { gold: 'text-gold-11', none: 'text-gray-13', red: 'text-red-11' }

const Kpi = ({
  label,
  share,
  tone = 'none',
  value,
}: {
  label: string
  share?: string
  tone?: keyof typeof tones
  value: string
}) => (
  <div className={cn(card, 'px-5 py-5')}>
    <div className='text-14 text-gray-11'>{label}</div>
    <div className='mt-3 flex items-baseline gap-2'>
      <span
        className={cn('text-[28px] leading-tight font-semibold', tones[tone])}
      >
        {value}
      </span>
      {share && <span className='text-13 text-gray-10'>{share}</span>}
    </div>
  </div>
)

type Props = { onOpenDecisions: () => void }

/** Staff console → AI gateway → Overview: the counters, which models answered, and what needs attention. */
const OverviewTab = ({ onOpenDecisions }: Props) => {
  const { t } = useLingui()
  const { data, error, isLoading } = useQuery({
    queryFn: getGatewayOverview,
    queryKey: ['staff', 'ai-gateway', 'overview'],
    refetchInterval: 15_000,
    retry: false,
  })
  const problems = useQuery({
    enabled: Boolean(data),
    queryKey: ['staff', 'ai-gateway', 'attention'],
    refetchInterval: 15_000,
    retry: false,
    queryFn: () => getGatewayDecisions({ limit: 5, onlyProblems: true }),
  })

  if (isLoading) return <TabLoading cards={7} rows={4} />
  if (error || !data) {
    return (
      <Alert
        text={t`The AI service did not answer. Check that the gateway admin key is set on both the API and the AI service.`}
        variant='red'
      />
    )
  }

  const { stats } = data
  const calls = stats.calls
  const models = Object.entries(stats.by_model ?? {}).sort(
    (a, b) => b[1] - a[1],
  )
  const missingKeys = data.private_boxes.filter((b) => !b.has_key).length
  const items = problems.data?.decisions ?? []
  const missingText = t`Key missing`
  const missingTitle = t`${missingKeys} own models have no key`

  return (
    <section className='space-y-4'>
      <h2 className={h2}>{t`Overview`}</h2>
      <div className='grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6'>
        <Kpi label={t`Recent calls`} value={String(calls)} />
        <Kpi
          label={t`Failed`}
          share={percent(stats.failed, calls)}
          tone='red'
          value={String(stats.failed ?? 0)}
        />
        <Kpi
          label={t`Used a fallback`}
          share={percent(stats.fell_back, calls)}
          tone='gold'
          value={String(stats.fell_back ?? 0)}
        />
        <Kpi
          label={t`Needed a retry`}
          share={percent(stats.retried, calls)}
          tone='gold'
          value={String(stats.retried ?? 0)}
        />
        <Kpi
          label={t`Used a pin`}
          share={percent(stats.pinned, calls)}
          value={String(stats.pinned ?? 0)}
        />
        <Kpi
          label={t`Own-model calls`}
          share={percent(stats.own_model_calls, calls)}
          value={String(stats.own_model_calls ?? 0)}
        />
        <Kpi label={t`Median time`} value={formatMs(stats.p50_ms)} />
        <Kpi label={t`Slowest 5%`} value={formatMs(stats.p95_ms)} />
      </div>
      <p className={muted}>
        {t`Based on the last calls since the AI service started (up to 1,000). Prompts and answers are never kept here.`}
      </p>

      <div className='grid gap-4 lg:grid-cols-2'>
        <div className={card}>
          <div className='border-b border-gray-3 px-5 py-4'>
            <h3 className={h2}>{t`Which models answered`}</h3>
          </div>
          <div className='space-y-4 px-5 py-4'>
            {models.length === 0 && <p className={muted}>{t`No calls yet.`}</p>}
            {models.map(([name, count]) => (
              <div key={name}>
                <div className='flex justify-between text-14'>
                  <span className='font-medium text-gray-13'>{name}</span>
                  <span className='text-gray-10'>
                    {count} · {percent(count, calls)}
                  </span>
                </div>
                <div className='mt-1.5 h-2 rounded-full bg-gray-3'>
                  <div
                    className='h-2 rounded-full bg-primary-9'
                    style={{
                      width: `${calls ? Math.min(100, (count / calls) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className={card}>
          <div className='flex items-center justify-between border-b border-gray-3 px-5 py-4'>
            <h3 className={h2}>{t`Needs attention`}</h3>
            <button
              className='text-13 font-semibold text-primary-11 underline'
              type='button'
              onClick={onOpenDecisions}
            >
              {t`All decisions`}
            </button>
          </div>
          <div className='divide-y divide-gray-3'>
            {items.length === 0 && missingKeys === 0 && (
              <p
                className={cn(muted, 'px-5 py-4')}
              >{t`Nothing needs attention.`}</p>
            )}
            {items.map((d) => (
              <div
                className='flex items-start gap-3 px-5 py-3.5'
                key={`${d.ts}-${d.intent}`}
              >
                <Badge
                  color={d.ok ? 'gold' : 'red'}
                  label={d.ok ? t`Fallback` : t`Failed`}
                />
                <div className='min-w-0'>
                  <div className='text-14 font-semibold text-gray-13'>
                    {d.intent ?? '-'}
                    {d.tenant_id ? ` · ${d.tenant_id}` : ''}
                  </div>
                  <div className={muted}>{d.models_tried.join(' → ')}</div>
                </div>
              </div>
            ))}
            {missingKeys > 0 && (
              <div className='flex items-start gap-3 px-5 py-3.5'>
                <Badge color='gold' label={missingText} />
                <div className='text-14 font-semibold text-gray-13'>
                  {missingTitle}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

OverviewTab.displayName = 'OverviewTab'
export default OverviewTab

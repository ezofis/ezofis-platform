import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import {
  type GatewayDecision,
  getGatewayDecisions,
  getGatewayTenant,
} from '@/api/v6/staff'
import cn from '@/utils/cn'
import { formatMs, percent } from '../ai-gateway/helpers'
import { card, h2, muted, td, th } from '../ai-gateway/styles'
import TenantTabLoading from './TenantTabLoading'

const tones = {
  gold: 'text-orange-11',
  none: 'text-gray-13',
  red: 'text-red-11',
}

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
  <div className={cn(card, 'px-4 py-3.5')}>
    <div className='text-12 text-gray-10'>{label}</div>
    <div className='mt-1 flex items-baseline gap-2'>
      <span
        className={cn('text-[24px] leading-tight font-semibold', tones[tone])}
      >
        {value}
      </span>
      {share && <span className='text-12 text-gray-10'>{share}</span>}
    </div>
  </div>
)

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : undefined
}

/** One tenant's recent calls, from the AI service's own record of its decisions (no prompts or answers are kept). */
const TenantUsage = ({ tenantId }: { tenantId: string }) => {
  const { t } = useLingui()
  const calls = useQuery({
    queryKey: ['staff', 'tenant-usage', tenantId],
    refetchInterval: 20_000,
    retry: false,
    queryFn: () => getGatewayDecisions({ limit: 1000, tenant: tenantId }),
  })
  const detail = useQuery({
    queryKey: ['staff', 'tenant', tenantId],
    retry: false,
    queryFn: () => getGatewayTenant(tenantId),
  })

  if (calls.isLoading) return <TenantTabLoading cards={4} rows={4} />
  const rows: GatewayDecision[] = calls.data?.decisions ?? []
  const total = rows.length
  const failed = rows.filter((d) => !d.ok).length
  const fellBack = rows.filter((d) => d.fell_back).length
  const med = median(rows.map((d) => d.total_ms ?? 0))

  const names = new Map(
    (detail.data?.inference_points ?? []).map((p) => [p.slug, p.name]),
  )
  const byModel = new Map<string, number>()
  const byPoint = new Map<string, { calls: number; failed: number }>()
  for (const d of rows) {
    if (d.model_used)
      byModel.set(d.model_used, (byModel.get(d.model_used) ?? 0) + 1)
    const k = d.intent ?? '-'
    const cur = byPoint.get(k) ?? { calls: 0, failed: 0 }
    byPoint.set(k, {
      calls: cur.calls + 1,
      failed: cur.failed + (d.ok ? 0 : 1),
    })
  }
  const models = [...byModel.entries()].sort((a, b) => b[1] - a[1])
  const points = [...byPoint.entries()].sort((a, b) => b[1].calls - a[1].calls)

  // The last seven days, oldest first, counted from the calls the service still remembers.
  const day = 86_400
  const startOfToday = Math.floor(Date.now() / 1000 / day) * day
  const days = Array.from({ length: 7 }, (_, i) => startOfToday - (6 - i) * day)
  const perDay = days.map(
    (s) => rows.filter((d) => d.ts >= s && d.ts < s + day).length,
  )
  const peak = Math.max(1, ...perDay)

  if (total === 0) {
    return (
      <div className={cn(card, 'px-5 py-12 text-center')}>
        <p className='text-14 font-medium text-gray-12'>{t`No calls from this customer yet`}</p>
        <p className={muted}>
          {t`Calls appear here after the AI service handles them. The list starts empty each time the service restarts.`}
        </p>
      </div>
    )
  }

  return (
    <div className='space-y-4'>
      <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
        <Kpi label={t`Calls made`} value={String(total)} />
        <Kpi
          label={t`Failed calls`}
          share={percent(failed, total)}
          tone='red'
          value={String(failed)}
        />
        <Kpi
          label={t`Used a fallback`}
          share={percent(fellBack, total)}
          tone='gold'
          value={String(fellBack)}
        />
        <Kpi label={t`Median time`} value={formatMs(med)} />
      </div>
      <p className={muted}>
        {t`Based on this customer's last calls since the AI service started (up to 1,000). Prompts and answers are never kept here.`}
      </p>

      <div className='grid items-start gap-4 lg:grid-cols-2'>
        <section className={card}>
          <div className='border-b border-gray-3 px-5 py-3.5'>
            <h3 className={h2}>{t`Calls per day`}</h3>
          </div>
          <div className='flex h-[160px] items-end gap-3 px-5 py-4'>
            {days.map((s, i) => (
              <div
                className='flex h-full flex-1 flex-col items-center justify-end gap-1.5'
                key={s}
              >
                <div
                  className='w-full max-w-[34px] rounded-t bg-primary-9'
                  title={`${perDay[i]}`}
                  style={{
                    height: `${Math.max(2, (perDay[i] / peak) * 100)}%`,
                  }}
                />
                <span className='text-11 text-gray-10'>
                  {new Date(s * 1000).toLocaleDateString(undefined, {
                    weekday: 'short',
                  })}
                </span>
              </div>
            ))}
          </div>
        </section>
        <section className={card}>
          <div className='border-b border-gray-3 px-5 py-3.5'>
            <h3 className={h2}>{t`Which models answered`}</h3>
          </div>
          <div className='space-y-3 px-5 py-4'>
            {models.map(([name, n]) => (
              <div key={name}>
                <div className='flex justify-between text-14'>
                  <span className='font-semibold text-gray-13'>{name}</span>
                  <span className='text-gray-10'>
                    {n} · {percent(n, total)}
                  </span>
                </div>
                <div className='mt-1.5 h-2 rounded-full bg-primary-3'>
                  <div
                    className='h-2 rounded-full bg-primary-9'
                    style={{ width: `${(n / total) * 100}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-3.5'>
          <h3 className={h2}>{t`Usage by inference point`}</h3>
        </div>
        <div className='overflow-x-auto'>
          <table className='w-full'>
            <thead>
              <tr>
                <th className={th}>{t`Inference point`}</th>
                <th className={th}>{t`Calls`}</th>
                <th className={th}>{t`Failed`}</th>
              </tr>
            </thead>
            <tbody>
              {points.map(([slug, v]) => (
                <tr key={slug}>
                  <td className={`${td} font-semibold text-gray-13`}>
                    {names.get(slug) ?? slug}
                  </td>
                  <td className={td}>{v.calls}</td>
                  <td className={td}>{v.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

TenantUsage.displayName = 'TenantUsage'
export default TenantUsage

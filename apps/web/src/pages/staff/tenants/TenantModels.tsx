import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { getGatewayTenant, type InferencePoint } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import cn from '@/utils/cn'
import { formatMs } from '../ai-gateway/helpers'
import { card, h2, muted, td, th } from '../ai-gateway/styles'
import { routeLabels, sourceLabel } from './helpers'
import InferencePointPanel from './InferencePointPanel'
import PolicyCard from './PolicyCard'
import TenantTabLoading from './TenantTabLoading'

const sourceColor = { agent: 'green', system: 'gray', tenant: 'blue' } as const

/** Models and routing for one tenant: the failover chain it gets, each inference point's route, and its gateway policy. */
const TenantModels = ({ tenantId }: { tenantId: string }) => {
  const { t } = useLingui()
  const [selected, setSelected] = useState<null | string>(null)
  const detail = useQuery({
    queryKey: ['staff', 'tenant', tenantId],
    refetchInterval: 20_000,
    retry: false,
    queryFn: () => getGatewayTenant(tenantId),
  })

  if (detail.isLoading) return <TenantTabLoading rows={6} />
  if (detail.error || !detail.data) {
    return (
      <Alert
        text={t`This customer's models could not be read. Check that the AI service is running.`}
        variant='red'
      />
    )
  }
  const d = detail.data
  const point: InferencePoint | undefined =
    d.inference_points.find((p) => p.slug === selected) ?? undefined
  const own = d.tenant_default
  const chain = [
    {
      help: t`Answers every standard request.`,
      label: t`Primary model`,
      tag: own ? t`Customer default` : t`Default`,
      tone: 'blue' as const,
      value: own?.model.label,
    },
    {
      help: t`Tried automatically when the primary fails.`,
      label: t`Fallback 1`,
      tag: t`If it fails or times out`,
      tone: 'orange' as const,
      value: own?.fallbacks[0]?.label,
    },
    {
      help: t`Tried when fallback 1 also fails.`,
      label: t`Fallback 2`,
      tag: t`Last resort`,
      tone: 'gray' as const,
      value: own?.fallbacks[1]?.label,
    },
  ]

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-4 bg-gray-2 px-4 py-3'>
        <span
          className={muted}
        >{t`Changes only affect AI requests made for this customer.`}</span>
        <Badge
          color={own ? 'purple' : 'gray'}
          label={own ? t`Customer default set` : t`Inheriting system defaults`}
        />
      </div>

      <div>
        <h3
          className={cn(h2, 'mb-3')}
        >{t`Multi-tier failover routing chain`}</h3>
        <div className='grid gap-4 md:grid-cols-3'>
          {chain.map((c) => (
            <div
              className='rounded-xl border border-gray-4 bg-gray-1 p-4'
              key={c.label}
            >
              <div className='mb-2.5 flex items-center justify-between gap-2'>
                <span className='text-11 font-bold tracking-wide text-gray-11 uppercase'>
                  {c.label}
                </span>
                <Badge color={c.tone} label={c.tag} />
              </div>
              <div className='flex h-9 items-center rounded-md border border-gray-4 bg-surface px-3 text-14 text-gray-12'>
                {c.value ?? t`None`}
              </div>
              <p className={cn(muted, 'mt-2.5')}>{c.help}</p>
            </div>
          ))}
        </div>
      </div>

      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Inference points`}</h3>
          <p className={muted}>
            {t`The model comes from the first of: this inference point, the customer default, the system default.`}
          </p>
        </div>
        <div className='overflow-x-auto'>
          <table className='w-full'>
            <thead>
              <tr>
                <th className={th}>{t`Inference point`}</th>
                <th className={th}>{t`Model and fallbacks`}</th>
                <th className={th}>{t`Comes from`}</th>
                <th className={th}>{t`Last call`}</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody>
              {d.inference_points.map((row) => (
                <tr key={row.slug}>
                  <td className={td}>
                    <div className='font-semibold text-gray-13'>{row.name}</div>
                    <div className='font-mono text-11 text-gray-10'>
                      {row.slug}
                    </div>
                  </td>
                  <td className={td}>
                    <div className='font-semibold text-gray-13'>
                      {row.model.label}
                    </div>
                    <div className='text-13 text-gray-10'>
                      {row.fallbacks.length > 0
                        ? routeLabels(row).slice(1).join(' → ')
                        : t`No fallback set`}
                    </div>
                  </td>
                  <td className={td}>
                    <Badge
                      color={sourceColor[row.source]}
                      label={sourceLabel(row.source)}
                    />
                  </td>
                  <td className={`${td} text-gray-11`}>
                    {row.recent
                      ? `${row.recent.model_used ?? t`failed`} · ${formatMs(row.recent.total_ms)}`
                      : '-'}
                  </td>
                  <td className={`${td} text-right`}>
                    <Button
                      label={t`Edit route`}
                      size='sm'
                      variant='outline'
                      onClick={() => setSelected(row.slug)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {point && (
        <InferencePointPanel
          detail={d}
          key={`${d.tenant.id}-${point.slug}-${point.model.slug}-${point.fallbacks.map((f) => f.slug).join(',')}`}
          point={point}
        />
      )}

      <PolicyCard
        detail={d}
        key={`${d.tenant.id}-${d.policy.map((p) => String(p.tenant_value)).join('|')}`}
      />
    </div>
  )
}

TenantModels.displayName = 'TenantModels'
export default TenantModels

import { useLingui } from '@lingui/react/macro'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { type GatewayDecision, getGatewayDecisions } from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'
import { type DecisionResult, decisionResult, formatMs } from './helpers'
import { card, h2, muted, td, th } from './styles'
import TabLoading from './TabLoading'

type Filter = 'all' | 'failed' | 'fallbacks' | 'pins'

const resultColor: Record<DecisionResult, BadgeColor> = {
  'failed': 'red',
  'fell back': 'gold',
  'ok': 'green',
  'retried': 'gold',
}

const keep = (d: GatewayDecision, filter: Filter) =>
  filter === 'all' ||
  (filter === 'fallbacks' && d.fell_back) ||
  (filter === 'failed' && !d.ok) ||
  (filter === 'pins' && Boolean(d.burgr_pinned))

/** Staff console → AI gateway → Decisions: which model was picked for each recent call, who decided, and how it went. */
const DecisionsTab = () => {
  const { t } = useLingui()
  const [filter, setFilter] = useState<Filter>('all')
  const [tenant, setTenant] = useState('')
  const { data, error, isLoading } = useQuery({
    placeholderData: keepPreviousData,
    queryKey: ['staff', 'ai-gateway', 'decisions', tenant.trim()],
    refetchInterval: 15_000,
    retry: false,
    queryFn: () =>
      getGatewayDecisions({ limit: 200, tenant: tenant.trim() || undefined }),
  })

  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: t`All` },
    { id: 'fallbacks', label: t`Fallbacks` },
    { id: 'failed', label: t`Failed` },
    { id: 'pins', label: t`Pins` },
  ]
  const rows = (data?.decisions ?? []).filter((d) => keep(d, filter))

  const decidedBy = (d: GatewayDecision) =>
    d.burgr_pinned
      ? t`Pinned choice`
      : d.burgr_status === 'ok'
        ? t`Router`
        : t`Catalog order`
  const resultLabel: Record<DecisionResult, string> = {
    'failed': t`Failed`,
    'fell back': t`Used fallback`,
    'ok': t`Answered`,
    'retried': t`Retried`,
  }

  if (error)
    return <Alert text={t`The AI service did not answer.`} variant='red' />
  if (isLoading) return <TabLoading />

  return (
    <section className={cn(card, 'overflow-hidden')}>
      <div className='flex flex-wrap items-center justify-between gap-3 px-5 py-4'>
        <div className='min-w-0 flex-1 basis-64'>
          <h2 className={h2}>{t`Recent routing decisions`}</h2>
          <p className={muted}>
            {t`Which model was picked for each call and why. Prompts and answers are never stored.`}
          </p>
        </div>
        <div className='ml-auto flex flex-wrap items-center gap-3'>
          <div className='w-56'>
            <InputText
              aria-label={t`Customer (tenant id)`}
              placeholder={t`Filter by tenant id`}
              value={tenant}
              clearable
              onChange={setTenant}
            />
          </div>
          <div
            aria-label={t`Filter`}
            className='inline-flex overflow-hidden rounded-lg border border-gray-5 bg-surface'
            role='group'
          >
            {filters.map((f) => (
              <button
                aria-pressed={filter === f.id}
                key={f.id}
                type='button'
                className={cn(
                  'h-[34px] border-r border-gray-4 px-3.5 text-13 font-medium last:border-r-0',
                  filter === f.id
                    ? 'bg-primary-9 text-white'
                    : 'text-gray-12 hover:bg-gray-2',
                )}
                onClick={() => setFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className='overflow-x-auto border-t border-gray-4'>
        <table className='w-full min-w-[760px]'>
          <thead>
            <tr>
              <th className={th}>{t`Time`}</th>
              <th className={th}>{t`Inference point`}</th>
              <th className={th}>{t`Customer`}</th>
              <th className={th}>{t`Chosen model`}</th>
              <th className={th}>{t`Decided by`}</th>
              <th className={th}>{t`Result`}</th>
              <th className={th}>{t`Took`}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d, i) => {
              const result = decisionResult(d)
              return (
                <tr key={`${d.ts}-${i}`}>
                  <td className={`${td} whitespace-nowrap text-gray-11`}>
                    {new Date(d.ts * 1000).toLocaleTimeString()}
                  </td>
                  <td className={`${td} font-semibold text-gray-13`}>
                    {d.intent ?? '-'}
                  </td>
                  <td className={td}>{d.tenant_id ?? '-'}</td>
                  <td className={td}>
                    {d.models_tried.length > 1
                      ? d.models_tried.join(' → ')
                      : (d.model_used ?? d.models_tried[0] ?? '-')}
                  </td>
                  <td className={`${td} text-gray-11`}>{decidedBy(d)}</td>
                  <td className={td}>
                    <Badge
                      color={
                        d.burgr_pinned && result === 'ok'
                          ? 'blue'
                          : resultColor[result]
                      }
                      label={
                        d.burgr_pinned && result === 'ok'
                          ? t`Used a pin`
                          : resultLabel[result]
                      }
                    />
                    {d.error_types && d.error_types.length > 0 && (
                      <div className='mt-1 text-12 text-gray-10'>
                        {[...new Set(d.error_types)].join(', ')}
                      </div>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap text-gray-11`}>
                    {formatMs(d.total_ms)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className='border-t border-gray-3 px-5 py-12 text-center'>
            <p className='text-14 font-medium text-gray-12'>{t`No calls to show yet`}</p>
            <p className={muted}>
              {t`Calls appear here after the AI service handles them. The list starts empty each time the service restarts.`}
            </p>
          </div>
        )}
      </div>
    </section>
  )
}

DecisionsTab.displayName = 'DecisionsTab'
export default DecisionsTab

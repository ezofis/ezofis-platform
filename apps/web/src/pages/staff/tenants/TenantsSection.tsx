import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import {
  getGatewayTenant,
  getGatewayTenants,
  type InferencePoint,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputSelect from '@/components/base/inputs/InputSelect'
import Title from '@/components/base/Title'
import cn from '@/utils/cn'
import { formatMs } from '../ai-gateway/helpers'
import AgentBuilderSetupCard from './AgentBuilderSetupCard'
import DeleteTenantModal from './DeleteTenantModal'
import { routeLabels, sourceLabel } from './helpers'
import InferencePointPanel from './InferencePointPanel'
import PolicyCard from './PolicyCard'

const sourceColor = { agent: 'green', system: 'gray', tenant: 'blue' } as const

const TenantsSection = () => {
  const { t } = useLingui()
  const [tenantId, setTenantId] = useState<null | string>(null)
  const [selected, setSelected] = useState<null | string>(null)
  const [deleting, setDeleting] = useState(false)

  const tenants = useQuery({
    queryFn: getGatewayTenants,
    queryKey: ['staff', 'tenants'],
    retry: false,
  })
  const detail = useQuery({
    enabled: Boolean(tenantId),
    queryKey: ['staff', 'tenant', tenantId],
    refetchInterval: 20_000,
    retry: false,
    queryFn: () => getGatewayTenant(tenantId as string),
  })

  const options: Option[] = (tenants.data?.tenants ?? []).map((tenant) => ({
    id: tenant.id,
    name: tenant.has_policy ? `${tenant.name} (own policy)` : tenant.name,
    value: tenant.id,
  }))
  const current = options.find((o) => o.id === tenantId) ?? null
  const point: InferencePoint | undefined =
    detail.data?.inference_points.find((p) => p.slug === selected) ??
    detail.data?.inference_points[0]

  return (
    <div className='space-y-4'>
      <div className='flex items-start justify-between gap-4'>
        <Title
          description={t`Choose a customer to see which model each inference point uses, its fallback route, what Burgr would pick, and the customer's gateway policy.`}
          level={3}
          title={t`Tenants and models`}
        />
        <Button
          color='gray'
          icon='lucide:trash-2'
          label={t`Delete tenant`}
          variant='outline'
          onClick={() => setDeleting(true)}
        />
      </div>
      <DeleteTenantModal opened={deleting} onClose={() => setDeleting(false)} />

      {tenants.error && (
        <Alert
          text={t`The tenant list could not be read. Check that the AI service and its model catalog are running.`}
          variant='red'
        />
      )}

      <div className='max-w-md'>
        <InputSelect
          label={t`Customer`}
          options={options}
          placeholder={t`Choose a customer`}
          value={current}
          onChange={(option) => {
            setTenantId(option ? String(option.id) : null)
            setSelected(null)
          }}
        />
      </div>

      {detail.error && (
        <Alert
          text={t`This customer's models could not be read.`}
          variant='red'
        />
      )}

      {detail.data && (
        <>
          <div className='flex flex-wrap items-center gap-2 text-12 text-gray-10'>
            <span>{t`Burgr goal`}</span>
            <Badge color='gray' label={detail.data.effective.goal} />
            <span>{t`Own models`}</span>
            <Badge color='gray' label={detail.data.effective.own_models} />
            {!detail.data.effective.burgr_configured && (
              <Badge color='red' label={t`Burgr is not configured`} />
            )}
          </div>

          <Card title={t`Inference points`}>
            <p className='mb-3 text-12 text-gray-10'>
              {t`The model comes from the first of: this inference point, the customer default, the system default. Burgr may choose a different one per request when it is switched on.`}
            </p>
            <table className='w-full text-left text-13'>
              <thead className='text-12 text-gray-10'>
                <tr>
                  <th className='pb-2 font-medium'>{t`Inference point`}</th>
                  <th className='pb-2 font-medium'>{t`Model and fallbacks`}</th>
                  <th className='pb-2 font-medium'>{t`Comes from`}</th>
                  <th className='pb-2 font-medium'>{t`Last call`}</th>
                </tr>
              </thead>
              <tbody>
                {detail.data.inference_points.map((row) => (
                  <tr
                    key={row.slug}
                    className={cn(
                      'cursor-pointer border-t border-gray-3 align-top hover:bg-gray-2',
                      row.slug === point?.slug && 'bg-primary-2',
                    )}
                    onClick={() => setSelected(row.slug)}
                  >
                    <td className='py-2 pr-3'>
                      <div className='font-medium text-gray-13'>{row.name}</div>
                      <div className='text-12 text-gray-10'>{row.slug}</div>
                    </td>
                    <td className='py-2 pr-3'>
                      {routeLabels(row).join(' → ')}
                    </td>
                    <td className='py-2 pr-3'>
                      <Badge
                        color={sourceColor[row.source]}
                        label={sourceLabel(row.source)}
                      />
                    </td>
                    <td className='py-2 text-12 text-gray-10'>
                      {row.recent
                        ? `${row.recent.model_used ?? t`failed`} · ${formatMs(row.recent.total_ms)}${row.recent.fell_back ? ` · ${t`fell back`}` : ''}`
                        : '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className='mt-2 text-12 text-gray-10'>
              {t`Select a row to manage it.`}
            </p>
          </Card>

          {point && (
            <InferencePointPanel
              detail={detail.data}
              key={`${detail.data.tenant.id}-${point.slug}-${point.model.slug}-${point.fallbacks.map((f) => f.slug).join(',')}`}
              point={point}
            />
          )}

          <AgentBuilderSetupCard
            key={`ab-${detail.data.tenant.id}`}
            tenantId={detail.data.tenant.id}
          />

          <PolicyCard
            detail={detail.data}
            key={`${detail.data.tenant.id}-${detail.data.policy.map((p) => String(p.tenant_value)).join('|')}`}
          />
        </>
      )}
    </div>
  )
}

TenantsSection.displayName = 'TenantsSection'
export default TenantsSection

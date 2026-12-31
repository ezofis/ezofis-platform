import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import {
  getGatewayDecisions,
  getGatewayTenant,
  listOwnModels,
} from '@/api/v6/staff'
import Badge from '@/components/base/Badge'
import cn from '@/utils/cn'
import { card, h2, muted, td, th } from '../ai-gateway/styles'
import TenantByoModels from './TenantByoModels'
import TenantTabLoading from './TenantTabLoading'

/** Our own models as one tenant sees them: its policy, each model's key, and how many of its recent calls used it. */
const TenantOwnModels = ({ tenantId }: { tenantId: string }) => {
  const { t } = useLingui()
  const own = useQuery({
    queryFn: listOwnModels,
    queryKey: ['staff', 'ai-gateway', 'own-models'],
    retry: false,
  })
  const detail = useQuery({
    queryKey: ['staff', 'tenant', tenantId],
    retry: false,
    queryFn: () => getGatewayTenant(tenantId),
  })
  const calls = useQuery({
    queryKey: ['staff', 'tenant-usage', tenantId],
    retry: false,
    queryFn: () => getGatewayDecisions({ limit: 1000, tenant: tenantId }),
  })
  if (own.isLoading) return <TenantTabLoading rows={4} />
  const policy = detail.data?.effective.own_models ?? 'off'
  const allowed = policy !== 'off'
  const used = (model: string) =>
    (calls.data?.decisions ?? []).filter(
      (d) => d.model_used === `openai/${model}`,
    ).length

  return (
    <div className='space-y-4'>
      <TenantByoModels tenantId={tenantId} />

      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Models EZOFIS hosts`}</h3>
          <p className={muted}>
            {t`Policy for this tenant:`} <strong>{policy}</strong>.{' '}
            {t`These are managed under AI gateway.`}
          </p>
        </div>
        <div className='overflow-x-auto'>
          <table className='w-full'>
            <thead>
              <tr>
                <th className={th}>{t`Entry name`}</th>
                <th className={th}>{t`Model`}</th>
                <th className={th}>{t`Address`}</th>
                <th className={th}>{t`Key`}</th>
                <th className={th}>{t`This tenant`}</th>
                <th className={th}>{t`Recent calls`}</th>
              </tr>
            </thead>
            <tbody>
              {(own.data?.models ?? []).map((m) => (
                <tr key={m.id}>
                  <td className={`${td} font-mono text-12 break-all`}>
                    {m.entry}
                  </td>
                  <td className={`${td} font-semibold text-gray-13`}>
                    {m.model}
                  </td>
                  <td className={`${td} font-mono text-12`}>{m.address}</td>
                  <td className={td}>
                    <Badge
                      color={m.has_key ? 'green' : 'red'}
                      label={m.has_key ? t`Key set` : t`missing`}
                    />
                  </td>
                  <td className={td}>
                    <Badge
                      color={
                        allowed && m.enabled && m.has_key ? 'green' : 'gray'
                      }
                      label={
                        allowed && m.enabled && m.has_key
                          ? t`Can be used`
                          : t`Not used`
                      }
                    />
                  </td>
                  <td className={td}>{used(m.model)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {(own.data?.models ?? []).length === 0 && (
            <p
              className={`${muted} px-5 py-5`}
            >{t`No own models are set up yet.`}</p>
          )}
        </div>
      </section>
    </div>
  )
}

TenantOwnModels.displayName = 'TenantOwnModels'
export default TenantOwnModels

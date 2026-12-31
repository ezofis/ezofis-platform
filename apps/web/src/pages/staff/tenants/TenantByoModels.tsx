import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { listTenantByoModels } from '@/api/v6/staff'
import Badge from '@/components/base/Badge'
import cn from '@/utils/cn'
import { card, h2, muted, td, th } from '../ai-gateway/styles'
import TenantTabLoading from './TenantTabLoading'

/** The models this customer brought themselves (added in Agent Builder), for staff to verify. Read only. */
const TenantByoModels = ({ tenantId }: { tenantId: string }) => {
  const { t } = useLingui()
  const byo = useQuery({
    queryKey: ['staff', 'tenant-byo-models', tenantId],
    retry: false,
    queryFn: () => listTenantByoModels(tenantId),
  })
  if (byo.isLoading) return <TenantTabLoading rows={3} />
  const models = byo.data?.models ?? []

  return (
    <section className={cn(card, 'overflow-hidden')}>
      <div className='border-b border-gray-3 px-5 py-4'>
        <h3 className={h2}>{t`Client's own models`}</h3>
        <p className={muted}>
          {t`Added by this tenant in Agent Builder. Keys are never shown.`}
        </p>
      </div>
      <div className='overflow-x-auto'>
        <table className='w-full'>
          <thead>
            <tr>
              <th className={th}>{t`Name`}</th>
              <th className={th}>{t`Provider`}</th>
              <th className={th}>{t`Model`}</th>
              <th className={th}>{t`Address`}</th>
              <th className={th}>{t`Key`}</th>
              <th className={th}>{t`Status`}</th>
              <th className={th}>{t`Last test`}</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.id}>
                <td className={`${td} font-semibold text-gray-13`}>
                  {m.label}
                  {m.is_default && (
                    <span className='ml-2'>
                      <Badge color='blue' label={t`Default`} />
                    </span>
                  )}
                </td>
                <td className={td}>{m.provider}</td>
                <td className={td}>{m.deployment}</td>
                <td className={`${td} font-mono text-12 break-all`}>
                  {m.endpoint}
                </td>
                <td className={td}>
                  <Badge
                    color={m.has_key ? 'green' : 'red'}
                    label={m.has_key ? (m.key_hint ?? t`Key set`) : t`missing`}
                  />
                </td>
                <td className={td}>
                  <Badge
                    color={m.enabled ? 'green' : 'gray'}
                    label={m.enabled ? t`On` : t`Off`}
                  />
                </td>
                <td className={td}>
                  <Badge
                    color={
                      m.last_test_ok === null
                        ? 'gray'
                        : m.last_test_ok
                          ? 'green'
                          : 'red'
                    }
                    label={
                      m.last_test_ok === null
                        ? t`Not tested`
                        : m.last_test_ok
                          ? t`Passed`
                          : t`Failed`
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {models.length === 0 && (
          <p className={`${muted} px-5 py-5`}>
            {byo.error
              ? t`The models could not be read. Check that the AI service is running.`
              : t`This tenant has not added a model of their own.`}
          </p>
        )}
      </div>
    </section>
  )
}

TenantByoModels.displayName = 'TenantByoModels'
export default TenantByoModels

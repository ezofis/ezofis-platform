import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { StaffTenantRow } from '@/api/v6/staff'
import Badge from '@/components/base/Badge'
import cn from '@/utils/cn'
import TenantAgents from './TenantAgents'
import TenantDelete from './TenantDelete'
import TenantLicense, { useTenantLicense } from './TenantLicense'
import TenantModels from './TenantModels'
import TenantOwnModels from './TenantOwnModels'
import TenantUsage from './TenantUsage'

export type DetailTab =
  | 'agents'
  | 'approvals'
  | 'delete'
  | 'keys'
  | 'license'
  | 'models'
  | 'own-models'
  | 'usage'

type Props = {
  hasOverride: boolean
  initialTab?: DetailTab
  row: StaffTenantRow
  onBack: () => void
}

/** One tenant, as in the design: a header and the tabs Usage, Models and routing, Agents, Own models, License, Keys, Delete. */
const TenantDetail = ({
  hasOverride,
  initialTab = 'usage',
  row,
  onBack,
}: Props) => {
  const { t } = useLingui()
  const [tab, setTab] = useState<DetailTab>(initialTab)
  const lic = useTenantLicense(row.id)
  const pendingCount =
    lic.data?.keys.filter((k) => k.status === 'PENDING_APPROVAL').length ?? 0

  const tabs: { id: DetailTab; label: string }[] = [
    { id: 'usage', label: t`Usage` },
    { id: 'models', label: t`Models and routing` },
    { id: 'agents', label: t`Agents` },
    { id: 'own-models', label: t`Own models` },
    { id: 'license', label: t`License` },
    { id: 'keys', label: t`Keys` },
    { id: 'approvals', label: t`Approvals` },
    { id: 'delete', label: t`Delete` },
  ]
  const plan =
    row.subscription === 'paid'
      ? t`Paid`
      : row.subscription === 'expired'
        ? t`Expired`
        : t`Trial`
  return (
    <div className='space-y-4'>
      <nav className='flex items-center gap-2 text-14'>
        <button
          className='font-medium text-primary-9 hover:underline'
          type='button'
          onClick={onBack}
        >
          {`‹ ${t`Tenants`}`}
        </button>
        <span className='text-gray-9'>/</span>
        <span className='font-semibold text-gray-13'>{row.name}</span>
      </nav>

      <section className='rounded-xl border border-gray-4 bg-surface px-6 pt-6'>
        <div className='flex flex-wrap items-center gap-x-3 gap-y-2'>
          <h1 className='mr-1 text-18 leading-7 font-semibold text-gray-13'>
            {row.name}
          </h1>
          <Badge
            color='blue'
            label={row.environment === 'sandbox' ? t`Sandbox` : t`App`}
          />
          <Badge
            color={row.active ? 'green' : 'gold'}
            label={row.active ? t`Active` : t`Suspended`}
          />
          <Badge
            color={hasOverride ? 'purple' : 'gray'}
            label={
              hasOverride ? t`Custom override` : t`Inherits system defaults`
            }
          />
        </div>
        <p className='mt-2 text-13 leading-5 text-gray-10'>
          {plan} · {row.users} {t`users`} · {t`owner`} {row.owner ?? '-'}
        </p>
        <div
          className='mt-4 flex flex-wrap gap-6 border-b border-gray-4'
          role='tablist'
        >
          {tabs.map((x) => (
            <button
              aria-selected={tab === x.id}
              key={x.id}
              role='tab'
              type='button'
              className={cn(
                '-mb-px border-b-2 px-0.5 pb-3 text-13 transition-colors',
                tab === x.id
                  ? 'border-primary-9 font-semibold text-gray-13'
                  : 'border-transparent font-medium text-gray-10 hover:text-gray-13',
              )}
              onClick={() => setTab(x.id)}
            >
              {x.label}
              {x.id === 'approvals' && pendingCount > 0 && (
                <span className='ml-1.5 rounded-full bg-orange-3 px-1.5 text-11 leading-5 font-semibold text-orange-11'>
                  {pendingCount}
                </span>
              )}
            </button>
          ))}
        </div>
        <div className='py-6'>
          {tab === 'usage' && <TenantUsage tenantId={row.id} />}
          {tab === 'models' && <TenantModels tenantId={row.id} />}
          {tab === 'agents' && <TenantAgents tenantId={row.id} />}
          {tab === 'own-models' && <TenantOwnModels tenantId={row.id} />}
          {(tab === 'license' || tab === 'keys' || tab === 'approvals') && (
            <TenantLicense
              active={row.active}
              tenantId={row.id}
              users={row.users}
              view={tab}
              plan={
                row.subscription === 'paid'
                  ? t`Paid`
                  : row.subscription === 'expired'
                    ? t`Expired`
                    : t`Trial`
              }
            />
          )}
          {tab === 'delete' && <TenantDelete row={row} onDeleted={onBack} />}
        </div>
      </section>
    </div>
  )
}

TenantDetail.displayName = 'TenantDetail'
export default TenantDetail

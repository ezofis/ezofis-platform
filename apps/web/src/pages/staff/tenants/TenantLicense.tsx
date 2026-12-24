import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  getLicenseCustomer,
  getLicenseCustomers,
  type LicenseCustomerDetail,
  type LicenseDeployment,
  type LicenseKey,
} from '@/api/v6/licenseCenter'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import cn from '@/utils/cn'
import { card, h2, muted } from '../ai-gateway/styles'
import GenerateKeyModal from '../license/GenerateKeyModal'
import { formatDate } from '../license/helpers'
import KeyTable from '../license/KeyTable'
import TenantTabLoading from './TenantTabLoading'

export type TenantLicenseData = {
  customer: LicenseCustomerDetail['customer']
  deployment: LicenseDeployment
  entity: { entityId: string; legalName: string }
  keys: LicenseKey[]
}

/** Finds the License Center customer whose deployment is this tenant (or its sandbox), with that deployment's keys. */
export const useTenantLicense = (tenantId: string) =>
  useQuery({
    queryKey: ['staff', 'tenant-license', tenantId],
    retry: false,
    queryFn: async (): Promise<null | TenantLicenseData> => {
      const customers = await getLicenseCustomers()
      const details = await Promise.all(
        customers.map((c) => getLicenseCustomer(c.customerId)),
      )
      for (const d of details) {
        for (const e of d.entities) {
          const dep = e.deployments.find(
            (x) => x.tenantId === tenantId || x.sandboxTenantId === tenantId,
          )
          if (dep) {
            return {
              customer: d.customer,
              deployment: dep,
              entity: { entityId: e.entityId, legalName: e.legalName },
              keys: d.keys.filter((k) => k.deploymentId === dep.deploymentId),
            }
          }
        }
      }
      return null
    },
  })

const Stat = ({
  children,
  label,
  tone,
}: {
  children?: React.ReactNode
  label: string
  tone?: string
}) => (
  <div className={cn(card, 'px-4 py-3.5')}>
    <div className='text-11 font-semibold tracking-wide text-gray-10 uppercase'>
      {label}
    </div>
    <div className={cn('mt-1 text-18 font-semibold text-gray-13', tone)}>
      {children}
    </div>
  </div>
)

type Props = {
  active: boolean
  plan: string
  tenantId: string
  users: number
  view: 'approvals' | 'keys' | 'license'
}

/** The License, Keys and Approvals tabs of one tenant, from the License Center. */
const TenantLicense = ({
  active,
  plan: rowPlan,
  tenantId,
  users,
  view,
}: Props) => {
  const { t } = useLingui()
  const q = useTenantLicense(tenantId)
  const [generate, setGenerate] = useState(false)

  if (q.isLoading) return <TenantTabLoading cards={4} rows={2} />
  if (q.error) {
    return (
      <div className={cn(card, 'px-5 py-6')}>
        <p className={muted}>{t`The license could not be read.`}</p>
      </div>
    )
  }
  const data = q.data
  if (!data) {
    if (view !== 'license') {
      return (
        <section className={cn(card, 'overflow-hidden')}>
          <div className='border-b border-gray-3 px-5 py-4'>
            <h3 className={h2}>
              {view === 'keys' ? t`Key history` : t`Keys waiting for approval`}
            </h3>
            {view === 'approvals' && (
              <p
                className={muted}
              >{t`Keys above the plan limit wait here until they are approved.`}</p>
            )}
          </div>
          <p className='px-5 py-6 text-14 text-gray-11'>
            {view === 'keys'
              ? t`No keys have been issued for this tenant yet.`
              : t`Nothing is waiting for this tenant.`}
          </p>
        </section>
      )
    }
    return (
      <div className='space-y-4'>
        <div className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
          <Stat label={t`Plan`}>{rowPlan}</Stat>
          <Stat label={t`Users`}>{users}</Stat>
          <Stat label={t`Expires`}>-</Stat>
          <Stat label={t`Status`}>{active ? t`Active` : t`Suspended`}</Stat>
        </div>
        <p className={muted}>
          {t`No license key has been issued for this tenant, so it follows its trial or subscription settings. Register it as a deployment under License Center to issue keys.`}
        </p>
      </div>
    )
  }
  const { customer, deployment: d, entity, keys } = data
  const l = d.license
  const pending = keys.filter((k) => k.status === 'PENDING_APPROVAL')

  if (view === 'keys') {
    return (
      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Key history`}</h3>
        </div>
        <KeyTable keys={keys} framed />
      </section>
    )
  }
  if (view === 'approvals') {
    return (
      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-4'>
          <h3 className={h2}>{t`Keys waiting for approval`}</h3>
          <p className={muted}>
            {t`Keys above the plan limit wait here until they are approved.`}
          </p>
        </div>
        {pending.length === 0 ? (
          <p
            className={`${muted} px-5 py-5`}
          >{t`Nothing is waiting for this tenant.`}</p>
        ) : (
          <KeyTable keys={pending} framed />
        )}
      </section>
    )
  }

  const seats = l?.maxUsers ?? 0
  const pct = seats > 0 ? Math.min(100, Math.round((users / seats) * 100)) : 0
  const bar =
    pct >= 95 ? 'bg-red-9' : pct >= 80 ? 'bg-orange-9' : 'bg-primary-9'
  const plan = l
    ? l.plan.charAt(0) + l.plan.slice(1).toLowerCase()
    : t`No license`
  const status =
    pending.length > 0
      ? t`Approval pending`
      : l
        ? l.status.charAt(0) + l.status.slice(1).toLowerCase()
        : '-'

  return (
    <div className='space-y-4'>
      <div className='grid grid-cols-2 gap-3 lg:grid-cols-4'>
        <Stat label={t`Plan`}>{plan}</Stat>
        <Stat label={t`Seats used`}>
          {seats > 0 ? `${users} of ${seats} (${pct}%)` : `${users}`}
          {seats > 0 && (
            <div className='mt-2 h-1.5 rounded-full bg-gray-3'>
              <div
                className={cn('h-1.5 rounded-full', bar)}
                style={{ width: `${pct}%` }}
              />
            </div>
          )}
        </Stat>
        <Stat label={t`Expires`}>
          {l?.termEnd ? formatDate(l.termEnd) : '-'}
        </Stat>
        <Stat label={t`Status`}>{status}</Stat>
      </div>
      <p className={muted}>
        {customer.name} · {customer.customerId}
        {customer.contactEmail && ` · ${customer.contactEmail}`}
      </p>

      <section className={cn(card, 'overflow-hidden')}>
        <div className='border-b border-gray-3 px-5 py-3.5'>
          <span className='text-15 font-semibold text-gray-13'>
            {entity.legalName}
          </span>{' '}
          <span className='font-mono text-11 text-gray-10'>
            {entity.entityId}
          </span>
        </div>
        <div className='flex flex-wrap items-center justify-between gap-3 px-5 py-4'>
          <div className='min-w-0'>
            <div className='flex flex-wrap items-center gap-2'>
              <span className='text-14 font-semibold text-gray-13'>
                {d.tenantName ?? d.installationId}
              </span>
              <Badge
                color='gray'
                label={d.mode === 'CLOUD' ? t`Cloud` : t`On-premise`}
              />
              {l && (
                <Badge
                  label={l.status.charAt(0) + l.status.slice(1).toLowerCase()}
                  color={
                    l.status === 'ACTIVE'
                      ? 'green'
                      : l.status === 'TRIAL'
                        ? 'blue'
                        : 'orange'
                  }
                />
              )}
            </div>
            <div className='mt-1 font-mono text-11 text-gray-10'>
              {d.deploymentId} ·{' '}
              {d.mode === 'CLOUD'
                ? `${t`Tenant`} ${d.tenantId}`
                : `${t`Installation`} ${d.installationId}`}
            </div>
            {l && (
              <div className='mt-0.5 text-13 text-gray-11'>
                {plan} · {l.maxUsers} {t`users`}
                {l.termEnd && ` · ${t`until`} ${formatDate(l.termEnd)}`}
              </div>
            )}
          </div>
          <Button
            icon='lucide:key-round'
            label={t`Generate key`}
            onClick={() => setGenerate(true)}
          />
        </div>
      </section>

      <GenerateKeyModal
        deployment={d}
        opened={generate}
        onClose={() => setGenerate(false)}
      />
    </div>
  )
}

TenantLicense.displayName = 'TenantLicense'
export default TenantLicense

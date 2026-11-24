import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  createLicenseDeployment,
  createLicenseEntity,
  getLicenseCustomer,
  type LicenseDeployment,
  searchLicenseTenants,
} from '@/api/v6/licenseCenter'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import GenerateKeyModal from './GenerateKeyModal'
import { formatDate } from './helpers'
import KeyTable from './KeyTable'

/** Dropdowns inside a Modal (z 30000) must sit above it. */
const ABOVE_MODAL = 30010

type Props = { customerId: string; onBack: () => void }

const licenseLine = (d: LicenseDeployment) => {
  const l = d.license
  if (!l) return 'No license'
  const plan = l.plan.charAt(0) + l.plan.slice(1).toLowerCase()
  const credit = l.creditMode === 'FAIR_USAGE' ? ' · Fair Usage' : ''
  const end = l.termEnd ? ` · until ${formatDate(l.termEnd)}` : ''
  return `${plan} · ${l.maxUsers} users${credit}${end}${l.isLegacy ? ' · legacy' : ''}`
}

/** Customer → entities → deployments, with Generate key per deployment and the key history. */
const CustomerDetail = ({ customerId, onBack }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [addEntity, setAddEntity] = useState(false)
  const [entityForm, setEntityForm] = useState({ country: '', legalName: '' })
  const [deployFor, setDeployFor] = useState<null | string>(null)
  const [tenantSearch, setTenantSearch] = useState('')
  const [tenant, setTenant] = useState<Option | null>(null)
  const [generateFor, setGenerateFor] = useState<LicenseDeployment | null>(null)

  const detail = useQuery({
    queryKey: ['license-center', 'customer', customerId],
    queryFn: () => getLicenseCustomer(customerId),
  })
  const tenants = useQuery({
    enabled: Boolean(deployFor) && tenantSearch.trim().length >= 2,
    queryKey: ['license-center', 'tenants', tenantSearch],
    queryFn: () => searchLicenseTenants(tenantSearch),
  })

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['license-center'] })
  const onError = (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, t`Something went wrong`),
      variant: 'error',
    })

  const saveEntity = useMutation({
    mutationFn: () => createLicenseEntity(customerId, entityForm),
    onError,
    onSuccess: () => {
      setAddEntity(false)
      setEntityForm({ country: '', legalName: '' })
      void refresh()
    },
  })
  const saveDeployment = useMutation({
    mutationFn: () =>
      createLicenseDeployment(deployFor!, String(tenant!.value)),
    onError,
    onSuccess: () => {
      setDeployFor(null)
      setTenant(null)
      setTenantSearch('')
      void refresh()
    },
  })

  if (detail.isLoading) return null
  if (detail.error || !detail.data)
    return <Alert text={t`The customer could not be loaded.`} variant='red' />
  const { customer, entities, keys } = detail.data

  const tenantOptions: Option[] = (tenants.data ?? []).map((row) => ({
    description: row.deploymentId
      ? `${t`Already in`} ${row.deploymentId}`
      : `${row.email ?? ''} · ${row.id}`,
    disabled: Boolean(row.deploymentId),
    id: row.id,
    name: row.name,
    value: row.id,
  }))

  return (
    <div className='space-y-4'>
      <div className='flex items-center gap-3'>
        <Button
          icon='lucide:arrow-left'
          label={t`Customers`}
          size='sm'
          variant='ghost'
          onClick={onBack}
        />
      </div>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h3 className='text-17 font-semibold text-gray-13'>
            {customer.name}
          </h3>
          <p className='text-12 text-gray-10'>
            {customer.customerId}
            {customer.region && ` · ${customer.region}`}
            {customer.crmRef && ` · CRM ${customer.crmRef}`}
            {customer.contactEmail && ` · ${customer.contactEmail}`}
          </p>
        </div>
        <Button
          icon='lucide:plus'
          label={t`Add entity`}
          size='sm'
          variant='outline'
          onClick={() => setAddEntity(true)}
        />
      </div>

      {entities.length === 0 && (
        <Alert
          text={t`Add an entity (legal company), then register its App tenant as a deployment.`}
          variant='primary'
        />
      )}

      {entities.map((e) => (
        <Card
          key={e.entityId}
          title={`${e.legalName}${e.country ? ` · ${e.country}` : ''}`}
          right={
            <Button
              icon='lucide:plus'
              label={t`Add deployment`}
              size='xs'
              variant='outline'
              onClick={() => setDeployFor(e.entityId)}
            />
          }
        >
          <p className='mb-2 text-12 text-gray-10'>{e.entityId}</p>
          {e.deployments.length === 0 ? (
            <p className='text-13 text-gray-10'>{t`No deployments yet.`}</p>
          ) : (
            <div className='divide-y divide-gray-3'>
              {e.deployments.map((d) => (
                <div
                  className='flex flex-wrap items-center justify-between gap-2 py-2'
                  key={d.deploymentId}
                >
                  <div className='min-w-0'>
                    <div className='flex items-center gap-2'>
                      <span className='font-medium text-gray-13'>
                        {d.tenantName ?? d.installationId}
                      </span>
                      <Badge
                        color='gray'
                        label={d.mode === 'CLOUD' ? t`Cloud` : t`On-prem`}
                      />
                      {d.license && (
                        <Badge
                          label={d.license.status}
                          color={
                            d.license.status === 'ACTIVE'
                              ? 'green'
                              : d.license.status === 'TRIAL'
                                ? 'blue'
                                : 'orange'
                          }
                        />
                      )}
                    </div>
                    <div className='text-12 text-gray-10'>
                      {d.deploymentId} · {t`Tenant`} {d.tenantId}
                      {d.sandboxTenantId &&
                        ` · ${t`sandbox`} ${d.sandboxTenantId}`}
                    </div>
                    <div className='text-12 text-gray-11'>{licenseLine(d)}</div>
                  </div>
                  <Button
                    icon='lucide:key-round'
                    label={t`Generate key`}
                    size='sm'
                    onClick={() => setGenerateFor(d)}
                  />
                </div>
              ))}
            </div>
          )}
        </Card>
      ))}

      <Card title={t`Key history`}>
        <KeyTable keys={keys} showDeployment />
      </Card>

      <Modal opened={addEntity} width={440} onClose={() => setAddEntity(false)}>
        <div className='space-y-3 p-5'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Add entity`}</h3>
          <InputText
            label={t`Legal name`}
            value={entityForm.legalName}
            required
            onChange={(v) => setEntityForm((f) => ({ ...f, legalName: v }))}
          />
          <InputText
            label={t`Country`}
            value={entityForm.country}
            onChange={(v) => setEntityForm((f) => ({ ...f, country: v }))}
          />
          <div className='flex justify-end gap-2'>
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setAddEntity(false)}
            />
            <Button
              disabled={!entityForm.legalName.trim()}
              label={t`Add`}
              loading={saveEntity.isPending}
              onClick={() => saveEntity.mutate()}
            />
          </div>
        </div>
      </Modal>

      <Modal
        opened={Boolean(deployFor)}
        width={520}
        onClose={() => setDeployFor(null)}
      >
        <div className='space-y-3 p-5'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Add Cloud deployment`}</h3>
          <p className='text-12 text-gray-10'>
            {t`Find the customer's App tenant by name, email or Tenant ID. A sandbox is not registered: it inherits its App tenant's license.`}
          </p>
          <InputText
            label={t`Search tenants`}
            placeholder={t`Name, email or Tenant ID`}
            value={tenantSearch}
            onChange={(v) => {
              setTenantSearch(v)
              setTenant(null)
            }}
          />
          <InputSelect
            dropdownZIndex={ABOVE_MODAL}
            label={t`Tenant`}
            options={tenantOptions}
            value={tenant}
            placeholder={
              tenantSearch.trim().length < 2
                ? t`Type at least 2 characters above`
                : t`Choose a tenant`
            }
            onChange={setTenant}
          />
          <div className='flex justify-end gap-2'>
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setDeployFor(null)}
            />
            <Button
              disabled={!tenant}
              label={t`Add deployment`}
              loading={saveDeployment.isPending}
              onClick={() => saveDeployment.mutate()}
            />
          </div>
        </div>
      </Modal>

      {generateFor && (
        <GenerateKeyModal
          deployment={generateFor}
          key={generateFor.deploymentId}
          opened
          onClose={() => setGenerateFor(null)}
        />
      )}
    </div>
  )
}

CustomerDetail.displayName = 'CustomerDetail'
export default CustomerDetail

import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  createLicenseCustomer,
  decideLicenseApproval,
  getLicenseApprovals,
  getLicenseCustomers,
  getLicenseKeys,
  type KeyEmail,
  type LicenseApprovalRow,
} from '@/api/v6/licenseCenter'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import Title from '@/components/base/Title'
import showToast from '@/components/base/toast/showToast'
import CustomerDetail from './CustomerDetail'
import {
  approvalReasonLabels,
  formatDate,
  keyTypeLabels,
  statusLabels,
  summarizePayload,
} from './helpers'
import IssuedCode from './IssuedCode'
import KeyTable from './KeyTable'

const useErrorToast = () => {
  const { t } = useLingui()
  return (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, t`Something went wrong`),
      variant: 'error',
    })
}

const CustomersTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const onError = useErrorToast()
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState<null | string>(null)
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({
    contactEmail: '',
    crmRef: '',
    name: '',
    region: '',
  })

  const customers = useQuery({
    queryKey: ['license-center', 'customers', search.trim()],
    queryFn: () => getLicenseCustomers(search.trim() || undefined),
  })
  const create = useMutation({
    mutationFn: () => createLicenseCustomer(form),
    onError,
    onSuccess: (c) => {
      setAdding(false)
      setForm({ contactEmail: '', crmRef: '', name: '', region: '' })
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
      setOpen(c.customerId)
    },
  })

  if (open)
    return <CustomerDetail customerId={open} onBack={() => setOpen(null)} />

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-end justify-between gap-3'>
        <div className='w-80'>
          <InputText
            placeholder={t`Search name, CU- id or CRM ref`}
            value={search}
            onChange={setSearch}
          />
        </div>
        <Button
          icon='lucide:plus'
          label={t`New customer`}
          size='sm'
          onClick={() => setAdding(true)}
        />
      </div>
      {customers.error && (
        <Alert text={t`Customers could not be loaded.`} variant='red' />
      )}
      <Card>
        {customers.data?.length === 0 ? (
          <p className='text-13 text-gray-10'>{t`No customers yet. Create one to start issuing keys.`}</p>
        ) : (
          <table className='w-full text-left text-13'>
            <thead className='text-12 text-gray-10'>
              <tr>
                <th className='pb-2 font-medium'>{t`Customer`}</th>
                <th className='pb-2 font-medium'>{t`Region`}</th>
                <th className='pb-2 font-medium'>{t`CRM ref`}</th>
                <th className='pb-2 font-medium'>{t`Entities`}</th>
                <th className='pb-2 font-medium'>{t`Deployments`}</th>
              </tr>
            </thead>
            <tbody>
              {(customers.data ?? []).map((c) => (
                <tr
                  className='cursor-pointer border-t border-gray-3 hover:bg-gray-2'
                  key={c.customerId}
                  onClick={() => setOpen(c.customerId)}
                >
                  <td className='py-2 pr-3'>
                    <div className='font-medium text-gray-13'>{c.name}</div>
                    <div className='text-12 text-gray-10'>{c.customerId}</div>
                  </td>
                  <td className='py-2 pr-3'>{c.region ?? '-'}</td>
                  <td className='py-2 pr-3'>{c.crmRef ?? '-'}</td>
                  <td className='py-2 pr-3'>{c.entities}</td>
                  <td className='py-2'>{c.deployments}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Modal opened={adding} width={460} onClose={() => setAdding(false)}>
        <div className='space-y-3 p-5'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`New customer`}</h3>
          <InputText
            label={t`Name`}
            value={form.name}
            required
            onChange={(v) => setForm((f) => ({ ...f, name: v }))}
          />
          <div className='grid grid-cols-2 gap-3'>
            <InputText
              label={t`Region`}
              value={form.region}
              onChange={(v) => setForm((f) => ({ ...f, region: v }))}
            />
            <InputText
              label={t`CRM reference`}
              value={form.crmRef}
              onChange={(v) => setForm((f) => ({ ...f, crmRef: v }))}
            />
          </div>
          <InputText
            label={t`Admin contact email`}
            value={form.contactEmail}
            onChange={(v) => setForm((f) => ({ ...f, contactEmail: v }))}
          />
          <div className='flex justify-end gap-2'>
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setAdding(false)}
            />
            <Button
              disabled={!form.name.trim()}
              label={t`Create`}
              loading={create.isPending}
              onClick={() => create.mutate()}
            />
          </div>
        </div>
      </Modal>
    </div>
  )
}

const ApprovalsTab = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const onError = useErrorToast()
  const [deciding, setDeciding] = useState<{
    approve: boolean
    row: LicenseApprovalRow
  } | null>(null)
  const [comment, setComment] = useState('')
  const [issued, setIssued] = useState<{
    code: string
    email: KeyEmail | null
    keyId: string
  } | null>(null)

  const approvals = useQuery({
    queryKey: ['license-center', 'approvals'],
    queryFn: () => getLicenseApprovals(),
  })
  const decide = useMutation({
    mutationFn: (d: { approve: boolean; id: string }) =>
      decideLicenseApproval(d.id, d.approve, comment || undefined),
    onError,
    onSuccess: (r) => {
      setDeciding(null)
      setComment('')
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
      if (r.activationCode)
        setIssued({
          code: r.activationCode,
          email: r.email,
          keyId: r.key.keyId,
        })
      else showToast({ message: t`Key rejected.`, variant: 'success' })
    },
  })

  return (
    <div className='space-y-3'>
      {approvals.error && (
        <Alert text={t`Approvals could not be loaded.`} variant='red' />
      )}
      {approvals.data?.length === 0 && (
        <p className='text-13 text-gray-10'>{t`Nothing waiting for approval.`}</p>
      )}
      {(approvals.data ?? []).map((row) => (
        <Card key={row.approval.approvalId}>
          <div className='flex flex-wrap items-start justify-between gap-3'>
            <div className='min-w-0 space-y-1'>
              <div className='flex items-center gap-2'>
                <span className='font-medium text-gray-13'>
                  {row.customerName}
                </span>
                <span className='text-12 text-gray-10'>{row.entityName}</span>
              </div>
              <div className='text-13 text-gray-12'>
                {keyTypeLabels[row.key.type]} ·{' '}
                {summarizePayload(row.key.payload)}
              </div>
              <div className='flex flex-wrap items-center gap-1'>
                {row.approval.reasons.map((r) => (
                  <Badge
                    color='orange'
                    key={r}
                    label={approvalReasonLabels[r] ?? r}
                  />
                ))}
              </div>
              <div className='text-12 text-gray-10'>
                {row.key.keyId} · {t`requested by`} {row.approval.requestedBy} ·{' '}
                {formatDate(row.approval.requestedAt)}
                {row.key.orderRef && ` · ${row.key.orderRef}`}
              </div>
              {row.key.requestContact && (
                <div className='text-12 text-gray-12'>
                  {t`Contact`}: {row.key.requestContact.orgName} ·{' '}
                  <a
                    className='text-primary-9 hover:underline'
                    href={`tel:${row.key.requestContact.phone}`}
                  >
                    {row.key.requestContact.phone}
                  </a>{' '}
                  ·{' '}
                  <a
                    className='text-primary-9 hover:underline'
                    href={`mailto:${row.key.requestContact.email}`}
                  >
                    {row.key.requestContact.email}
                  </a>
                </div>
              )}
            </div>
            <div className='flex gap-2'>
              <Button
                color='red'
                label={t`Reject`}
                size='sm'
                variant='outline'
                onClick={() => setDeciding({ approve: false, row })}
              />
              <Button
                label={t`Approve and sign`}
                size='sm'
                onClick={() => setDeciding({ approve: true, row })}
              />
            </div>
          </div>
        </Card>
      ))}

      <Modal
        opened={Boolean(deciding)}
        width={440}
        onClose={() => setDeciding(null)}
      >
        {deciding && (
          <div className='space-y-3 p-5'>
            <h3 className='text-15 font-semibold text-gray-13'>
              {deciding.approve
                ? t`Approve ${deciding.row.key.keyId}?`
                : t`Reject ${deciding.row.key.keyId}?`}
            </h3>
            <p className='text-13 text-gray-11'>
              {summarizePayload(deciding.row.key.payload)}
            </p>
            <InputText
              label={t`Comment`}
              value={comment}
              onChange={setComment}
            />
            <div className='flex justify-end gap-2'>
              <Button
                label={t`Cancel`}
                variant='outline'
                onClick={() => setDeciding(null)}
              />
              <Button
                color={deciding.approve ? undefined : 'red'}
                label={deciding.approve ? t`Approve and sign` : t`Reject`}
                loading={decide.isPending}
                onClick={() =>
                  decide.mutate({
                    approve: deciding.approve,
                    id: deciding.row.approval.approvalId,
                  })
                }
              />
            </div>
          </div>
        )}
      </Modal>
      <Modal
        opened={Boolean(issued)}
        width={480}
        onClose={() => setIssued(null)}
      >
        {issued && (
          <IssuedCode
            code={issued.code}
            email={issued.email}
            keyId={issued.keyId}
            onClose={() => setIssued(null)}
          />
        )}
      </Modal>
    </div>
  )
}

const statusFilter: Option[] = [
  '',
  'PENDING_APPROVAL',
  'ISSUED',
  'ACTIVATED',
  'REVOKED',
  'REJECTED',
].map((s) => ({
  id: s || 'all',
  name: s ? statusLabels[s as keyof typeof statusLabels] : 'All',
  value: s,
}))

const KeysTab = () => {
  const { t } = useLingui()
  const [status, setStatus] = useState<Option>(statusFilter[0])
  const keys = useQuery({
    queryKey: ['license-center', 'keys', status.value],
    queryFn: () =>
      getLicenseKeys({ status: String(status.value) || undefined }),
  })
  return (
    <div className='space-y-3'>
      <div className='w-60'>
        <InputSelect
          label={t`Status`}
          options={statusFilter}
          value={status}
          onChange={(o) => o && setStatus(o)}
        />
      </div>
      {keys.error && (
        <Alert text={t`Keys could not be loaded.`} variant='red' />
      )}
      <Card>{keys.data && <KeyTable keys={keys.data} showDeployment />}</Card>
    </div>
  )
}

/** Staff console → License Center: customers, key generation, approvals, all keys. */
const LicenseCenterSection = () => {
  const { t } = useLingui()
  const [tab, setTab] = useState<null | string>('customers')
  const pending = useQuery({
    queryKey: ['license-center', 'approvals'],
    queryFn: () => getLicenseApprovals(),
  })
  const count = pending.data?.length ?? 0

  return (
    <div className='space-y-4'>
      <Title
        description={t`Create customers, entities and deployments, generate signed license keys, and approve keys above the set limits.`}
        level={3}
        title={t`License Center`}
      />
      <Tabs value={tab} onChange={setTab}>
        <Tab label={t`Customers`} value='customers' />
        <Tab
          label={count ? `${t`Approvals`} (${count})` : t`Approvals`}
          value='approvals'
        />
        <Tab label={t`Keys`} value='keys' />
      </Tabs>
      {tab === 'customers' && <CustomersTab />}
      {tab === 'approvals' && <ApprovalsTab />}
      {tab === 'keys' && <KeysTab />}
    </div>
  )
}

LicenseCenterSection.displayName = 'LicenseCenterSection'
export default LicenseCenterSection

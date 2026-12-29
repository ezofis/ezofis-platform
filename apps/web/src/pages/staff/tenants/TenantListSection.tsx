import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useDebouncedValue } from '@mantine/hooks'
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useState } from 'react'
import type { Option } from '@/types/option'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  getGatewayTenants,
  listStaffTenants,
  setStaffTenantActive,
  type StaffTenantRow,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Modal from '@/components/base/Modal'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import { card, td, th } from '../ai-gateway/styles'
import { formatDate } from '../license/helpers'
import NewTenantForm from './NewTenantForm'
import TenantDetail, { type DetailTab } from './TenantDetail'

const ALL = 'all'
const opt = (id: string, name: string): Option => ({ id, name, value: id })

/**
 * Staff console → Tenants: every customer tenant with a search and filters (App or Sandbox, status), and a Suspend /
 * Resume switch per tenant. Suspending only switches the tenant off (nobody can sign in or call the API for it);
 * nothing is deleted. Deleting stays in Delete tenants.
 */
/** Cells sit in the middle of the row, next to the two-line tenant name. */
const cell = `${td} !align-middle`

const TenantListSection = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const [environment, setEnvironment] = useState(ALL)
  const [status, setStatus] = useState(ALL)
  const [plan, setPlan] = useState(ALL)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [confirming, setConfirming] = useState<null | string>(null)
  const [creating, setCreating] = useState(false)
  const [searching, setSearching] = useState(false)
  const [open, setOpen] = useState<null | {
    row: StaffTenantRow
    tab: DetailTab
  }>(null)
  const [debounced] = useDebouncedValue(search.trim(), 300)

  const environments = [
    opt(ALL, t`Type`),
    opt('live', t`App`),
    opt('sandbox', t`Sandbox`),
  ]
  const statuses = [
    opt(ALL, t`Status`),
    opt('active', t`Active`),
    opt('suspended', t`Suspended`),
  ]
  const plans = [
    opt(ALL, t`Plan`),
    opt('trial', t`Trial`),
    opt('paid', t`Paid`),
    opt('expired', t`Expired`),
  ]
  // The list takes one status value, so a plan, when picked, is what is sent.
  const sent = plan !== ALL ? plan : status

  const list = useQuery({
    placeholderData: keepPreviousData,
    queryKey: [
      'staff',
      'tenant-list',
      debounced,
      environment,
      sent,
      page,
      pageSize,
    ],
    retry: false,
    queryFn: () =>
      listStaffTenants({
        environment: environment === ALL ? undefined : environment,
        page,
        pageSize,
        search: debounced,
        status: sent === ALL ? undefined : sent,
      }),
  })
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0

  const toggle = useMutation({
    mutationFn: (v: { active: boolean; id: string }) =>
      setStaffTenantActive(v.id, v.active),
    onError: (e: AxiosError) =>
      showToast({
        message: getV6ApiErrorMessage(
          e.response?.data,
          t`Could not change the tenant`,
        ),
        variant: 'error',
      }),
    onSuccess: ({ active, name }) => {
      setConfirming(null)
      void queryClient.invalidateQueries({ queryKey: ['staff', 'tenant-list'] })
      showToast({
        message: active
          ? t`${name} is switched on again.`
          : t`${name} is suspended. Nobody can sign in to it until you resume it.`,
        variant: 'success',
      })
    },
  })

  const reset = () => setPage(1)
  const gateway = useQuery({
    queryFn: getGatewayTenants,
    queryKey: ['staff', 'tenant-list', 'gateway'],
    retry: false,
  })
  const overridden = new Set(
    (gateway.data?.tenants ?? []).filter((x) => x.has_policy).map((x) => x.id),
  )
  const confirmRow = items.find((r) => r.id === confirming)
  const confirmName = confirmRow?.name ?? ''
  const confirmTitle = confirmRow ? t`Suspend ${confirmName}?` : ''
  const moreLabel = (name: string) => t`More actions for ${name}`
  const initials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join('')
      .toUpperCase()

  const download = () => {
    const lines = [
      ['Tenant', 'Owner', 'Type', 'Subscription', 'Users', 'Status', 'Created'],
      ...items.map((r) => [
        r.name,
        r.owner ?? '',
        r.environment,
        r.subscription,
        String(r.users),
        r.active ? 'active' : 'suspended',
        r.createdAtUtc,
      ]),
    ].map((row) => row.map((c) => `"${c.replaceAll('"', '""')}"`).join(','))
    const url = URL.createObjectURL(
      new Blob([lines.join('\n')], { type: 'text/csv' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'tenants.csv'
    a.click()
    URL.revokeObjectURL(url)
  }

  const subscriptionLabel = (row: StaffTenantRow) =>
    row.subscription === 'paid'
      ? t`Paid`
      : row.subscription === 'expired'
        ? t`Expired`
        : t`Trial`

  if (open)
    return (
      <div className='h-full overflow-auto p-4'>
        <TenantDetail
          hasOverride={overridden.has(open.row.id)}
          initialTab={open.tab}
          row={open.row}
          onBack={() => setOpen(null)}
        />
      </div>
    )

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <Modal opened={creating} width={640} onClose={() => setCreating(false)}>
        <NewTenantForm
          onCancel={() => setCreating(false)}
          onCreated={({ name, sandboxNote }) => {
            setCreating(false)
            void queryClient.invalidateQueries({
              queryKey: ['staff', 'tenant-list'],
            })
            showToast({
              message: sandboxNote
                ? t`${name} is created. ${sandboxNote}`
                : t`${name} is created. Give the owner the email and password you set.`,
              variant: 'success',
            })
          }}
        />
      </Modal>

      <div className='p-4'>
        <div className={cn(card, 'flex flex-wrap items-center gap-3 p-4')}>
          <div className='w-40'>
            <InputSelect
              options={environments}
              value={environments.find((o) => o.id === environment) ?? null}
              onChange={(o) => {
                setEnvironment(o ? String(o.id) : ALL)
                reset()
              }}
            />
          </div>
          <div className='w-40'>
            <InputSelect
              options={plans}
              value={plans.find((o) => o.id === plan) ?? null}
              onChange={(o) => {
                setPlan(o ? String(o.id) : ALL)
                reset()
              }}
            />
          </div>
          <div className='w-40'>
            <InputSelect
              options={statuses}
              value={statuses.find((o) => o.id === status) ?? null}
              onChange={(o) => {
                setStatus(o ? String(o.id) : ALL)
                reset()
              }}
            />
          </div>
          {searching && (
            <div className='w-72'>
              <InputText
                loading={list.isFetching && search.trim() !== ''}
                placeholder={t`Search name, owner email or tenant id`}
                value={search}
                clearable
                leftSection={
                  <Icon className='text-gray-9' name='lucide:search' />
                }
                onChange={(v) => {
                  setSearch(v)
                  reset()
                }}
              />
            </div>
          )}
          <div className='ml-auto flex items-center gap-2'>
            <IconButton
              ariaLabel={t`Search`}
              icon='lucide:search'
              variant='outline'
              onClick={() => setSearching((v) => !v)}
            />
            <IconButton
              ariaLabel={t`Refresh`}
              icon='lucide:refresh-cw'
              variant='outline'
              onClick={() => void list.refetch()}
            />
            <IconButton
              ariaLabel={t`Download`}
              icon='lucide:download'
              variant='outline'
              onClick={download}
            />
            <IconButton
              ariaLabel={t`New tenant`}
              icon='lucide:plus'
              onClick={() => setCreating(true)}
            />
          </div>
        </div>
      </div>

      {list.error && (
        <div className='px-4 pt-3'>
          <Alert text={t`The tenant list could not be read.`} variant='red' />
        </div>
      )}

      <div className='min-h-0 flex-1 overflow-auto px-4 pb-4'>
        <div className='overflow-clip rounded-xl border border-gray-4 bg-surface'>
          <table className='w-full border-collapse'>
            <thead className='sticky top-0 z-10 bg-gray-2 shadow-[0_1px_0_0] shadow-gray-4'>
              <tr>
                <th className={`${th} !static !h-10 !bg-gray-2 !text-12`} />
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Tenant`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Type`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Plan`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Users`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`AI gateway`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Status`}</th>
                <th
                  className={`${th} !static !h-10 !bg-gray-2 !text-12`}
                >{t`Created`}</th>
                <th className={`${th} !static !h-10 !bg-gray-2 !text-12`} />
              </tr>
            </thead>
            <tbody>
              {list.isLoading &&
                Array.from({ length: 6 }, (_, i) => (
                  <tr key={`sk-${i}`}>
                    <td className={cell} colSpan={9}>
                      <Skeleton className='h-9' />
                    </td>
                  </tr>
                ))}
              {!list.isLoading && items.length === 0 && (
                <tr>
                  <td
                    className={`${cell} text-center text-gray-10`}
                    colSpan={9}
                  >
                    {t`No tenants match these filters.`}
                  </td>
                </tr>
              )}
              {items.map((row) => (
                <tr key={row.id}>
                  <td className={cell}>
                    <span className='inline-flex size-9 items-center justify-center rounded-full bg-primary-2 text-12 font-semibold text-primary-9'>
                      {initials(row.name)}
                    </span>
                  </td>
                  <td className={cell}>
                    <button
                      className='text-left font-semibold text-gray-13 hover:text-primary-9 hover:underline'
                      type='button'
                      onClick={() => setOpen({ row, tab: 'usage' })}
                    >
                      {row.name}
                    </button>
                    <div className='text-13 break-all text-gray-10'>
                      {row.owner ?? '-'}
                    </div>
                  </td>
                  <td className={cell}>
                    <span className='inline-block rounded-full border border-gray-5 px-3 py-1 text-13 font-medium text-gray-13'>
                      {row.environment === 'sandbox' ? t`Sandbox` : t`App`}
                    </span>
                  </td>
                  <td className={cell}>{subscriptionLabel(row)}</td>
                  <td className={cell}>{row.users}</td>
                  <td className={cell}>
                    <Badge
                      color={overridden.has(row.id) ? 'purple' : 'gray'}
                      label={
                        overridden.has(row.id)
                          ? t`Custom override`
                          : t`System defaults`
                      }
                    />
                  </td>
                  <td className={cell}>
                    <Badge
                      color={row.active ? 'green' : 'gold'}
                      label={
                        row.protected
                          ? t`Protected`
                          : row.active
                            ? t`Active`
                            : t`Suspended`
                      }
                    />
                  </td>
                  <td className={`${cell} whitespace-nowrap text-gray-11`}>
                    {formatDate(row.createdAtUtc)}
                  </td>
                  <td className={`${cell} text-right`}>
                    <Menu
                      position='bottom-end'
                      target={
                        <IconButton
                          ariaLabel={moreLabel(row.name)}
                          icon='lucide:ellipsis'
                          variant='ghost'
                        />
                      }
                    >
                      <MenuItem
                        label={t`Open tenant`}
                        onClick={() => setOpen({ row, tab: 'usage' })}
                      />
                      <MenuItem
                        label={t`License`}
                        onClick={() => setOpen({ row, tab: 'license' })}
                      />
                      <MenuItem
                        label={t`Keys`}
                        onClick={() => setOpen({ row, tab: 'keys' })}
                      />
                      {!row.protected && row.active && (
                        <MenuItem
                          label={t`Suspend`}
                          onClick={() => setConfirming(row.id)}
                        />
                      )}
                      {!row.protected && !row.active && (
                        <MenuItem
                          label={t`Resume`}
                          onClick={() => {
                            setConfirming(row.id)
                            toggle.mutate({ active: true, id: row.id })
                          }}
                        />
                      )}
                      <MenuItem
                        className='text-red-11'
                        label={t`Delete tenant`}
                        onClick={() => setOpen({ row, tab: 'delete' })}
                      />
                    </Menu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {total > 0 && (
        <div className='border-t border-gray-4 bg-surface px-6 py-2'>
          <Pagination
            itemLabel={t`Tenants`}
            page={page}
            pageSize={pageSize}
            totalItems={total}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Suspend`}
        description={t`Nobody can sign in to it until you resume it. Nothing is deleted.`}
        isConfirming={toggle.isPending}
        title={confirmTitle}
        variant='danger'
        opened={
          Boolean(confirmRow) &&
          !toggle.isPending &&
          confirmRow?.active === true
        }
        onCancel={() => setConfirming(null)}
        onConfirm={() =>
          confirmRow && toggle.mutate({ active: false, id: confirmRow.id })
        }
      />
    </div>
  )
}

TenantListSection.displayName = 'TenantListSection'
export default TenantListSection

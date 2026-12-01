import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useDebouncedValue } from '@mantine/hooks'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  deleteTenants,
  previewTenantDeletion,
  searchTenantOwners,
  type TenantDeletionPreview,
  type TenantDeletionReport,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Card from '@/components/base/Card'
import Icon from '@/components/base/icon/Icon'
import InputText from '@/components/base/inputs/InputText'
import Title from '@/components/base/Title'
import { formatDate } from '../license/helpers'

type Props = {
  onBack: () => void
}

const CONFIRM_WORD = 'DELETE'

const envLabel = (env: string) => (env === 'sandbox' ? 'Sandbox' : 'App')

/**
 * Staff console → Tenants and models → Delete tenant, shown in the page (not a popup). Pick an owner email, preview the tenants it owns (with their
 * paired App or Sandbox) and the ones that are kept, type the email or DELETE, then see what was removed.
 */
const DeleteTenantPanel = ({ onBack }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [preview, setPreview] = useState<null | TenantDeletionPreview>(null)
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [report, setReport] = useState<null | TenantDeletionReport>(null)
  const [error, setError] = useState<null | string>(null)
  const [search] = useDebouncedValue(email.trim(), 250)

  const owners = useQuery({
    enabled: !preview && search.length >= 2,
    queryKey: ['staff', 'tenant-owners', search],
    retry: false,
    queryFn: () => searchTenantOwners(search),
  })

  const onError = (e: AxiosError) =>
    setError(
      getV6ApiErrorMessage(e.response?.data, t`The request did not work.`),
    )

  const load = useMutation({
    mutationFn: previewTenantDeletion,
    onError,
    onSuccess: (p) => {
      setError(null)
      setPreview(p)
    },
  })
  const remove = useMutation({
    mutationFn: deleteTenants,
    onError,
    onSuccess: (r) => {
      setError(null)
      setReport(r)
      void queryClient.invalidateQueries({ queryKey: ['staff'] })
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
    },
  })

  const reset = () => {
    setPreview(null)
    setConfirming(false)
    setTyped('')
    setError(null)
  }
  const startOver = () => {
    reset()
    setEmail('')
    setReport(null)
  }
  const runPreview = (value: string) => {
    setEmail(value)
    reset()
    load.mutate(value.trim())
  }

  const previewEmail = preview?.email ?? ''
  const deleteCount = preview?.delete.length ?? 0
  const confirmOk =
    preview != null &&
    (typed.trim() === CONFIRM_WORD ||
      typed.trim().toLowerCase() === preview.email.toLowerCase())
  const canDelete =
    preview != null &&
    preview.blockers.length === 0 &&
    preview.delete.length > 0

  if (report) {
    const tenantCount = report.tenants.length
    const rowTotal = report.rows.reduce((n, r) => n + r.rows, 0)
    const dbCount = report.databasesDropped.length
    const fileCount = report.containersDeleted.length
    const reportEmail = report.email
    const customersRemoved = report.licenseCustomersRemoved
    const subscriptions = report.subscriptionsCancelled.join(', ')
    return (
      <Page onBack={onBack}>
        <div className='space-y-4'>
          {report.ok ? (
            <Alert
              variant='green'
              text={
                tenantCount === 1
                  ? t`1 tenant of ${reportEmail} was deleted.`
                  : t`${tenantCount} tenants of ${reportEmail} were deleted.`
              }
            />
          ) : (
            <Alert
              text={report.error ?? t`Nothing was deleted.`}
              variant='red'
            />
          )}

          {report.ok && (
            <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
              <Stat label={t`Tenants`} value={tenantCount} />
              <Stat label={t`Catalog rows`} value={rowTotal} />
              <Stat label={t`Databases dropped`} value={dbCount} />
              <Stat
                label={t`File containers deleted`}
                value={fileCount}
                note={
                  report.containersNotFound.length > 0
                    ? report.containersNotFound.length === tenantCount
                      ? t`No files were stored`
                      : t`Some tenants had no files`
                    : undefined
                }
              />
            </div>
          )}

          <Card title={t`Tenants`}>
            <ul className='divide-y divide-gray-3'>
              {report.tenants.map((tenant) => (
                <li
                  className='flex items-center gap-3 py-2.5 first:pt-0 last:pb-0'
                  key={tenant.id}
                >
                  <div className='min-w-0 flex-1'>
                    <div className='text-13 font-medium text-gray-13'>
                      {tenant.name}
                    </div>
                    <div className='text-11 text-gray-10'>{tenant.id}</div>
                  </div>
                  <span className='hidden text-12 text-gray-10 sm:block'>
                    {tenant.database ?? '-'}
                  </span>
                  <Badge
                    color={tenant.environment === 'sandbox' ? 'gold' : 'blue'}
                    label={envLabel(tenant.environment)}
                  />
                </li>
              ))}
            </ul>
          </Card>

          {report.ok && report.rows.length > 0 && (
            <Card title={t`Catalog rows removed`}>
              <div className='grid grid-cols-1 gap-x-8 text-13 sm:grid-cols-2'>
                {report.rows.map((r) => (
                  <div
                    className='flex justify-between gap-3 border-b border-gray-3 py-1.5'
                    key={r.table}
                  >
                    <span className='truncate text-gray-11'>{r.table}</span>
                    <span className='font-medium text-gray-13'>{r.rows}</span>
                  </div>
                ))}
              </div>
              {(customersRemoved > 0 || subscriptions) && (
                <div className='mt-3 space-y-1 text-12 text-gray-10'>
                  {customersRemoved > 0 && (
                    <div>{t`License Center customers removed: ${customersRemoved}`}</div>
                  )}
                  {subscriptions && (
                    <div>{t`Stripe subscriptions cancelled: ${subscriptions}`}</div>
                  )}
                </div>
              )}
            </Card>
          )}

          {report.warnings.length > 0 && (
            <Card title={t`Needs attention`}>
              <ul className='list-disc space-y-1 pl-5 text-13 text-gray-12'>
                {report.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </Card>
          )}

          <div className='flex justify-end gap-2'>
            <Button
              label={t`Back to tenants`}
              variant='ghost'
              onClick={onBack}
            />
            <Button label={t`Delete another`} onClick={startOver} />
          </div>
        </div>
      </Page>
    )
  }

  return (
    <Page onBack={onBack}>
      <Card>
        <div className='space-y-4'>
          <form
            className='flex items-end gap-2'
            onSubmit={(e) => {
              e.preventDefault()
              if (email.trim()) runPreview(email)
            }}
          >
            <div className='flex-1'>
              <InputText
                label={t`Owner email`}
                placeholder={t`Type or search an owner email`}
                value={email}
                autoFocus
                onChange={(value) => {
                  setEmail(value)
                  if (preview) reset()
                }}
              />
            </div>
            <Button
              disabled={!email.trim()}
              label={t`Preview`}
              loading={load.isPending}
              type='submit'
              variant='outline'
            />
          </form>

          {!preview && (owners.data?.length ?? 0) > 0 && (
            <ul className='max-h-48 overflow-auto rounded-lg border border-gray-3'>
              {owners.data!.map((o) => (
                <li key={o.email}>
                  <button
                    className='flex w-full items-center justify-between px-3 py-2 text-left text-13 hover:bg-gray-2'
                    type='button'
                    onClick={() => runPreview(o.email)}
                  >
                    <span className='text-gray-13'>{o.email}</span>
                    <span className='text-12 text-gray-10'>
                      {o.tenants} {o.tenants === 1 ? t`tenant` : t`tenants`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {error && <Alert text={error} variant='red' />}

          {preview && (
            <>
              {preview.blockers.map((b) => (
                <Alert key={b} text={b} variant='red' />
              ))}

              <div>
                <div className='mb-1 text-12 font-medium text-gray-10'>
                  {t`Will be deleted`} ({preview.delete.length})
                </div>
                {preview.delete.length === 0 ? (
                  <p className='text-13 text-gray-11'>{t`${previewEmail} owns no tenants.`}</p>
                ) : (
                  <table className='w-full text-left text-13'>
                    <thead className='text-12 text-gray-10'>
                      <tr>
                        <th className='pb-1 font-medium'>{t`Tenant`}</th>
                        <th className='pb-1 font-medium'>{t`Type`}</th>
                        <th className='pb-1 font-medium'>{t`Created`}</th>
                        <th className='pb-1 text-right font-medium'>{t`Users`}</th>
                        <th className='pb-1 pl-3 font-medium'>{t`Database`}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.delete.map((d) => (
                        <tr
                          className='border-t border-gray-3 align-top'
                          key={d.id}
                        >
                          <td className='py-1.5 pr-2'>
                            <div className='font-medium text-gray-13'>
                              {d.name}
                            </div>
                            <div className='text-11 text-gray-10'>{d.id}</div>
                            {d.pairedOnly && (
                              <div className='text-11 text-gray-10'>
                                {t`Paired with a tenant of this email. Owner:`}{' '}
                                {d.owner ?? '-'}
                              </div>
                            )}
                          </td>
                          <td className='py-1.5 pr-2'>
                            <Badge
                              label={envLabel(d.environment)}
                              color={
                                d.environment === 'sandbox' ? 'gold' : 'blue'
                              }
                            />
                            {d.hasStripeSubscription && (
                              <div className='mt-1'>
                                <Badge color='gray' label={t`Stripe`} />
                              </div>
                            )}
                          </td>
                          <td className='py-1.5 pr-2 whitespace-nowrap'>
                            {formatDate(d.createdAtUtc)}
                          </td>
                          <td className='py-1.5 text-right'>{d.users}</td>
                          <td className='py-1.5 pl-3 text-12 break-all text-gray-11'>
                            {d.database ?? '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {preview.kept.length > 0 && (
                <div>
                  <div className='mb-1 text-12 font-medium text-gray-10'>
                    {t`Kept`} ({preview.kept.length})
                  </div>
                  <ul className='space-y-1 text-13'>
                    {preview.kept.map((k) => (
                      <li
                        className='flex flex-wrap items-center gap-2'
                        key={k.id}
                      >
                        <span className='text-gray-13'>{k.name}</span>
                        <span className='text-11 text-gray-10'>
                          {envLabel(k.environment)} · {k.id}
                          {k.owner ? ` · ${t`owner`} ${k.owner}` : ''}
                        </span>
                        <Badge color='gray' label={k.reason} />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {confirming && canDelete && (
                <div className='space-y-2 rounded-lg border border-gray-4 bg-gray-2 p-3'>
                  <p className='text-13 text-gray-12'>
                    {t`This permanently deletes ${deleteCount} tenant(s), their databases and their files. Type ${previewEmail} or ${CONFIRM_WORD} to confirm.`}
                  </p>
                  <InputText
                    placeholder={CONFIRM_WORD}
                    value={typed}
                    autoFocus
                    onChange={setTyped}
                  />
                </div>
              )}
            </>
          )}

          <div className='flex justify-end gap-2'>
            {preview && (
              <Button label={t`Clear`} variant='ghost' onClick={startOver} />
            )}
            {preview &&
              canDelete &&
              (confirming ? (
                <Button
                  color='red'
                  disabled={!confirmOk}
                  loading={remove.isPending}
                  label={
                    preview.delete.length === 1
                      ? t`Delete 1 tenant`
                      : t`Delete ${deleteCount} tenants`
                  }
                  onClick={() =>
                    remove.mutate({
                      confirm: typed.trim(),
                      email: preview.email,
                      tenantIds: preview.delete.map((d) => d.id),
                    })
                  }
                />
              ) : (
                <Button
                  label={t`Continue`}
                  onClick={() => setConfirming(true)}
                />
              ))}
          </div>
        </div>
      </Card>
    </Page>
  )
}

/** Page frame: back link, title and what the tool does. */
const Page = ({
  children,
  onBack,
}: {
  children: React.ReactNode
  onBack: () => void
}) => {
  const { t } = useLingui()
  return (
    <div className='max-w-4xl space-y-4'>
      <button
        className='flex items-center gap-1 text-13 text-gray-11 hover:text-gray-13'
        type='button'
        onClick={onBack}
      >
        <Icon name='lucide:arrow-left' />
        {t`Tenants and models`}
      </button>
      <Title
        description={t`Deletes the tenants an email owns, with their paired App or Sandbox, their databases and their files. Tenants the email is only a member of are kept. This cannot be undone.`}
        level={3}
        title={t`Delete tenant`}
      />
      {children}
    </div>
  )
}

/** One number in the result summary. */
const Stat = ({
  label,
  note,
  value,
}: {
  label: string
  note?: string
  value: number
}) => (
  <div className='rounded-xl border border-gray-3 bg-surface px-4 py-3'>
    <div className='text-22 font-semibold text-gray-13'>{value}</div>
    <div className='text-12 text-gray-10'>{label}</div>
    {note && <div className='mt-0.5 text-11 text-gray-9'>{note}</div>}
  </div>
)

DeleteTenantPanel.displayName = 'DeleteTenantPanel'
export default DeleteTenantPanel

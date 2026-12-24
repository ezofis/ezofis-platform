import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  deleteTenants,
  previewTenantDeletion,
  type StaffTenantRow,
} from '@/api/v6/staff'
import Alert from '@/components/base/Alert'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import TenantTabLoading from './TenantTabLoading'

const CONFIRM_WORD = 'DELETE'

type Props = { row: StaffTenantRow; onDeleted: () => void }

/** Delete tab of one tenant: what goes (with its paired App or Sandbox), then a typed confirmation. */
const TenantDelete = ({ row, onDeleted }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<null | string>(null)
  const [done, setDone] = useState(false)
  const owner = row.owner ?? ''

  const preview = useQuery({
    enabled: owner !== '',
    queryKey: ['staff', 'tenant-delete-preview', row.id],
    retry: false,
    queryFn: () => previewTenantDeletion(owner),
  })
  const remove = useMutation({
    mutationFn: deleteTenants,
    onError: (e: AxiosError) =>
      setError(
        getV6ApiErrorMessage(e.response?.data, t`The request did not work.`),
      ),
    onSuccess: (r) => {
      if (!r.ok) {
        setError(r.error ?? t`Nothing was deleted.`)
        return
      }
      setDone(true)
      void queryClient.invalidateQueries({ queryKey: ['staff'] })
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
    },
  })

  if (owner === '')
    return (
      <Alert
        text={t`This tenant has no owner email, so it cannot be deleted from here.`}
        variant='red'
      />
    )
  if (preview.isLoading) return <TenantTabLoading rows={3} />
  if (done)
    return (
      <div className='space-y-3 pb-6'>
        <Alert text={t`The tenant was deleted.`} variant='green' />
        <Button label={t`Back to tenants`} onClick={onDeleted} />
      </div>
    )

  const data = preview.data
  const targets = data?.delete ?? []
  const includesThis = targets.some((d) => d.id === row.id)
  const canDelete =
    data != null &&
    data.blockers.length === 0 &&
    targets.length > 0 &&
    includesThis
  const confirmOk =
    typed.trim() === CONFIRM_WORD ||
    typed.trim().toLowerCase() === owner.toLowerCase()
  const count = targets.length
  const sharedLogs = [
    ...new Set(targets.map((d) => d.logDatabase).filter(Boolean)),
  ].join(' · ')

  return (
    <div className='pb-6'>
      <div className='overflow-hidden rounded-xl border border-red-5 bg-surface'>
        <div className='border-b border-red-5 bg-red-2 px-5 py-4 text-16 font-semibold text-red-11'>
          {t`Delete this tenant`}
        </div>
        <div className='space-y-4 p-5'>
          <div className='rounded-lg border border-red-5 bg-red-2 px-4 py-3 text-14 text-red-11'>
            <span className='font-semibold'>{t`This cannot be undone.`}</span>{' '}
            {t`There is no recycle bin. Take a backup first if the customer may need the data.`}
          </div>
          {(preview.error || error) && (
            <Alert
              text={error ?? t`The delete preview could not be read.`}
              variant='red'
            />
          )}
          {data != null && !includesThis && (
            <Alert
              text={t`This tenant is not in the delete list of its owner, so it cannot be deleted from here.`}
              variant='red'
            />
          )}
          {data?.blockers.map((b) => (
            <Alert key={b} text={b} variant='red' />
          ))}

          <div className='rounded-lg border border-gray-4'>
            <div className='px-4 py-3 text-13 text-gray-11'>
              {t`Will be deleted with all their databases and files:`}
            </div>
            {targets.map((d) => {
              const databases = d.database ? [d.database] : []
              return (
                <div
                  className='flex items-center justify-between gap-3 border-t border-gray-4 px-4 py-3 text-14'
                  key={d.id}
                >
                  <div>
                    <div className='font-medium text-gray-13'>{d.name}</div>
                    <div className='text-12 text-gray-10'>
                      {databases.join(' · ')}
                    </div>
                  </div>
                  <span className='text-13 text-gray-11'>
                    {d.environment === 'sandbox' ? t`Sandbox` : t`App`}
                    {' · '}
                    {d.users === 1 ? t`1 user` : `${d.users} ${t`users`}`}
                    {' · '}
                    {databases.length === 1
                      ? t`1 database`
                      : `${databases.length} ${t`databases`}`}
                  </span>
                </div>
              )
            })}
            <div className='border-t border-gray-4 px-4 py-3 text-13 text-gray-11'>
              {sharedLogs
                ? t`Also deleted: the shared Audit & Logs database ${sharedLogs}.`
                : ''}{' '}
              {t`Licenses and keys for this customer stay in the audit log. Other tenants the owner is only a member of are kept.`}
            </div>
          </div>

          {confirming && canDelete && (
            <div className='max-w-md space-y-2'>
              <p className='text-13 text-gray-12'>
                {t`Type ${owner} or ${CONFIRM_WORD} to confirm.`}
              </p>
              <InputText
                placeholder={CONFIRM_WORD}
                value={typed}
                autoFocus
                onChange={setTyped}
              />
            </div>
          )}

          {canDelete &&
            (confirming ? (
              <div className='flex gap-2'>
                <Button
                  color='red'
                  disabled={!confirmOk}
                  label={t`Delete tenant`}
                  loading={remove.isPending}
                  onClick={() =>
                    remove.mutate({
                      confirm: typed.trim(),
                      email: owner,
                      tenantIds: targets.map((d) => d.id),
                    })
                  }
                />
                <Button
                  label={t`Cancel`}
                  variant='ghost'
                  onClick={() => {
                    setConfirming(false)
                    setTyped('')
                  }}
                />
              </div>
            ) : (
              <Button
                color='red'
                label={t`Delete tenant...`}
                onClick={() => setConfirming(true)}
              />
            ))}
          {count > 1 && (
            <p className='text-12 text-gray-10'>
              {t`Deleting removes every tenant this owner has, together with its paired App or Sandbox.`}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}

TenantDelete.displayName = 'TenantDelete'
export default TenantDelete

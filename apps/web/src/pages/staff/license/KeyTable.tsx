import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import {
  downloadLicenseFile,
  type KeyEmail,
  type LicenseKey,
  regenerateLicenseCode,
  revokeLicenseKey,
} from '@/api/v6/licenseCenter'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import {
  formatDate,
  keyTypeLabels,
  statusColors,
  statusLabels,
  summarizePayload,
} from './helpers'
import IssuedCode from './IssuedCode'

type Props = {
  /** Full-width table with a shaded header band, for use inside a card. */
  framed?: boolean
  keys: LicenseKey[]
  showDeployment?: boolean
}

/** Key history with actions: new code, .lic download, revoke. */
const KeyTable = ({ framed, keys, showDeployment }: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [code, setCode] = useState<{
    code: string
    email: KeyEmail | null
    keyId: string
  } | null>(null)
  const [revoking, setRevoking] = useState<LicenseKey | null>(null)
  const [reason, setReason] = useState('')

  const onError = (e: AxiosError) =>
    showToast({
      message: getV6ApiErrorMessage(e.response?.data, t`Something went wrong`),
      variant: 'error',
    })

  const regen = useMutation({
    mutationFn: regenerateLicenseCode,
    onError,
    onSuccess: (r, keyId) =>
      setCode({ code: r.activationCode, email: r.email, keyId }),
  })
  const revoke = useMutation({
    mutationFn: ({ keyId, reason: r }: { keyId: string; reason: string }) =>
      revokeLicenseKey(keyId, r),
    onError,
    onSuccess: () => {
      setRevoking(null)
      setReason('')
      showToast({
        message: t`Key revoked. It can no longer be applied.`,
        variant: 'success',
      })
      void queryClient.invalidateQueries({ queryKey: ['license-center'] })
    },
  })

  if (keys.length === 0)
    return <p className='text-13 text-gray-10'>{t`No keys yet.`}</p>

  return (
    <>
      <table className='w-full text-left text-13'>
        <thead
          className={
            framed ? 'bg-gray-2 text-13 text-gray-12' : 'text-12 text-gray-10'
          }
        >
          <tr>
            <th
              className={framed ? 'px-5 py-3 font-medium' : 'pb-2 font-medium'}
            >{t`Key`}</th>
            <th
              className={framed ? 'px-5 py-3 font-medium' : 'pb-2 font-medium'}
            >{t`Type`}</th>
            <th
              className={framed ? 'px-5 py-3 font-medium' : 'pb-2 font-medium'}
            >{t`What it grants`}</th>
            <th
              className={framed ? 'px-5 py-3 font-medium' : 'pb-2 font-medium'}
            >{t`Status`}</th>
            <th
              className={framed ? 'px-5 py-3 font-medium' : 'pb-2 font-medium'}
            >{t`Created`}</th>
            <th className={framed ? 'px-5 py-3' : 'pb-2'} />
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr
              key={k.keyId}
              className={
                framed
                  ? 'border-t border-gray-3 align-middle'
                  : 'border-t border-gray-3 align-top'
              }
            >
              <td className={framed ? 'px-5 py-3.5' : 'py-2 pr-3'}>
                <div className='font-mono text-12 text-gray-13'>{k.keyId}</div>
                {showDeployment && (
                  <div className='text-12 text-gray-10'>{k.deploymentId}</div>
                )}
                {k.orderRef && (
                  <div className='text-12 text-gray-10'>{k.orderRef}</div>
                )}
              </td>
              <td className={framed ? 'px-5 py-3.5' : 'py-2 pr-3'}>
                {keyTypeLabels[k.type] ?? k.type}
              </td>
              <td
                className={
                  framed ? 'px-5 py-3.5 text-gray-12' : 'py-2 pr-3 text-gray-12'
                }
              >
                {summarizePayload(k.payload)}
              </td>
              <td className={framed ? 'px-5 py-3.5' : 'py-2 pr-3'}>
                <Badge
                  color={statusColors[k.status]}
                  label={statusLabels[k.status] ?? k.status}
                />
                {k.revokeReason && (
                  <div className='mt-1 text-12 text-gray-10'>
                    {k.revokeReason}
                  </div>
                )}
              </td>
              <td
                className={
                  framed
                    ? 'px-5 py-3.5 text-13 text-gray-10'
                    : 'py-2 pr-3 text-12 text-gray-10'
                }
              >
                <div>{formatDate(k.createdAt)}</div>
                {!framed && <div>{k.createdBy}</div>}
              </td>
              <td className={framed ? 'px-5 py-3.5' : 'py-2'}>
                <div className='flex flex-wrap justify-end gap-1.5'>
                  {k.status === 'ISSUED' && (
                    <Button
                      label={t`New code`}
                      loading={regen.isPending && regen.variables === k.keyId}
                      size='xs'
                      title={t`The old code stops working`}
                      variant='outline'
                      onClick={() => regen.mutate(k.keyId)}
                    />
                  )}
                  {k.hasToken && (
                    <Button
                      label='.lic'
                      size='xs'
                      variant='outline'
                      onClick={() =>
                        void downloadLicenseFile(k.keyId).catch(onError)
                      }
                    />
                  )}
                  {(k.status === 'ISSUED' ||
                    k.status === 'PENDING_APPROVAL' ||
                    k.status === 'ACTIVATED') && (
                    <Button
                      color='red'
                      label={t`Revoke`}
                      size='xs'
                      variant={framed ? 'outline' : 'subtle'}
                      onClick={() => setRevoking(k)}
                    />
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal opened={Boolean(code)} width={480} onClose={() => setCode(null)}>
        {code && (
          <IssuedCode
            code={code.code}
            email={code.email}
            keyId={code.keyId}
            onClose={() => setCode(null)}
          />
        )}
      </Modal>

      <Modal
        opened={Boolean(revoking)}
        width={440}
        onClose={() => setRevoking(null)}
      >
        <div className='space-y-4 p-5'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Revoke ${revoking?.keyId ?? ''}?`}</h3>
          <p className='text-13 text-gray-11'>
            {revoking?.status === 'ACTIVATED'
              ? t`The customer already applied this key. Revoking removes what it granted when their workspace next checks.`
              : t`The code and .lic file stop working.`}
          </p>
          <InputText
            label={t`Reason`}
            value={reason}
            required
            onChange={setReason}
          />
          <div className='flex justify-end gap-2'>
            <Button
              label={t`Cancel`}
              variant='outline'
              onClick={() => setRevoking(null)}
            />
            <Button
              color='red'
              disabled={!reason.trim()}
              label={t`Revoke key`}
              loading={revoke.isPending}
              onClick={() =>
                revoking && revoke.mutate({ keyId: revoking.keyId, reason })
              }
            />
          </div>
        </div>
      </Modal>
    </>
  )
}

KeyTable.displayName = 'KeyTable'
export default KeyTable

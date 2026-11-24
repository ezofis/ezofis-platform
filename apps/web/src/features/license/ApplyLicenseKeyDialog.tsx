import type { AxiosError } from 'axios'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import type { ApplyPreview, LicenseStateSnapshot, UpgradeResult } from './api'
import {
  applyLicenseKey,
  featureLabel,
  licenseQueryKey,
  previewLicenseKey,
} from './api'
import './license.css'

type Props = {
  /** Pre-filled activation code (e.g. right after Upgrade). */
  initialCode?: string
  opened: boolean
  onApplied?: (result: UpgradeResult) => void
  onClose: () => void
}

const PLAN_NAMES: Record<string, string> = {
  BUSINESS: 'Business',
  ENTERPRISE: 'Enterprise',
  STARTER: 'Starter',
  TRIAL: 'Trial',
}

const fmtDate = (d?: null | string) =>
  d
    ? new Date(d).toLocaleDateString(undefined, {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const term = (s: LicenseStateSnapshot) =>
  s.termStart || s.termEnd
    ? `${fmtDate(s.termStart)} – ${fmtDate(s.termEnd)}`
    : '—'

/**
 * "Apply license key" (License Module spec screens C2 and C3): enter the activation code, check it, review what
 * changes, then activate. Nothing changes until the admin confirms. Used from License & Subscription and right
 * after Upgrade.
 */
const ApplyLicenseKeyDialog = ({
  initialCode,
  opened,
  onApplied,
  onClose,
}: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const reloadSandbox = useSandboxStore((s) => s.load)
  const [code, setCode] = useState(initialCode ?? '')
  const [review, setReview] = useState<ApplyPreview | null>(null)

  useEffect(() => {
    if (opened) {
      setCode(initialCode ?? '')
      setReview(null)
    }
  }, [opened, initialCode])

  const check = useMutation({
    mutationFn: () => previewLicenseKey({ code: code.trim() }),
    onSuccess: setReview,
  })
  const apply = useMutation({
    mutationFn: () => applyLicenseKey({ code: code.trim() }),
    onSuccess: (r) => {
      queryClient.setQueryData(licenseQueryKey, r.license)
      void queryClient.invalidateQueries({ queryKey: ['license'] })
      void queryClient.invalidateQueries({
        queryKey: ['settings', 'license-summary'],
      })
      // Paid now: the trial chip and lock go away; Create sandbox may appear.
      void reloadSandbox()
      onApplied?.(r)
      close()
    },
  })

  const errorOf = (e: unknown, fallback: string) =>
    e ? getV6ApiErrorMessage((e as AxiosError).response?.data, fallback) : null
  const error =
    errorOf(check.error, t`This key could not be checked.`) ??
    errorOf(apply.error, t`The license could not be activated. Try again.`)

  function close() {
    check.reset()
    apply.reset()
    setReview(null)
    onClose()
  }

  const before = review?.before
  const after = review?.after
  const rows: [string, string, string][] =
    before && after
      ? [
          [
            t`Plan`,
            PLAN_NAMES[before.plan] ?? before.plan,
            PLAN_NAMES[after.plan] ?? after.plan,
          ],
          [t`Named users`, String(before.maxUsers), String(after.maxUsers)],
          [
            t`Credits`,
            before.creditMode === 'FAIR_USAGE'
              ? t`Unlimited (Fair Usage)`
              : t`Metered`,
            after.creditMode === 'FAIR_USAGE'
              ? t`Unlimited (Fair Usage)`
              : review.payload.credits?.amount
                ? t`${review.payload.credits.amount.toLocaleString()} credits`
                : t`Metered`,
          ],
          [t`Subscription`, term(before), term(after)],
        ]
      : []
  const features = review?.payload.features ?? []

  return (
    <Modal
      closeOnInteractOutside={!apply.isPending}
      opened={opened}
      width={560}
      onClose={close}
    >
      <div className='lic-upgrade space-y-4 p-5'>
        <div>
          <h2 className='text-17 font-semibold text-gray-13'>
            {review ? t`Review your new license` : t`Apply license key`}
          </h2>
          <p className='mt-0.5 text-12 text-gray-10'>
            {review ? t`Step 2 of 2` : t`Step 1 of 2`}
          </p>
        </div>

        {!review ? (
          <label className='block space-y-1.5'>
            <span className='text-13 font-medium text-gray-12'>{t`Activation code`}</span>
            <input
              className='w-full rounded-lg border border-gray-4 bg-[var(--surface)] px-3 py-2.5 font-mono text-15 tracking-wider text-gray-13 uppercase outline-none focus:border-primary-9'
              placeholder='EZV6-XXXX-XXXX-XXXX-XXXX'
              spellCheck={false}
              value={code}
              autoFocus
              onChange={(e) => {
                setCode(e.target.value)
                check.reset()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && code.trim()) check.mutate()
              }}
            />
            <span className='block text-12 text-gray-10'>
              {t`The code is checked with EZOFIS. Nothing changes until you confirm on the next step.`}
            </span>
          </label>
        ) : (
          <>
            <div className='flex items-center gap-2 rounded-lg bg-green-2 px-3 py-2 text-13 text-green-11'>
              <Icon name='lucide:badge-check' />
              {t`Key verified · ${review.payload.key_id} · issued by EZOFIS on ${fmtDate(review.payload.issued_at)}`}
            </div>
            <table className='w-full text-13'>
              <thead>
                <tr className='text-left text-12 text-gray-10'>
                  <th className='py-1.5 font-medium'>{t`Item`}</th>
                  <th className='py-1.5 font-medium'>{t`Now`}</th>
                  <th className='py-1.5 font-medium'>{t`After`}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, from, to]) => (
                  <tr className='border-t border-gray-3' key={label}>
                    <td className='py-2 text-gray-11'>{label}</td>
                    <td className='py-2 text-gray-10'>{from}</td>
                    <td className='py-2 font-medium text-gray-13'>{to}</td>
                  </tr>
                ))}
                <tr className='border-t border-gray-3'>
                  <td className='py-2 align-top text-gray-11'>{t`Features`}</td>
                  <td className='py-2 align-top text-gray-10'>
                    {before?.plan === 'TRIAL' ? t`Trial` : t`Current plan`}
                  </td>
                  <td className='py-2 font-medium text-gray-13'>
                    {features.length
                      ? features.map((f) => (
                          <div key={f.code}>+ {featureLabel(f)}</div>
                        ))
                      : t`Standard features`}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className='text-12 text-gray-10'>
              {t`Your data, users and settings are kept.`}
            </p>
          </>
        )}

        {error && <div className='lic-error'>{error}</div>}

        <div className='flex justify-end gap-2'>
          {review ? (
            <>
              <Button
                disabled={apply.isPending}
                label={t`Back`}
                variant='outline'
                onClick={() => {
                  apply.reset()
                  setReview(null)
                }}
              />
              <Button
                label={t`Activate license`}
                loading={apply.isPending}
                onClick={() => apply.mutate()}
              />
            </>
          ) : (
            <>
              <Button label={t`Cancel`} variant='outline' onClick={close} />
              <Button
                disabled={!code.trim()}
                label={t`Check key`}
                loading={check.isPending}
                onClick={() => check.mutate()}
              />
            </>
          )}
        </div>
      </div>
    </Modal>
  )
}

export default ApplyLicenseKeyDialog

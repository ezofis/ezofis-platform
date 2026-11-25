import { useLingui } from '@lingui/react/macro'
import cn from '@/utils/cn'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/** True while the current tenant is a sandbox (always the sandbox of a paid App). */
export const useIsSandbox = () =>
  useSandboxStore((s) => s.status?.environment === 'sandbox')

/** Left of the top bar: SANDBOX label, only inside a real sandbox. */
export const SandboxMark = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  if (!isSandbox) return null
  return <span className='sbx-pill'>{t`SANDBOX`}</span>
}

/**
 * Right of the top bar: trial chip with Upgrade (trial App), the sandbox note, and sandbox creation progress.
 * Switching App ⇄ Sandbox (and Create sandbox) lives in the profile menu (UserMenu).
 */
export const SandboxRight = () => {
  const { t } = useLingui()
  const status = useSandboxStore((s) => s.status)
  const viewOnly = useSandboxStore((s) => s.viewOnly)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  const bgCreating = useSandboxStore((s) => s.bgCreating)
  if (!status) return null

  const isSandbox = status.environment === 'sandbox'

  const days = status.trialDaysLeft ?? 0
  const total = Math.max(1, status.trialDays)
  const used = Math.min(
    100,
    Math.round(((total - Math.min(days, total)) / total) * 100),
  )
  const urgent = days <= 2

  let chip = null
  if (status.isTrial && viewOnly) {
    chip = (
      <span className='sbx-chip ro'>
        🔒 <b>{t`View only`}</b> · {t`trial ended`}
        <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
        <button
          className='bk'
          type='button'
          onClick={() => setOpen({ viewOnly: false })}
        >
          {t`Close`}
        </button>
      </span>
    )
  } else if (status.isTrial) {
    chip = (
      <span
        className={cn('sbx-chip', urgent && 'urgent')}
        title={t`Your free trial ends in ${days} days`}
      >
        ⏳ <b>{days === 1 ? t`1 day left` : t`${days} days left`}</b>{' '}
        {t`in trial`}
        <span className='tb'>
          <i style={{ width: `${used}%` }} />
        </span>
        <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
      </span>
    )
  } else if (isSandbox) {
    chip = <span className='sbx-note'>{t`Changes here do not affect App`}</span>
  }

  if (bgCreating)
    chip = (
      <button
        className='sbx-chip sbx-bg'
        title={t`Show progress`}
        type='button'
        onClick={() => setOpen({ bgCreating: false, progressOpen: true })}
      >
        <span className='sbx-spin' />
        <b>{t`Creating sandbox…`}</b>
        <span className='sbx-bg-link'>{t`View`}</span>
      </button>
    )

  if (!chip) return null
  return (
    <div className='mr-2 flex items-center gap-3 max-md:hidden'>{chip}</div>
  )
}

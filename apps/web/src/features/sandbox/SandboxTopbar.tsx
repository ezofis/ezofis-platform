import { useLingui } from '@lingui/react/macro'
import { useEffect } from 'react'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/**
 * True while the current tenant is a sandbox (a sign-up sandbox, or the sandbox of an App). Kept private: this file
 * exports only components, so Fast Refresh can hot-swap it without reloading the sandbox store.
 */
const useIsSandbox = () =>
  useSandboxStore((s) => s.status?.environment === 'sandbox')

/**
 * Mobile layout (no top bar): a slim orange bar on top inside a sandbox, so it is always clear where you are,
 * with Switch to App and Push to App.
 */
export const SandboxMobileBar = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  const switchTo = useSandboxStore((s) => s.switchTo)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const appSetUp = useSandboxStore((s) => s.status?.appSetUp !== false)
  if (!isSandbox) return null
  return (
    <div className='sbx-mbar'>
      <span className='sbx-pill'>{t`SANDBOX`}</span>
      <span className='sbx-mbar-note'>{t`Not your live App`}</span>
      {!appSetUp && (
        <button type='button' onClick={() => setOpen({ pushAllOpen: true })}>
          {t`Push to App`}
        </button>
      )}
      {appSetUp && (
        <button type='button' onClick={() => void switchTo('live')}>
          {t`Switch to App`}
        </button>
      )}
    </div>
  )
}

/**
 * Desktop: a slim light-orange strip above the top bar inside a sandbox (the top bar keeps its normal colour).
 * "Sandbox" + an info icon whose tooltip explains what the sandbox is for, a centred note, and Switch to App.
 */
export const SandboxBanner = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  const isGuestShare = useIsGuestShare()
  const switchTo = useSandboxStore((s) => s.switchTo)
  const setOpen = useSandboxStore((s) => s.setOpen)
  const appSetUp = useSandboxStore((s) => s.status?.appSetUp !== false)
  // Same rule as the profile menu: only when this person may switch, and the App exists.
  const canSwitch = useSandboxStore((s) => Boolean(s.status?.canSwitch))
  const switching = useSandboxStore((s) => s.switching)
  const show = isSandbox && !isGuestShare
  // html.sbx-on reserves the strip's height: the sidebar and the page move down below it (sandbox.css).
  useEffect(() => {
    document.documentElement.classList.toggle('sbx-on', show)
    return () => document.documentElement.classList.remove('sbx-on')
  }, [show])
  if (!show) return null
  const help = t`A sandbox is a private copy of your App's setup: folders, forms, workflows and settings. Use it to build and test changes safely. Nothing you do here reaches your live App, its users or its data. When a change is ready, use Push to App to publish it.`
  return (
    <div className='sbx-banner' role='status'>
      <span className='sbx-banner-l'>
        <b>{t`Sandbox`}</b>
        <Tooltip
          color='white'
          content={help}
          contentClassName='sbx-banner-tip'
          offset={8}
          position='bottom-start'
          width={340}
        >
          <button
            aria-label={t`What is the sandbox?`}
            className='sbx-banner-info'
            type='button'
          >
            <Icon name='lucide:info' />
          </button>
        </Tooltip>
      </span>
      <span className='sbx-banner-msg'>
        {t`You are testing in a sandbox. Changes here do not affect your live App.`}
      </span>
      <span className='sbx-banner-r'>
        {!appSetUp && (
          <button type='button' onClick={() => setOpen({ pushAllOpen: true })}>
            {t`Switch to App`}
            <Icon name='lucide:chevron-right' />
          </button>
        )}
        {appSetUp && canSwitch && (
          <button
            disabled={switching}
            type='button'
            onClick={async () => {
              const error = await switchTo('live')
              if (error) showToast({ message: error, variant: 'error' })
            }}
          >
            {t`Switch to App`}
            <Icon name='lucide:chevron-right' />
          </button>
        )}
      </span>
    </div>
  )
}

/**
 * Right of the top bar: compact trial pill (trial App), Test mode (sandbox), and sandbox creation progress.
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

  // No trial chip and no Upgrade inside a sandbox: the trial and Upgrade belong to the App.
  let chip = null
  if ((status.isTrial || isSandbox) && viewOnly) {
    chip = (
      <span className='sbx-chip ro'>
        🔒 <b>{t`View only`}</b> · {t`trial ended`}
        {!isSandbox && (
          <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
        )}
        <button
          className='bk'
          type='button'
          onClick={() => setOpen({ viewOnly: false })}
        >
          {t`Close`}
        </button>
      </span>
    )
  } else if (status.isTrial && !isSandbox) {
    chip = (
      // Compact pill: "Trial · N days left". Upgrade lives in the user menu and Settings → License.
      <span
        className='sbx-trial'
        title={t`Your free trial ends in ${days} days`}
      >
        <Icon name='lucide:clock' />
        {t`Trial`}
        <span aria-hidden>·</span>
        {days === 1 ? t`1 day left` : t`${days} days left`}
      </span>
    )
  } else if (isSandbox) {
    chip = (
      <span className='sbx-test' title={t`Changes here do not affect App`}>
        {t`Test mode`}
      </span>
    )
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

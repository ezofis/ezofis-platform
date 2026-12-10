import { useLingui } from '@lingui/react/macro'
import { HoverCard } from '@mantine/core'
import { useEffect } from 'react'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import authUserStore from '@/stores/authUserStore'
import useCanUpgrade from './useCanUpgrade'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

/**
 * True while the current tenant is a sandbox (a sign-up sandbox, or the sandbox of an App). Kept private: this file
 * exports only components, so Fast Refresh can hot-swap it without reloading the sandbox store.
 */
const useIsSandbox = () => {
  const isSandbox = useSandboxStore((s) => s.status?.environment === 'sandbox')
  // The sandbox status outlives the session for a moment on Log out: the bar must not show on a signed-out page.
  const isAuthenticated = authUserStore((s) => s.isAuthenticated)
  return isSandbox && isAuthenticated
}

/** Same look as the base Popover; the "What is Sandbox?" card opens on hover. */
const hoverCardClassNames = {
  dropdown: 'bg-surface-raised p-0 shadow-md border border-gray-3',
}

/**
 * Mobile layout (no top bar): a slim orange bar on top inside a sandbox, so it is always clear where you are,
 * with Switch to App and Push to App.
 */
export const SandboxMobileBar = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  // A shared-link guest sees only what was shared with them: no sandbox bar (same rule as the desktop banner).
  const isGuestShare = useIsGuestShare()
  const switchTo = useSandboxStore((s) => s.switchTo)
  const setOpen = useSandboxStore((s) => s.setOpen)
  // Sign-up sandbox with no App yet: Switch to App creates the App first (go live).
  const preLive = useSandboxStore((s) => Boolean(s.status?.preLive))
  if (!isSandbox || isGuestShare) return null
  return (
    <div className='sbx-mbar'>
      <span className='sbx-pill'>{t`SANDBOX`}</span>
      <span className='sbx-mbar-note'>{t`Not your live App`}</span>
      <button
        type='button'
        onClick={() =>
          preLive ? setOpen({ pushAllOpen: true }) : void switchTo('live')
        }
      >
        {t`Switch to App`}
      </button>
    </div>
  )
}

/**
 * Desktop: a slim light-orange strip above the top bar inside a sandbox (the top bar keeps its normal colour).
 * "Sandbox" + an info icon whose popup explains what the sandbox is for, a centred note, and Switch to App.
 */
export const SandboxBanner = () => {
  const { t } = useLingui()
  const isSandbox = useIsSandbox()
  const isGuestShare = useIsGuestShare()
  const switchTo = useSandboxStore((s) => s.switchTo)
  const setOpen = useSandboxStore((s) => s.setOpen)
  // Sign-up sandbox with no App yet: Switch to App creates the App first (go live).
  const preLive = useSandboxStore((s) => Boolean(s.status?.preLive))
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
  const points = [
    t`Try workflows, AI agents and forms freely`,
    t`Nothing here affects your live App or your team`,
    t`Emails, payments and integrations are simulated`,
  ]
  return (
    <div className='sbx-banner' role='status'>
      <span className='sbx-banner-l'>
        <b>{t`Sandbox`}</b>
        <HoverCard
          classNames={hoverCardClassNames}
          closeDelay={150}
          offset={10}
          openDelay={100}
          position='bottom-start'
          transitionProps={{ duration: 150 }}
          width={300}
        >
          <HoverCard.Target>
            <button
              aria-label={t`What is the sandbox?`}
              className='sbx-banner-info'
              type='button'
            >
              <Icon name='lucide:info' />
            </button>
          </HoverCard.Target>
          <HoverCard.Dropdown>
            <div className='sbx-about'>
              <b className='sbx-about-title'>
                <Icon name='lucide:flask-conical' />
                {t`What is Sandbox?`}
              </b>
              <p>
                {t`A safe practice copy of your EZOFIS workspace, filled with sample documents.`}
              </p>
              <ul>
                {points.map((point) => (
                  <li key={point}>
                    <Icon name='lucide:check' />
                    {point}
                  </li>
                ))}
              </ul>
              <div className='sbx-about-ft'>
                <span>{t`Open it any time from your profile menu.`}</span>
                <a
                  href='https://help.ezofis.com/'
                  rel='noopener noreferrer'
                  target='_blank'
                >
                  {t`Learn more`}
                </a>
              </div>
            </div>
          </HoverCard.Dropdown>
        </HoverCard>
      </span>
      <span className='sbx-banner-msg'>
        {t`You're testing in a sandbox.`}{' '}
        <b>{t`Nothing here affects your live workspace.`}</b>
      </span>
      <span className='sbx-banner-r'>
        {preLive && (
          <button type='button' onClick={() => setOpen({ pushAllOpen: true })}>
            {t`Switch to App`}
            <Icon name='lucide:chevron-right' />
          </button>
        )}
        {!preLive && canSwitch && (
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
  // Only an admin upgrades: other users see the trial state without an Upgrade button.
  const canUpgrade = useCanUpgrade()
  const bgCreating = useSandboxStore((s) => s.bgCreating)
  const isGuestShare = useIsGuestShare()
  if (!status) return null

  const isSandbox = status.environment === 'sandbox'

  const days = status.trialDaysLeft ?? 0

  // No trial chip and no Upgrade inside a sandbox: the trial and Upgrade belong to the App.
  // Trial ended: "View only" on every page, also the Upgrade page reached without "See what you built".
  let chip = null
  if ((status.isTrial || isSandbox) && (viewOnly || status.locked)) {
    chip = (
      // A narrow top bar (Ask AI open) drops "· trial ended", then "View only": the lock and Upgrade stay.
      <span className='sbx-chip ro'>
        <Icon className='sbx-chip-lock' name='lucide:lock' />
        <b className='sbx-chip-label'>{t`View only`}</b>
        <span className='sbx-chip-more'> · {t`trial ended`}</span>
        {/* The Upgrade page also has Talk to sales. A sandbox has no Upgrade: Back returns to its ended screen. */}
        {isSandbox ? (
          <button
            className='bk'
            type='button'
            onClick={() => setOpen({ viewOnly: false })}
          >
            {t`Back`}
          </button>
        ) : canUpgrade ? (
          <button type='button' onClick={openUpgrade}>{t`Upgrade`}</button>
        ) : null}
      </span>
    )
  } else if (status.isTrial && !isSandbox) {
    chip = (
      // Pill: "Trial · N days left" + Upgrade. Upgrade is also in Settings → License.
      <span className='sbx-trial'>
        <span
          className='sbx-trial-days'
          title={t`Your free trial ends in ${days} days`}
        >
          <Icon name='lucide:clock' />
          {t`Trial`}
          <span aria-hidden>·</span>
          {days === 1 ? t`1 day left` : t`${days} days left`}
        </span>
        {!isGuestShare && canUpgrade && (
          <button className='sbx-trial-up' type='button' onClick={openUpgrade}>
            <Icon name='lucide:zap' />
            {t`Upgrade`}
          </button>
        )}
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

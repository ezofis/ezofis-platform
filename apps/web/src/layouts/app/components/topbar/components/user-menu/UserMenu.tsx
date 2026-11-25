import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import Menu from '@/components/base/menu/Menu'
import MenuDivider from '@/components/base/menu/MenuDivider'
import MenuItem from '@/components/base/menu/MenuItem'
import showToast from '@/components/base/toast/showToast'
import { AUTO_OPEN_SANDBOX_KEY, flag } from '@/features/sandbox/startInSandbox'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import { reloadToSignIn, resolveSignInPath } from '@/lib/branding/session'
import { clearClassicRuntimeCookie } from '@/lib/classic-gateway'
import authUserStore from '@/stores/authUserStore'
import Language from './components/Language'
import Theme from './components/Theme'
import User from './components/User'
import UserMenuTrigger from './components/UserMenuTrigger'

const UserMenu = () => {
  const { t } = useLingui()
  const navigate = useNavigate()
  const resetAuthState = authUserStore((state) => state.resetAuthState)
  // Shared-link sessions: just the user and Log out.
  const isGuestShare = useIsGuestShare()
  const sandbox = useSandboxStore((state) => state.status)
  const openUpgrade = useSandboxStore((state) => state.openUpgrade)
  const switchEnv = useSandboxStore((state) => state.switchTo)
  const askCreateSandbox = useSandboxStore((state) => state.askCreateSandbox)
  const setSandboxOpen = useSandboxStore((state) => state.setOpen)
  const inSandbox = sandbox?.environment === 'sandbox'
  const isTrial = !!sandbox?.isTrial
  const switchTarget = sandbox?.environment === 'sandbox' ? 'live' : 'sandbox'

  const goto = (slug: string) => {
    navigate({ params: { slug }, to: '/my-account/{-$slug}' })
  }

  const logout = () => {
    const signInPath = resolveSignInPath()
    try {
      sessionStorage.clear()
    } catch {
      // ignore
    }
    clearClassicRuntimeCookie()
    // Hard redirect avoids SPA guard bounce and returns to the branded URL when used
    reloadToSignIn(signInPath)
    resetAuthState()
  }

  return (
    <Menu position='bottom-end' target={<UserMenuTrigger />} width={224}>
      {!isGuestShare && isTrial ? (
        <>
          <MenuItem
            icon='lucide:rocket'
            label={t`Upgrade (${sandbox?.trialDaysLeft ?? 0} days left)`}
            onClick={openUpgrade}
          />
          <MenuDivider />
        </>
      ) : null}
      {/* Started in the sandbox: no Switch to App until the setup has been pushed (the App is still empty). */}
      {!isGuestShare &&
      sandbox?.canSwitch &&
      !(sandbox.environment === 'sandbox' && sandbox.appSetUp === false) ? (
        <>
          <MenuItem
            icon='lucide:arrow-left-right'
            label={
              switchTarget === 'live' ? t`Switch to App` : t`Switch to Sandbox`
            }
            onClick={async () => {
              const error = await switchEnv(switchTarget)
              if (error) showToast({ message: error, variant: 'error' })
            }}
          />
          <MenuDivider />
        </>
      ) : null}
      {!isGuestShare && !sandbox?.canSwitch && sandbox?.canCreateSandbox ? (
        <>
          <MenuItem
            icon='lucide:arrow-left-right'
            label={t`Switch to Sandbox`}
            onClick={() => {
              // No sandbox yet: create it (a copy of the App's setup), then open it when ready.
              flag.set(AUTO_OPEN_SANDBOX_KEY, '1')
              askCreateSandbox()
            }}
          />
          <MenuDivider />
        </>
      ) : null}
      {/* First push only; later changes go through each workflow / folder / form's ⋯ → Push to App. */}
      {!isGuestShare && inSandbox && sandbox?.appSetUp === false ? (
        <>
          <MenuItem
            icon='lucide:cloud-upload'
            label={t`Push everything to App`}
            onClick={() => setSandboxOpen({ pushAllOpen: true })}
          />
          <MenuDivider />
        </>
      ) : null}
      <User />
      <MenuDivider />
      {isGuestShare ? null : (
        <>
          <MenuItem
            icon='lucide:user'
            label={t`Profile`}
            onClick={() => goto('profile')}
          />
          <MenuItem
            icon='lucide:shield'
            label={t`Security`}
            onClick={() => goto('security')}
          />
          <MenuItem
            icon='lucide:settings-2'
            label={t`Preferences`}
            onClick={() => goto('preferences')}
          />
          <MenuDivider />
          <Theme />
          <Language />
          <MenuDivider />
        </>
      )}
      <MenuItem
        icon='lucide:log-out'
        iconClass='text-red-11'
        label={t`Log out`}
        onClick={logout}
      />
    </Menu>
  )
}

UserMenu.displayName = 'UserMenu'
export default UserMenu

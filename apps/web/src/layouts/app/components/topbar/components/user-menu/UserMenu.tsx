import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import Menu from '@/components/base/menu/Menu'
import MenuDivider from '@/components/base/menu/MenuDivider'
import MenuItem from '@/components/base/menu/MenuItem'
import showToast from '@/components/base/toast/showToast'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useShareGuest from '@/hooks/useShareGuest'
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
  const { goToSignUp, isExternalGuest } = useShareGuest()
  const sandbox = useSandboxStore((state) => state.status)
  const switchEnv = useSandboxStore((state) => state.switchTo)
  const setSandboxOpen = useSandboxStore((state) => state.setOpen)
  const createAndOpenSandbox = useSandboxStore(
    (state) => state.createAndOpenSandbox,
  )
  const inSandbox = sandbox?.environment === 'sandbox'

  const goto = (slug: string) => {
    navigate({ params: { slug }, to: '/my-account/{-$slug}' })
  }

  const logout = () => {
    // An external guest has no account to sign in to: logging out leads to sign-up.
    if (isExternalGuest) {
      goToSignUp()
      return
    }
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
    <Menu position='bottom-end' target={<UserMenuTrigger />} width={260}>
      {/* No Upgrade item here: Upgrade has its own button in the top bar. */}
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
          {/* In the sandbox: straight to the App (nothing is copied; each runs its own setup). An older sign-up
              sandbox without an App uses the preLive item below, which creates the App first. */}
          {inSandbox && sandbox?.canSwitch && !sandbox.preLive ? (
            <MenuItem
              description={t`Go to your live workspace`}
              icon='lucide:globe'
              label={t`Switch to App`}
              onClick={async () => {
                const error = await switchEnv('live')
                if (error) showToast({ message: error, variant: 'error' })
              }}
            />
          ) : null}
          {/* In the App: open the sandbox. Not there yet (Activate with Sandbox off): it is created empty now and
              opens on its own setup page, with the demo data and sample invoices. */}
          {!inSandbox && (sandbox?.canSwitch || sandbox?.canCreateSandbox) ? (
            <MenuItem
              description={t`Practise safely with sample data`}
              icon='lucide:flask-conical'
              label={t`Open Sandbox`}
              onClick={async () => {
                if (sandbox?.canSwitch) {
                  const error = await switchEnv('sandbox')
                  if (error) showToast({ message: error, variant: 'error' })
                  return
                }
                // No sandbox yet: create it (empty) and open it, no extra screen in between.
                showToast({
                  message: t`Opening your sandbox…`,
                  variant: 'success',
                })
                const error = await createAndOpenSandbox()
                if (error) showToast({ message: error, variant: 'error' })
              }}
            />
          ) : null}
          {/* Sign-up sandbox with no App yet: Switch to App creates the App first (go live), then opens it. */}
          {inSandbox && sandbox?.preLive ? (
            <MenuItem
              icon='lucide:arrow-left-right'
              label={t`Switch to App`}
              onClick={() => setSandboxOpen({ pushAllOpen: true })}
            />
          ) : null}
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

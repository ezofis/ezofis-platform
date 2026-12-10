import type { ReactNode } from 'react'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import authApi from '@/api/auth'
import AskAI from '@/components/common/ask-ai/AskAI'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import ApiPlaygroundPanel from '@/components/playground/ApiPlaygroundPanel'
import CreditsExhaustedDialog from '@/features/credits/CreditsExhaustedDialog'
import { setupModeOf } from '@/features/sandbox/firstSetup'
import SandboxOverlays from '@/features/sandbox/SandboxOverlays'
import {
  SandboxBanner,
  SandboxMobileBar,
} from '@/features/sandbox/SandboxTopbar'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import BrandingSync from '@/lib/branding/BrandingSync'
import {
  isSignInReloadPending,
  resolveSignInPath,
} from '@/lib/branding/session'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { clearAskAiFolderExplorerQuery } from '@/pages/folders/utils/folderExplorerSession'
import { useIsMobile } from '@/pages/mobile'
import authUserStore from '@/stores/authUserStore'
import useGeoStore from '@/stores/useGeoStore'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import cn from '@/utils/cn'
import { isStaffPath } from '@/utils/staffRoutes'
import requestStore from '../../pages/requests/stores/useRequestStore'
import NewRequest from './components/NewRequest'
import RequestDemoForm from './components/RequestDemoForm'
import ShareGuestBanner from './components/ShareGuestBanner'
import Sidebar from './components/sidebar/Sidebar'
import Topbar from './components/topbar/Topbar'
import useRequestDemoStore from './stores/useRequestDemoStore'

interface Props {
  children: ReactNode
}

const SIDE_PANEL_WIDTH = 420
/** Below this width the Ask AI panel covers the page (full width) instead of squeezing it beside the panel. */
const ASK_AI_COVER_MAX_WIDTH = 899

const AppLayout = ({ children }: Props) => {
  const isNewRequestOpen = requestStore((state) => state.newRequest)
  const closeNewRequest = requestStore((state) => state.closeNewRequest)
  const isAskAIOpen = useAskAIStore((state) => state.isOpen)
  const isAskAIMaximized = useAskAIStore((state: any) => state.isMaximized)
  const isPlaygroundOpen = usePlaygroundStore((state) => state.isOpen)
  // A side panel is docked beside the app (the maximized chat covers it instead; so does Ask AI on a narrow window).
  const isNarrowForAskAI = useIsMobile(ASK_AI_COVER_MAX_WIDTH)
  const isSidePanelDocked =
    (isAskAIOpen && !isAskAIMaximized && !isNarrowForAskAI) || isPlaygroundOpen
  const isDemoFormOpen = useRequestDemoStore((s) => s.isDemoFormOpen)
  const closeDemoForm = useRequestDemoStore((s) => s.closeDemoForm)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const isApSetUpCompleted = useSetupStore((state) => state.isApSetUpCompleted)
  const restrictNavigationUntilApSetup = useSetupStore(
    (state) => state.restrictNavigationUntilApSetup,
  )
  const isAuthenticated = authUserStore((state) => state.isAuthenticated)
  const isMobile = useIsMobile()
  const prevPathRef = useRef(pathname)

  useEffect(() => {
    const prev = prevPathRef.current
    if (prev.startsWith('/folders') && !pathname.startsWith('/folders')) {
      clearAskAiFolderExplorerQuery()
    }
    prevPathRef.current = pathname
  }, [pathname])

  useEffect(() => {
    if (isNewRequestOpen) {
      closeNewRequest()
    }
    if (isDemoFormOpen) {
      closeDemoForm()
    }
  }, [pathname, closeNewRequest, closeDemoForm])

  useEffect(() => {
    useGeoStore.getState().fetchLocation()
  }, [])

  useEffect(() => {
    if (!authUserStore.getState().isAuthenticated) return
    // Gated: runs on browser refresh; skipped if sign-in already loaded session
    authApi.getSession().catch((err) => {
      console.error('Failed to fetch session on app layout mount:', err)
    })
    // Mount-only (browser refresh). Sign-in already calls userSession before entering the app.
  }, [])

  // Sandbox, and an App without a sandbox: a pending first-run setup starts the Accounts Payable wizard and keeps the
  // user on '/'. The DMS choice is started by SandboxOverlays. An App with a sandbox asks with a popup instead.
  // Once per workspace load, so leaving the wizard keeps working as before.
  const setupMode = useSandboxStore((s) => setupModeOf(s.status))
  const chosenSetup = useSandboxStore((s) => s.status?.chosenSetup)
  const sessionConfiguration = authUserStore((s) => s.session?.configuration)
  const incompleteSetupApplied = useRef(false)
  useEffect(() => {
    if (incompleteSetupApplied.current) return
    if (setupMode !== 'required' || chosenSetup === 'dms') return
    if (sessionConfiguration === undefined || sessionConfiguration === null)
      return
    incompleteSetupApplied.current = true
    if (String(sessionConfiguration) !== '0') return
    useSetupStore.getState().setIsSetupStarted(true)
    useSetupStore.getState().setisApSetUpCompleted(false)
    if (pathname !== '/' && !isStaffPath(pathname)) {
      navigate({ replace: true, to: '/' })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupMode, chosenSetup, sessionConfiguration])

  useEffect(() => {
    if (!isAuthenticated) {
      // Logout / 401 is already reloading the page to sign-in.
      if (isSignInReloadPending()) return
      const signInPath = resolveSignInPath()
      navigate({ replace: true, to: signInPath })
      return
    }
    if (
      restrictNavigationUntilApSetup &&
      !isApSetUpCompleted &&
      pathname !== '/' &&
      pathname !== '/upgrade' &&
      // The Stripe success page activates the paid plan; sending it to "/" mid-setup left payments unactivated.
      pathname !== '/upgrade/success' &&
      !isStaffPath(pathname)
    ) {
      navigate({ replace: true, to: '/' })
    }
  }, [
    isAuthenticated,
    isApSetUpCompleted,
    restrictNavigationUntilApSetup,
    pathname,
    navigate,
  ])

  const [isWatchFoxSuccess] = useState(() => {
    if (typeof window === 'undefined') return false
    try {
      return (
        new URLSearchParams(window.location.search).get('status') ===
        'connected'
      )
    } catch {
      return false
    }
  })

  if (isWatchFoxSuccess) {
    return (
      <div className='flex h-screen w-screen items-center justify-center bg-[var(--surface-primary,#f8fafc)]'>
        {children}
      </div>
    )
  }

  // Signed out (Log out, an expired session): nothing of the app shows while the redirect to sign-in happens. Clearing
  // the session first used to leave the pages and the sandbox header on screen for a moment.
  if (!isAuthenticated) return null

  if (isMobile) {
    return (
      <div className='flex min-h-dvh flex-col bg-surface-secondary'>
        <BrandingSync />
        <SandboxMobileBar />
        <div className='flex h-dvh min-h-0 flex-1 flex-col overflow-hidden'>
          {isDemoFormOpen ? <RequestDemoForm /> : children}
        </div>
        <SandboxOverlays />
        <CreditsExhaustedDialog />
      </div>
    )
  }

  return (
    <>
      <BrandingSync />
      {/* Full-width sandbox strip above the sidebar and the page (only inside a sandbox). */}
      <SandboxBanner />
      <Sidebar />

      <div
        style={{ marginRight: isSidePanelDocked ? SIDE_PANEL_WIDTH : 0 }}
        className={cn(
          'flex h-svh flex-col pt-[var(--sbx-h,0px)] transition-[margin-right] duration-200 xl:ml-[56px]',
          isSidePanelDocked && 'sbx-docked',
        )}
      >
        <Topbar />
        <ShareGuestBanner />

        <div className='flex min-h-0 flex-1 bg-[var(--gray-1)]'>
          {!isNewRequestOpen && !isDemoFormOpen && (
            <div className='relative flex min-w-0 flex-1 flex-col overflow-hidden'>
              {children}
            </div>
          )}

          {/* Kept mounted while the demo page is open, so nothing typed in New Submission is lost. */}
          {isNewRequestOpen && (
            <div className={isDemoFormOpen ? 'hidden' : 'contents'}>
              <NewRequest />
            </div>
          )}
          {/* Full page in the content area (never beside another panel). */}
          {isDemoFormOpen && <RequestDemoForm />}
        </div>
      </div>
      <AskAI />
      <ApiPlaygroundPanel />
      <SandboxOverlays />
      <CreditsExhaustedDialog />
    </>
  )
}

export default AppLayout

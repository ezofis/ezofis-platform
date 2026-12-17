// src/stores/authUserStore.ts
import { create } from 'zustand'
import type { User } from '@/schemas/user'
import { resetUserSessionFetchGate } from '@/api/v6/auth'
import { knownSetupMode, locksUntilSetup } from '@/features/sandbox/firstSetup'
import { clearClassicRuntimeCookie, isV6Identity } from '@/lib/classic-gateway'
import { identifyUser } from '@/lib/posthog'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import requestStore from '@/pages/requests/stores/useRequestStore'
import { getFromLocalStorage, setToLocalStorage } from '@/utils/local-storage'

export type DefaultView = Record<string, unknown>
export type Identity = {
  // V6 fields
  accessToken?: string
  expiresIn?: number
  iv?: string
  key?: string
  /** Persisted from login X-Tenant-Id when session payload omits it */
  tenantId?: string
  token?: string
  tokenType?: string
}
export type Session = {
  branding?: null | SessionBranding
  configuration?: number | string
  email: string
  firstName: string
  id: string
  lastName?: string
  name?: string
  permissionKeys?: SessionPermission[] | null
  role?: string
  /** Setup guide steps this user has finished (step ids), saved on the server. */
  setupGuideSteps?: string[]
  tenantId: string
}
/** What the user session says about the tenant's saved branding. The images are loaded by name only when it changed. */
export type SessionBranding = {
  brandingName: string
  encryptedBrandingName: string
  updatedAtUtc: string
}
export type SessionPermission = {
  [key: string]: unknown
  id?: number | string
  key?: string
  menu?: string
  name?: string
  visible?: boolean
}
export type ShareContext = {
  action?: number
  permission?: string
  /** Discriminates what sourceItemId/sourceRepositoryId mean. Defaults to 'folder-item' when absent. */
  resourceType?: ShareResourceType
  shareToken: string
  sourceItemId: string
  /** Only set when resourceType === 'report'. */
  sourceReportId?: string
  sourceRepositoryId: string
  sourceTenantId: string
  workflowInstanceId?: string
}
export type ShareResourceType = 'folder-item' | 'dashboard' | 'report'
export type SignUpUserData = {
  email: string
  firstName: string
  lastName: string
  licenseType: string
  loginType: string | number
  organisation: string
  password: string
}

type Store = {
  defaultView: DefaultView

  identity: Identity | null
  isAuthenticated: boolean
  preferenceId: number
  profileMenus: unknown[]
  session: Session | null
  shareContext: ShareContext | null
  signUpUserData: SignUpUserData
  user: User
  resetAuthState: () => void
  resetSignUpUserData: () => void
  setDefaultView: (view: DefaultView) => void
  setIdentity: (identity: Identity | null) => void
  setPreferenceId: (id: number) => void
  setProfileMenu: (menus: unknown[]) => void
  setSession: (session: Session | null) => void
  setShareContext: (context: ShareContext | null) => void
  setSignUpUserData: (partial: Partial<SignUpUserData>) => void
  setUser: (user: User) => void
}
const emptySignUp: SignUpUserData = {
  email: '',
  firstName: '',
  lastName: '',
  licenseType: '3', // keep string to match your type
  loginType: '',
  organisation: '',
  password: '',
}
const authUserStore = create<Store>()((set) => {
  // Hydrate from localStorage on first load
  let identity: Identity | null = null
  let session: Session | null = null

  if (globalThis.window !== undefined) {
    const storedIdentity = (getFromLocalStorage('identity') as Identity) ?? null
    // Classic (V5) identity shares the same key; do not treat it as a V6 session.
    identity = isV6Identity(storedIdentity) ? storedIdentity : null
    session = identity
      ? ((getFromLocalStorage('session') as Session) ?? null)
      : null
  }

  return {
    defaultView: {},

    identity,
    isAuthenticated: isV6Identity(identity),
    preferenceId: 0,
    profileMenus: [],
    session,
    shareContext: (() => {
      if (globalThis.window === undefined) return null
      try {
        const raw = sessionStorage.getItem('ezofis.repositoryShareContext')
        if (!raw) return null
        return JSON.parse(raw) as ShareContext
      } catch {
        return null
      }
    })(),
    signUpUserData: emptySignUp,

    user: {
      createdAt: '',
      createdBy: '',
      email: 'charles@ezofis.com',
      id: 1,
      name: 'Charles Vinoth',
      profile: {
        avatarUrl: '',
        department: '',
        jobTitle: '',
        phoneNumber: '+91-9876543210',
        twoStepVerification: {
          enabled: true,
          method: 'email',
        },
      },
      role: 'Admin',
      signUpMethod: 'email',
      updatedAt: '',
      updatedBy: '',
      onBoardingCompleted: true,
    },

    resetAuthState: () => {
      // Clear auth in memory first so route guards immediately treat the user as logged out
      set(() => ({
        defaultView: {},
        identity: null,
        isAuthenticated: false,
        preferenceId: 0,
        profileMenus: [],
        session: null,
        shareContext: null,
        signUpUserData: emptySignUp,
      }))

      resetUserSessionFetchGate()

      if (globalThis.window !== undefined) {
        clearClassicRuntimeCookie()
        globalThis.localStorage.removeItem('identity')
        globalThis.localStorage.removeItem('session')
        globalThis.localStorage.removeItem('isApSetUpCompleted')
        globalThis.localStorage.removeItem('restrictNavigationUntilApSetup')
        try {
          sessionStorage.removeItem('ezofis.repositoryShareContext')
          sessionStorage.removeItem('shareToken')
          sessionStorage.removeItem('tenantId')
          sessionStorage.removeItem('repositoryId')
          sessionStorage.removeItem('itemId')
          sessionStorage.removeItem('shareAction')
          sessionStorage.removeItem('sharePermission')
          // The trial-ended screen shows once per sign-in (TRIAL_CARD_SHOWN_KEY in features/sandbox/sandboxLocked).
          sessionStorage.removeItem('ezofis-trial-card-shown')
          // The first-setup popup asks again on each sign-in while the setup is put off (features/sandbox/firstSetup).
          sessionStorage.removeItem('ezofis-setup-prompt-answered')
        } catch {
          // ignore
        }
      }

      // Reset setup after auth is cleared (avoids AP-setup flash / redirect loops)
      try {
        useSetupStore.getState().resetSetupState()
      } catch (err) {
        console.error('Failed to reset setup store state:', err)
      }

      // The open request is kept in sessionStorage: left there, it reopens after the next sign-in in this tab,
      // possibly for another user.
      try {
        requestStore.getState().resetSession()
      } catch (err) {
        console.error('Failed to reset request store state:', err)
      }
    },

    resetSignUpUserData: () =>
      set(() => ({
        signUpUserData: emptySignUp,
      })),
    setDefaultView: (view) => set(() => ({ defaultView: view })),
    setIdentity: (identity) =>
      set((state) => {
        // A new login for another organization (sign-up, sign-in, switch) makes the saved session stale: it would
        // carry the old organization's user id (e.g. onboarding saved answers for a user that no longer exists).
        const nextTenant = (identity as { tenantId?: string } | null)?.tenantId
        const sessionTenant = state.session?.tenantId
        const stale =
          Boolean(state.session) &&
          (!identity ||
            (nextTenant != null &&
              sessionTenant != null &&
              String(nextTenant) !== String(sessionTenant)))
        if (stale && globalThis.window !== undefined) {
          globalThis.localStorage.removeItem('session')
        }
        return {
          identity,
          isAuthenticated: isV6Identity(identity),
          ...(stale ? { session: null } : {}),
        }
      }),
    setPreferenceId: (id) => set(() => ({ preferenceId: id })),
    setProfileMenu: (menus) => set(() => ({ profileMenus: menus })),

    setSession: (session) => {
      const permissionKeys = session
        ? Array.isArray(session.permissionKeys) &&
          session.permissionKeys.length > 0
          ? session.permissionKeys
          : Array.isArray((session as any).permissions) &&
              (session as any).permissions.length > 0
            ? (session as any).permissions
            : Array.isArray((session as any).menus) &&
                (session as any).menus.length > 0
              ? (session as any).menus
              : session?.permissionKeys || null
        : null

      const nextSession = session
        ? {
            ...session,
            permissionKeys,
          }
        : null

      if (nextSession?.id) {
        identifyUser(nextSession.id, nextSession.tenantId)
      }
      if (nextSession && 'configuration' in nextSession) {
        const isCompleted = String(nextSession.configuration) !== '0'
        const setupStoreState = useSetupStore.getState()
        setupStoreState.setisApSetUpCompleted(isCompleted)
        // Only an App without a sandbox locks the other pages until the setup is done (an unknown mode locks too).
        setupStoreState.setRestrictNavigationUntilApSetup(
          locksUntilSetup(
            nextSession.configuration,
            knownSetupMode(nextSession.tenantId),
          ),
        )
      }

      if (globalThis.window !== undefined && nextSession) {
        setToLocalStorage(nextSession, 'session')
      }

      set(() => ({ session: nextSession }))
    },

    setShareContext: (context) => {
      if (globalThis.window !== undefined) {
        try {
          if (!context) {
            sessionStorage.removeItem('ezofis.repositoryShareContext')
            sessionStorage.removeItem('shareToken')
            sessionStorage.removeItem('tenantId')
            sessionStorage.removeItem('repositoryId')
            sessionStorage.removeItem('itemId')
            sessionStorage.removeItem('shareAction')
            sessionStorage.removeItem('sharePermission')
          } else {
            sessionStorage.setItem(
              'ezofis.repositoryShareContext',
              JSON.stringify(context),
            )
            sessionStorage.setItem('shareToken', context.shareToken)
            sessionStorage.setItem('tenantId', context.sourceTenantId)
            sessionStorage.setItem('repositoryId', context.sourceRepositoryId)
            sessionStorage.setItem('itemId', context.sourceItemId)
            if (context.action != null) {
              sessionStorage.setItem('shareAction', String(context.action))
            }
            if (context.permission) {
              sessionStorage.setItem('sharePermission', context.permission)
            }
          }
        } catch {
          // ignore storage failures
        }
      }
      set(() => ({ shareContext: context }))
    },

    setSignUpUserData: (partial) =>
      set((state) => ({
        signUpUserData: {
          ...state.signUpUserData,
          ...partial,
        },
      })),

    setUser: (user: User) => set(() => ({ user })),
  }
})

if (globalThis.window !== undefined) {
  const syncTabAuth = () => {
    const { isAuthenticated } = authUserStore.getState()
    if (isAuthenticated) {
      const storedIdentity = globalThis.localStorage.getItem('identity')
      if (!storedIdentity) {
        authUserStore.getState().resetAuthState()
      }
    }
  }

  // Another tab changed the sign-in. Only a removed identity is a sign-out. A new identity (e.g. App ⇄ Sandbox
  // switch: identity replaced, session removed, page reloaded) must not sign this tab out: that removed the identity
  // for every tab, so the switching tab reloaded signed out. Follow the switch instead.
  globalThis.window.addEventListener('storage', (event) => {
    if (event.key !== 'identity') return
    if (!event.newValue) {
      authUserStore.getState().resetAuthState()
    } else if (event.oldValue && event.newValue !== event.oldValue) {
      globalThis.location.reload()
    }
  })

  globalThis.window.addEventListener('visibilitychange', () => {
    if (globalThis.document.visibilityState === 'visible') {
      syncTabAuth()
    }
  })

  globalThis.window.addEventListener('focus', syncTabAuth)
}

export default authUserStore

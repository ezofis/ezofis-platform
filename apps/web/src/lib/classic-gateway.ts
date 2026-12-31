import { getFromLocalStorage, setToLocalStorage } from '@/utils/local-storage'

const CLASSIC_PORTAL_SCOPE_KEY = 'classicPortalScope'
const CLASSIC_RUNTIME_COOKIE = 'ezofis-runtime'
const CLASSIC_RUNTIME_VALUE = 'v5'

export type ClassicPortalScope = {
  portalId: string
  tenantId: string
}

type IdentityLike = {
  accessToken?: unknown
  iv?: unknown
  key?: unknown
  token?: unknown
}

const asIdentity = (value: unknown): IdentityLike | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as IdentityLike)
    : null

export const getClassicPath = () => {
  const configured = String(import.meta.env.VITE_V5_CLASSIC_PATH || '/v5')
  if (!configured.startsWith('/')) return '/v5'
  return configured.replace(/\/+$/, '') || '/v5'
}

export const isV6Identity = (value: unknown) => {
  const identity = asIdentity(value)
  return (
    typeof identity?.accessToken === 'string' && identity.accessToken.length > 0
  )
}

export const isClassicIdentity = (value: unknown) => {
  const identity = asIdentity(value)
  return (
    typeof identity?.token === 'string' &&
    identity.token.length > 0 &&
    typeof identity?.key === 'string' &&
    identity.key.length > 0 &&
    typeof identity?.iv === 'string' &&
    identity.iv.length > 0 &&
    !isV6Identity(identity)
  )
}

// Hosts whose nginx serves Classic under /v5/ and its API under /v5-api/ (apps/web/nginx.conf), so V5 customers sign in
// here and keep this address. app.ezofis.com is listed ahead of the day it moves from the V5 App Service to V6.
const CLASSIC_GATEWAY_HOSTS = new Set([
  '127.0.0.1',
  'app.ezofis.com',
  'cloud.ezofis.com',
  'ezofis-prod-app-staging.azurewebsites.net',
  'ezofis-prod-app.azurewebsites.net',
  'localhost',
])

export const isClassicGatewayHost = (hostname: string) =>
  CLASSIC_GATEWAY_HOSTS.has(hostname.trim().toLowerCase())

export const isClassicGatewayEnabled = () => {
  if (globalThis.window === undefined) return false

  const flag = String(import.meta.env.VITE_ENABLE_V5_GATEWAY || '')
    .trim()
    .toLowerCase()
  if (flag === 'false' || flag === '0' || flag === 'off') return false
  if (flag === 'true' || flag === '1' || flag === 'on') return true

  return isClassicGatewayHost(globalThis.location.hostname)
}

export const getV5ApiBaseUrl = () => {
  const configured = String(import.meta.env.VITE_V5_API_URL || '').trim()
  if (configured) return configured.replace(/\/+$/, '')

  if (
    globalThis.window !== undefined &&
    isClassicGatewayHost(globalThis.location.hostname)
  ) {
    return '/v5-api/api'
  }

  return 'https://api.ezofis.com/api'
}

export const setClassicRuntimeCookie = () => {
  if (globalThis.document === undefined) return
  document.cookie = `${CLASSIC_RUNTIME_COOKIE}=${CLASSIC_RUNTIME_VALUE}; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 12}`
}

export const clearClassicRuntimeCookie = () => {
  if (globalThis.document === undefined) return
  document.cookie = `${CLASSIC_RUNTIME_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
}

const asPortalScope = (value: unknown): ClassicPortalScope | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const tenantId = String(record.tenantId || '').trim()
  const portalId = String(record.portalId || '').trim()
  if (!tenantId || !portalId) return null
  return { portalId, tenantId }
}

export const getClassicPortalScope = () =>
  asPortalScope(getFromLocalStorage(CLASSIC_PORTAL_SCOPE_KEY))

export const persistClassicPortalScope = (
  tenantId: string,
  portalId: string,
) => {
  const scope = asPortalScope({ portalId, tenantId })
  if (!scope) return false
  setToLocalStorage(scope, CLASSIC_PORTAL_SCOPE_KEY)
  return true
}

// A portal sign-in is saved under the same key as a Classic app sign-in. Its token is noted so the two can be told
// apart; a scope with no note is a portal sign-in saved before the note existed.
const CLASSIC_PORTAL_TOKEN_KEY = 'ezofis-classic-portal-token'

/** True when the saved Classic identity belongs to a portal, which is not a sign-in to the Classic app. */
export const isClassicPortalIdentity = (identity: unknown) => {
  if (!isClassicIdentity(identity)) return false
  const token = getFromLocalStorage(CLASSIC_PORTAL_TOKEN_KEY)
  if (token) return token === asIdentity(identity)?.token
  return Boolean(getClassicPortalScope())
}

export const hasClassicPortalSession = (tenantId: string, portalId: string) => {
  if (!isClassicIdentity(getFromLocalStorage('identity'))) return false
  const scope = getClassicPortalScope()
  return (
    String(scope?.tenantId || '') === String(tenantId) &&
    String(scope?.portalId || '') === String(portalId)
  )
}

export const clearClassicPortalSession = () => {
  if (globalThis.window === undefined) return
  const identity = getFromLocalStorage('identity')
  globalThis.localStorage.removeItem(CLASSIC_PORTAL_TOKEN_KEY)
  if (isV6Identity(identity)) {
    globalThis.localStorage.removeItem(CLASSIC_PORTAL_SCOPE_KEY)
    return
  }
  globalThis.localStorage.removeItem('identity')
  globalThis.localStorage.removeItem('session')
  globalThis.localStorage.removeItem(CLASSIC_PORTAL_SCOPE_KEY)
}

export const persistClassicIdentity = (
  identity: unknown,
  portal?: ClassicPortalScope,
) => {
  if (!isClassicIdentity(identity)) return false
  setToLocalStorage(identity, 'identity')
  globalThis.localStorage.removeItem('session')
  if (portal?.tenantId && portal?.portalId) {
    persistClassicPortalScope(portal.tenantId, portal.portalId)
    setToLocalStorage(asIdentity(identity)?.token, CLASSIC_PORTAL_TOKEN_KEY)
  } else {
    globalThis.localStorage.removeItem(CLASSIC_PORTAL_SCOPE_KEY)
    globalThis.localStorage.removeItem(CLASSIC_PORTAL_TOKEN_KEY)
  }
  return true
}

// Classic's top-level routes (E:\EZOFIS\V5\App\src\router). Old Classic links on app.ezofis.com (emails, bookmarks) use
// them; V6 routes that share a name but are public V6 pages (/auth, /portals) are left out on purpose.
const CLASSIC_ROUTE_ROOTS = new Set([
  'Account',
  'capture',
  'charts',
  'collabora-viewer',
  'credits',
  'custom',
  'dashboard',
  'db-connect',
  'dev-status',
  'form',
  'forms',
  'gcp',
  'getAToken',
  'groups',
  'integration',
  'KycAgent',
  'leave',
  'mobileUpload',
  'onedrive',
  'ProcureAgent',
  'profile',
  'reports',
  'repositories',
  'scratch-pad',
  'search',
  'settings',
  'signUp',
  'slack',
  'tasks',
  'upload-and-index',
  'users',
  'workflows',
  'workspaces',
])

// Classic roots V6 also has pages under. V6's own guard asks signed-out people to sign in there.
const SHARED_ROUTE_ROOTS = new Set([
  'forms',
  'reports',
  'search',
  'settings',
  'tasks',
  'workflows',
])

// Classic pages that open without signing in (the route guard in V5's src/router/index.js): public forms, phone uploads
// from a QR code and external requests. V6 has no page at these addresses. Like Classic's router, case does not matter.
const CLASSIC_PUBLIC_ROUTES = [
  /^\/form\/[^/]+\/[^/]+\/?$/i,
  /^\/form\/entries\/[^/]+\/[^/]+\/[^/]+\/?$/i,
  /^\/mobileUpload\/[^/]+\/[^/]+\/[^/]+\/?$/i,
  /^\/workflows\/(?:(?:history|preview)\/)?[^/]+\/[^/]+\/[^/]+\/[^/]+\/?$/i,
  /^\/workflows\/(?:tanker|verifier)\/?$/i,
]

export const isClassicPublicPath = (pathname: string) =>
  CLASSIC_PUBLIC_ROUTES.some((route) => route.test(pathname))

// Classic's portal admin pages. V6 would read /portals/browse as a portal called "browse".
const CLASSIC_PORTAL_ADMIN =
  /^\/portals\/(?:browse|overview|trash|builder(?:\/[^/]+)?)\/?$/i

/**
 * Where a page load should go instead of V6, so old Classic links keep working once app.ezofis.com serves V6. Classic's
 * public pages go to the Classic path for everyone, signed in or not. The site root and Classic's other routes go there
 * only for someone signed in to Classic only (Classic identity saved, no V6 identity). Query and hash are kept.
 * Signed-out people on a Classic page V6 does not have go to the sign-in (or sign-up) page, as they did on Classic.
 * Everything else, and every V6 public page, gets null.
 */
export const getClassicRedirectTarget = (
  location: Pick<Location, 'hash' | 'pathname' | 'search'>,
  identity: unknown,
) => {
  const classicPath = getClassicPath()
  const { hash, pathname, search } = location
  if (
    pathname === classicPath ||
    pathname.startsWith(`${classicPath}/`) ||
    pathname === '/v5app' ||
    pathname.startsWith('/v5app/')
  ) {
    return null
  }

  const target = `${classicPath}${pathname}${search}${hash}`
  if (isClassicPublicPath(pathname)) return target

  const root = pathname.split('/')[1] || ''
  if (!isClassicIdentity(identity)) {
    if (isV6Identity(identity)) return null
    if (root === 'signUp') return '/sign-up'
    const isClassicOnlyPage =
      CLASSIC_PORTAL_ADMIN.test(pathname) ||
      (CLASSIC_ROUTE_ROOTS.has(root) && !SHARED_ROUTE_ROOTS.has(root))
    return isClassicOnlyPage ? '/sign-in' : null
  }
  if (CLASSIC_PORTAL_ADMIN.test(pathname)) return target

  return !root || CLASSIC_ROUTE_ROOTS.has(root) ? target : null
}

/** Sends Classic's links and Classic-only sessions to Classic before V6 renders. True when the page is leaving. */
export const redirectToClassicIfNeeded = () => {
  if (!isClassicGatewayEnabled()) return false
  const saved = getFromLocalStorage('identity')
  // Someone signed in to a portal only is not signed in to the Classic app, which would just ask them to sign in.
  const identity = isClassicPortalIdentity(saved) ? null : saved
  const target = getClassicRedirectTarget(globalThis.location, identity)
  if (!target) return false
  // Opening a public Classic page is not signing in to Classic.
  if (isClassicIdentity(identity)) setClassicRuntimeCookie()
  globalThis.location.replace(target)
  return true
}

export const enterClassic = () => {
  setClassicRuntimeCookie()
  globalThis.location.assign(`${getClassicPath()}/`)
}

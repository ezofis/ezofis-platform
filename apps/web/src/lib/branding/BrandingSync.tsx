import { useEffect } from 'react'
import {
  getBrandingByEncryptedName,
  resolveBrandingFromResponse,
} from '@/api/v6/branding'
import authUserStore from '@/stores/authUserStore'
import { trimImageDataUrl } from '@/utils/trimImage'
import {
  applyBrandingFromSession,
  BRANDING_STORAGE_KEYS,
  BRANDING_UPDATED_EVENT,
  clearBrandingSession,
  isSameInstant,
  persistBrandingJsonToSession,
  readBrandingSession,
  writeBrandingSession,
} from './session'

const hasSessionColors = () =>
  Boolean(
    readBrandingSession(BRANDING_STORAGE_KEYS.light) ||
    readBrandingSession(BRANDING_STORAGE_KEYS.dark),
  )

// One request per branding name at a time: React runs effects twice in development, and a re-render during the load
// would otherwise ask for the same branding again.
const inFlightLoads = new Map<
  string,
  ReturnType<typeof getBrandingByEncryptedName>
>()
const loadBrandingByName = (encryptedName: string) => {
  const existing = inFlightLoads.get(encryptedName)
  if (existing) return existing
  const request = getBrandingByEncryptedName(encryptedName).finally(() => {
    inFlightLoads.delete(encryptedName)
  })
  inFlightLoads.set(encryptedName, request)
  return request
}

const BrandingSync = () => {
  const isAuthenticated = authUserStore((state) => state.isAuthenticated)
  const tenantId = authUserStore((state) => state.session?.tenantId)
  const sessionLoaded = authUserStore((state) => Boolean(state.session))
  const encryptedName = authUserStore(
    (state) => state.session?.branding?.encryptedBrandingName,
  )
  const updatedAtUtc = authUserStore(
    (state) => state.session?.branding?.updatedAtUtc,
  )

  useEffect(() => {
    applyBrandingFromSession()

    const trimStoredAssets = async () => {
      const logo = readBrandingSession(BRANDING_STORAGE_KEYS.logo)
      const favicon = readBrandingSession(BRANDING_STORAGE_KEYS.favicon)
      const [nextLogo, nextFavicon] = await Promise.all([
        logo ? trimImageDataUrl(logo) : Promise.resolve(''),
        favicon ? trimImageDataUrl(favicon) : Promise.resolve(''),
      ])
      let changed = false
      if (nextLogo && nextLogo !== logo) {
        writeBrandingSession(BRANDING_STORAGE_KEYS.logo, nextLogo)
        changed = true
      }
      if (nextFavicon && nextFavicon !== favicon) {
        writeBrandingSession(BRANDING_STORAGE_KEYS.favicon, nextFavicon)
        changed = true
      }
      if (changed) {
        window.dispatchEvent(new CustomEvent(BRANDING_UPDATED_EVENT))
      }
    }

    void trimStoredAssets()

    const onUpdate = () => applyBrandingFromSession()
    window.addEventListener(BRANDING_UPDATED_EVENT, onUpdate)
    return () => window.removeEventListener(BRANDING_UPDATED_EVENT, onUpdate)
  }, [])

  // The tenant's branding comes with the user session as a small summary (name + last change). The images are
  // loaded by name only when that last-change time differs from what is already stored, so a tenant without
  // branding makes no extra call and one with branding makes one call per change.
  useEffect(() => {
    if (!isAuthenticated || !sessionLoaded) return

    applyBrandingFromSession()

    // Branding left in this tab by another tenant must not carry over.
    const storedTenant = readBrandingSession(BRANDING_STORAGE_KEYS.tenantId)
    if (storedTenant && tenantId && storedTenant !== tenantId) {
      clearBrandingSession()
    }

    if (!encryptedName || !updatedAtUtc) return
    if (
      hasSessionColors() &&
      isSameInstant(
        readBrandingSession(BRANDING_STORAGE_KEYS.updatedAt),
        updatedAtUtc,
      )
    ) {
      return
    }

    let cancelled = false

    const load = async () => {
      const byName = await loadBrandingByName(encryptedName)
      if (cancelled || !byName.data) return
      const resolved = resolveBrandingFromResponse(byName.data)
      if (!resolved.json) return
      persistBrandingJsonToSession(resolved.json, {
        encryptedName: resolved.encryptedBrandingName || encryptedName,
      })
      writeBrandingSession(BRANDING_STORAGE_KEYS.updatedAt, updatedAtUtc)
      if (tenantId)
        writeBrandingSession(BRANDING_STORAGE_KEYS.tenantId, tenantId)
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [isAuthenticated, sessionLoaded, tenantId, encryptedName, updatedAtUtc])

  return null
}

BrandingSync.displayName = 'BrandingSync'
export default BrandingSync

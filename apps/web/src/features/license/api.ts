import { useQuery } from '@tanstack/react-query'
import { axiosV6 } from '@/api/axios'

/** Customer side of the License Module: `api/license/*`. */

export type ApplyPreview = {
  after: LicenseStateSnapshot
  before: LicenseStateSnapshot
  payload: {
    credits?: { amount?: null | number; cycle: string; mode: string }
    features: { code: string; qty: number }[]
    issued_at: string
    key_id: string
    plan?: string
    term?: { end: string; start: string }
    type: string
    users?: number
  }
}
export type CurrentLicense = {
  canCreateSandbox: boolean
  creditMode: 'FAIR_USAGE' | 'METERED'
  features: { code: string; qty: number }[]
  isLegacy: boolean
  isPaid: boolean
  isTrial: boolean
  maxUsers: number
  plan: LicensePlanCode
  planName: string
  status: LicenseStatus
  tenantId: string
  termEnd: null | string
  termStart: null | string
  usersInUse: number
}

export type LicensePlanCode = 'BUSINESS' | 'ENTERPRISE' | 'STARTER' | 'TRIAL'

export type LicenseRuleError = { code: string; message: string }

export type LicenseStateSnapshot = {
  creditMode: string
  maxUsers: number
  plan: LicensePlanCode
  status: LicenseStatus
  termEnd: null | string
  termStart: null | string
}

export type LicenseStatus =
  'ACTIVE' | 'EXPIRED' | 'GRACE' | 'READ_ONLY' | 'TRIAL'

/** POST license/upgrade: a plan key was issued for this workspace (not applied yet). The code is shown once. */
export type UpgradeIssued = {
  activationCode: string
  keyId: string
  plan: LicensePlanCode
  users: number
}

export type UpgradePlan = 'Business' | 'Enterprise' | 'Starter'

/** POST license/apply: the key is active. */
export type UpgradeResult = {
  after: LicenseStateSnapshot
  before: LicenseStateSnapshot
  keyId: string
  license: CurrentLicense
}

/** Names from license_authority.la_feature_catalogue. */
export const FEATURE_NAMES: Record<string, string> = {
  ADV_AUDIT: 'Advanced audit & retention',
  API_ACCESS: 'API access & ERP connectors',
  CAPTURE_STATION: 'Capture Station (PC-based scanning)',
  MULTI_AGENT: 'Multi-agent workflows',
  PORTAL: 'External portals',
  SSO_SAML: 'SSO / SAML',
  STORAGE_GB: 'Extra EZOFIS-hosted storage',
}

export const featureLabel = (f: { code: string; qty: number }) => {
  const name = FEATURE_NAMES[f.code] ?? f.code
  return f.qty > 1 ? `${name} ×${f.qty}` : name
}

export const licenseQueryKey = ['license', 'current'] as const

export const getCurrentLicense = async (): Promise<CurrentLicense> =>
  (await axiosV6.get<CurrentLicense>('license/current')).data

/** The workspace's plan, status and seats. A sandbox gets its App's license. */
export const useCurrentLicense = (enabled = true) =>
  useQuery({
    enabled,
    queryFn: getCurrentLicense,
    queryKey: licenseQueryKey,
    staleTime: 60_000,
  })

/** Self-serve upgrade: issues a plan key for this workspace and returns its activation code (applied separately). */
export const upgradeLicense = async (plan: UpgradePlan, users: number) =>
  (await axiosV6.post<UpgradeIssued>('license/upgrade', { plan, users })).data

export const previewLicenseKey = async (body: {
  code?: string
  license?: string
}) => (await axiosV6.post<ApplyPreview>('license/preview', body)).data

export const applyLicenseKey = async (body: {
  code?: string
  license?: string
}) => (await axiosV6.post<UpgradeResult>('license/apply', body)).data

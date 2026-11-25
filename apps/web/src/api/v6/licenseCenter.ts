import { axiosV6 } from '../axios'

/** License Center (EZOFIS staff). API: `api/admin/license/*`, PlatformStaff only. */

export type KeyCreated = {
  activationCode: null | string
  approvalReasons: string[]
  email: KeyEmail | null
  key: LicenseKey
}

/** Result of emailing a new code to the customer's admin (null when no code was issued). */
export type KeyEmail = { error: null | string; sentTo: null | string }

export type KeyPreview = {
  approvalReasons: string[]
  current: LicenseState
  errors: LicenseRuleError[]
  payload: LicensePayload
}

export type KeyRequest = {
  creditMode?: 'FAIR_USAGE' | 'METERED'
  credits?: null | number
  deploymentId: string
  extendDays?: null | number
  features?: LicenseFeatureQty[]
  graceDays?: null | number
  orderRef?: string
  plan?: string
  termEnd?: null | string
  termStart?: null | string
  type: LicenseKeyType
  users?: null | number
}

export type LicenseApprovalRow = {
  approval: {
    approvalId: string
    comment: null | string
    decidedAt: null | string
    decidedBy: null | string
    keyId: string
    reasons: string[]
    requestedAt: string
    requestedBy: string
    status: 'APPROVED' | 'PENDING' | 'REJECTED'
  }
  customerId: string
  customerName: string
  entityName: string
  key: LicenseKey
}

export type LicenseCatalogue = {
  features: LicenseFeature[]
  keyTypes: LicenseKeyType[]
  plans: LicensePlan[]
}

export type LicenseCustomerDetail = {
  customer: Omit<LicenseCustomerRow, 'deployments' | 'entities'>
  entities: {
    country: null | string
    createdAt: string
    deployments: LicenseDeployment[]
    entityId: string
    legalName: string
  }[]
  keys: LicenseKey[]
}

export type LicenseCustomerRow = {
  contactEmail: null | string
  createdAt: string
  crmRef: null | string
  customerId: string
  deployments: number
  entities: number
  name: string
  region: null | string
}

export type LicenseDeployment = {
  createdAt: string
  deploymentId: string
  installationId: null | string
  license: LicenseState | null
  mode: 'CLOUD' | 'ONPREM'
  sandboxTenantId: null | string
  tenantId: null | string
  tenantName: null | string
}

export type LicenseFeature = {
  allowedPlans: string[]
  featureCode: string
  name: string
  qtyType: 'DEVICES' | 'GB' | 'ONOFF' | 'PORTALS'
}

export type LicenseFeatureQty = { code: string; qty: number }

export type LicenseKey = {
  activatedAt: null | string
  activatedBy: null | string
  activationWindowEnd: null | string
  createdAt: string
  createdBy: string
  deploymentId: string
  hasCode: boolean
  hasToken: boolean
  issuedAt: null | string
  keyId: string
  kid: null | string
  orderRef: null | string
  payload: LicensePayload
  planCode: null | string
  /** Contact the customer gave with an upgrade request; null for keys staff created. */
  requestContact: null | { email: string; orgName: string; phone: string }
  revokedAt: null | string
  revokedBy: null | string
  revokeReason: null | string
  source: string
  status: LicenseKeyStatus
  type: LicenseKeyType
}

export type LicenseKeyStatus =
  | 'ACTIVATED'
  | 'ISSUED'
  | 'PENDING_APPROVAL'
  | 'REJECTED'
  | 'REVOKED'
  | 'SUPERSEDED'

export type LicenseKeyType =
  | 'ADDON_CREDITS'
  | 'ADDON_USERS'
  | 'FEATURE'
  | 'PLAN_ACTIVATION'
  | 'PLAN_UPGRADE'
  | 'RENEWAL'
  | 'TRIAL_EXTENSION'

export type LicensePayload = {
  activate_by?: string
  approved_by?: string
  binding: { mode: string; tenant_id?: string }
  credits?: {
    amount?: null | number
    cycle: string
    expires?: string
    mode: 'FAIR_USAGE' | 'METERED'
  }
  customer_id: string
  entity_id: string
  features: LicenseFeatureQty[]
  grace_days: number
  issued_at: string
  issued_by: string
  key_id: string
  order_ref?: string
  plan?: string
  term?: { coterm: boolean; end: string; start: string }
  type: LicenseKeyType
  users?: number
}

export type LicensePlan = {
  creditCycle: 'MONTHLY' | 'ONE_OFF' | 'YEARLY'
  creditsPerUser: null | number
  defaultGraceDays: number
  features: LicenseFeatureQty[]
  maxExtensions: number
  maxUsers: null | number
  minCredits: number
  minUsers: number
  name: string
  planCode: string
  rank: number
}

export type LicenseRuleError = { code: string; message: string }

export type LicenseState = {
  creditMode: 'FAIR_USAGE' | 'METERED'
  features: LicenseFeatureQty[]
  isLegacy: boolean
  maxUsers: number
  plan: string
  status: string
  termEnd: null | string
  termStart: null | string
  trialExtensions: number
}

export type LicenseTenantRow = {
  createdAtUtc: string
  deploymentId: null | string
  email: null | string
  id: string
  name: string
  subscriptionStatus: string
}

const base = 'admin/license'

/** Keys waiting for approval (all) and how many of them are customers' own upgrade requests. */
export type LicensePending = { approvals: number; customerRequests: number }

export const getLicensePending = async (): Promise<LicensePending> =>
  (await axiosV6.get<LicensePending>(`${base}/pending`)).data

export const getLicenseCatalogue = async (): Promise<LicenseCatalogue> =>
  (await axiosV6.get<LicenseCatalogue>(`${base}/catalogue`)).data

export const getLicenseCustomers = async (
  search?: string,
): Promise<LicenseCustomerRow[]> =>
  (
    await axiosV6.get<LicenseCustomerRow[]>(`${base}/customers`, {
      params: { search },
    })
  ).data

export const createLicenseCustomer = async (body: {
  contactEmail?: string
  crmRef?: string
  name: string
  region?: string
}) =>
  (await axiosV6.post<{ customerId: string }>(`${base}/customers`, body)).data

export const getLicenseCustomer = async (
  customerId: string,
): Promise<LicenseCustomerDetail> =>
  (await axiosV6.get<LicenseCustomerDetail>(`${base}/customers/${customerId}`))
    .data

export const createLicenseEntity = async (
  customerId: string,
  body: { country?: string; legalName: string },
) => (await axiosV6.post(`${base}/customers/${customerId}/entities`, body)).data

export const createLicenseDeployment = async (
  entityId: string,
  tenantId: string,
) =>
  (await axiosV6.post(`${base}/entities/${entityId}/deployments`, { tenantId }))
    .data

export const searchLicenseTenants = async (
  search: string,
): Promise<LicenseTenantRow[]> =>
  (
    await axiosV6.get<LicenseTenantRow[]>(`${base}/tenants`, {
      params: { search },
    })
  ).data

export const previewLicenseKey = async (
  body: KeyRequest,
): Promise<KeyPreview> =>
  (await axiosV6.post<KeyPreview>(`${base}/keys/preview`, body)).data

export const createLicenseKey = async (body: KeyRequest): Promise<KeyCreated> =>
  (await axiosV6.post<KeyCreated>(`${base}/keys`, body)).data

export const getLicenseKeys = async (params: {
  deploymentId?: string
  status?: string
}): Promise<LicenseKey[]> =>
  (await axiosV6.get<LicenseKey[]>(`${base}/keys`, { params })).data

export const regenerateLicenseCode = async (keyId: string) =>
  (
    await axiosV6.post<{ activationCode: string; email: KeyEmail | null }>(
      `${base}/keys/${keyId}/regenerate-code`,
    )
  ).data

export const revokeLicenseKey = async (keyId: string, reason: string) =>
  (await axiosV6.post<LicenseKey>(`${base}/keys/${keyId}/revoke`, { reason }))
    .data

export const downloadLicenseFile = async (keyId: string) => {
  const res = await axiosV6.get<Blob>(`${base}/keys/${keyId}/lic`, {
    responseType: 'blob',
  })
  const match = /filename="?([^";]+)"?/.exec(
    String(res.headers['content-disposition'] ?? ''),
  )
  const url = URL.createObjectURL(res.data)
  const a = document.createElement('a')
  a.href = url
  a.download = match?.[1] ?? `${keyId}.lic`
  a.click()
  URL.revokeObjectURL(url)
}

export const getLicenseApprovals = async (
  status = 'PENDING',
): Promise<LicenseApprovalRow[]> =>
  (
    await axiosV6.get<LicenseApprovalRow[]>(`${base}/approvals`, {
      params: { status },
    })
  ).data

export const decideLicenseApproval = async (
  approvalId: string,
  approve: boolean,
  comment?: string,
) =>
  (
    await axiosV6.post<{
      activationCode: null | string
      email: KeyEmail | null
      key: LicenseKey
    }>(`${base}/approvals/${approvalId}/decide`, { approve, comment })
  ).data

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

export type UpgradePlan = 'Business' | 'Enterprise' | 'Starter'

/**
 * A customer's upgrade request (POST license/upgrade, GET license/request). EZOFIS staff approve and sign it in the
 * License Center, then email the activation code: pending, then approved (code sent) or rejected.
 */
export type UpgradeRequestView = {
  approvedAt: null | string
  keyId: string
  plan: LicensePlanCode
  requestedAt: string
  status: 'approved' | 'pending' | 'rejected'
  users: number
}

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

export const upgradeRequestQueryKey = ['license', 'request'] as const

/** Who EZOFIS sales should contact about an upgrade request. */
export type RequestContact = { email: string; orgName: string; phone: string }

/**
 * Request upgrade: sends the chosen plan and the contact to EZOFIS (License Center, Approvals, and an email to sales).
 * No key is created for the customer. Starter is always 10 users; the API fixes that.
 */
/** Prefill for the request form: the last request's contact, else the workspace name and the admin's email. */
export const useRequestContact = (enabled: boolean) =>
  useQuery({
    enabled,
    queryKey: ['license', 'request-contact'] as const,
    staleTime: 60_000,
    queryFn: async () =>
      (await axiosV6.get<RequestContact>('license/request-contact')).data,
  })

/** The workspace's latest upgrade request that is not applied yet, or null. */
export const useUpgradeRequest = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: upgradeRequestQueryKey,
    staleTime: 30_000,
    queryFn: async () =>
      (await axiosV6.get<null | UpgradeRequestView>('license/request')).data ||
      null,
  })

export const previewLicenseKey = async (body: {
  code?: string
  license?: string
}) => (await axiosV6.post<ApplyPreview>('license/preview', body)).data

export const applyLicenseKey = async (body: {
  code?: string
  license?: string
}) => (await axiosV6.post<UpgradeResult>('license/apply', body)).data

// ───────── Stripe (self-serve Starter): api/license/billing/* ─────────

export type BillingConfig = {
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: null | string
  /** Online payment is set up on the server (Stripe keys present). */
  enabled: boolean
  /** This workspace pays through Stripe (shows "Manage billing"). */
  hasSubscription: boolean
  /** The one-time expert setup fee was already paid (charged once per workspace). */
  setupFeePaid?: boolean
  status: null | string
}

/** Bill-to details as the API returns them (any field may be missing). */
export type BillToSaved = {
  city?: null | string
  country?: null | string
  gstNumber?: null | string
  line1?: null | string
  line2?: null | string
  name?: null | string
  postalCode?: null | string
  state?: null | string
}

/** License page Subscription card (online Starter). Amounts in cents. */
export type SubscriptionDetails = {
  /** Billing information from the payment service's customer (name and email on the invoices). */
  billingEmail?: null | string
  billingName?: null | string
  /** Bill-to address and GST number (Stripe customer address; GST number as saved with the form). */
  billTo?: BillToSaved | null
  cancelAt: null | string
  cancelAtPeriodEnd: boolean
  canceledAt: null | string
  cardBrand: null | string
  cardExpMonth: null | number
  cardExpYear: null | number
  cardLast4: null | string
  currency: string
  currentPeriodEnd: null | string
  invoices: SubscriptionInvoice[]
  /** False when the payment service could not be reached: only the saved status and dates are filled in. */
  live: boolean
  nextAmount: null | number
  plan: string
  startedAt: null | string
  /** active · trialing · past_due · unpaid · incomplete · canceled … */
  status: string
  users: number
  /** Billed once a year (otherwise monthly). */
  yearly?: boolean
}

/** One invoice in the License page's Recent invoices. Amount in cents. */
export type SubscriptionInvoice = {
  amount: number
  currency: string
  date: string
  id: string
  number: null | string
  pdfUrl: null | string
  /** paid · open · void · uncollectible */
  status: string
  url: null | string
}

export const subscriptionDetailsQueryKey = [
  'license',
  'billing',
  'subscription',
] as const

/** Subscription card data; null when the workspace does not pay online (204). */
export const useSubscriptionDetails = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: subscriptionDetailsQueryKey,
    staleTime: 60_000,
    queryFn: async () => {
      const res = await axiosV6.get<SubscriptionDetails | ''>(
        'license/billing/subscription',
      )
      return res.status === 204 || !res.data ? null : res.data
    },
  })

/** What was paid, for the success page's receipt. Amounts in cents. */
export type CheckoutPayment = {
  amountTotal: number
  cardBrand: null | string
  cardLast4: null | string
  currency: string
  email: null | string
  invoiceNumber: null | string
  nextAmount: null | number
  nextPaymentAt: null | string
  paidAt: null | string
  receiptUrl: null | string
}

export type CheckoutStatus = {
  /** The Starter key issued and applied for this payment. */
  keyId: null | string
  license: CurrentLicense | null
  message: null | string
  payment: CheckoutPayment | null
  /** pending: Stripe has not confirmed yet · activating: another call is issuing the key · active · failed · expired */
  state: 'activating' | 'active' | 'expired' | 'failed' | 'pending'
}

export const billingConfigQueryKey = ['license', 'billing'] as const

export const useBillingConfig = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: billingConfigQueryKey,
    staleTime: 60_000,
    queryFn: async () =>
      (await axiosV6.get<BillingConfig>('license/billing/config')).data,
  })

/** The Starter plan as Stripe holds it. Amounts are in cents; annualAmount is null when yearly billing is off. */
export type StarterPlan = {
  /** Yearly total for the workspace (per-user yearly price × users). */
  annualAmount: null | number
  /** Yearly price per user (the Stripe price). */
  annualPerUser: null | number
  /** AI credits a month, from the Stripe product metadata (null when not set). */
  credits: null | number
  /** ISO currency, upper case (e.g. "USD"). */
  currency: string
  interval: 'month'
  /** Monthly total for the workspace (per-user price × users). */
  monthlyAmount: number
  /** Monthly price per user (the Stripe price). */
  monthlyPerUser: number
  name: string
  /** One-time setup fee (charged once per workspace, non-refundable). */
  setupFee: number
  /** Number of named users (the Checkout quantity), from the Stripe product metadata. */
  users: number
}

export const starterPlanQueryKey = ['license', 'billing', 'plan'] as const

/** The Starter plan from Stripe (price, setup fee, users). Errors when online payment is not set up. */
export const useStarterPlan = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: starterPlanQueryKey,
    retry: 1,
    staleTime: 60_000,
    queryFn: async () =>
      (await axiosV6.get<StarterPlan>('license/billing/plan')).data,
  })

/** Formats a plan amount given in cents, e.g. 21000 → "$210", 178.5 → "$1.79". */
export const formatPlanMoney = (cents: number, currency = 'USD') => {
  const amount = cents / 100
  return amount.toLocaleString('en-US', {
    currency,
    maximumFractionDigits: 2,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    style: 'currency',
  })
}

/** Bill-to details from Billing details; saved on the Stripe customer so they print on invoices. */
export type BillTo = {
  city: string
  /** ISO 3166-1 alpha-2, e.g. "IN". */
  country: string
  /** India GSTIN (optional; only with an address in India). */
  gstNumber?: string
  line1: string
  line2?: string
  name: string
  postalCode: string
  state?: string
}

/** Starts Stripe Checkout for Starter (the Billing details are also saved by the API); returns the Stripe payment page and its checkout session id. */
export const startStarterCheckout = async ({
  annual,
  billTo,
  contact,
  expertSetup,
}: {
  /** Billed once a year instead of every month. */
  annual: boolean
  billTo?: BillTo
  contact?: { email: string; name: string; phone: string }
  /** EZOFIS experts set the workspace up: the one-time setup fee is added to the first payment. */
  expertSetup: boolean
}) =>
  (
    await axiosV6.post<{ sessionId: string; url: string }>(
      'license/billing/checkout',
      {
        annual,
        billTo,
        contact,
        expertSetup,
        origin: globalThis.location.origin,
      },
    )
  ).data

/** Success page: activates the plan once Stripe says the payment is done. */
export const getCheckoutStatus = async (sessionId: string) =>
  (
    await axiosV6.get<CheckoutStatus>(
      `license/billing/checkout/${encodeURIComponent(sessionId)}`,
      // The 2 s poll must never abort the call that is issuing the key: the API would stop half way.
      { skipCancellation: true },
    )
  ).data

/** License page Billing details after payment: saves the bill-to details and billing email on the Stripe customer. */
export const updateBillingDetails = async (body: {
  billTo: BillTo
  email: string
}) =>
  (await axiosV6.put<SubscriptionDetails>('license/billing/details', body)).data

/** One of this workspace's invoices as a PDF (viewer and download). */
export const fetchInvoicePdf = async (invoiceId: string) =>
  (
    await axiosV6.get<Blob>(
      `license/billing/invoices/${encodeURIComponent(invoiceId)}/pdf`,
      { responseType: 'blob' },
    )
  ).data

/** Stripe Customer Portal (card, invoices, cancel). */
export const openBillingPortal = async () =>
  (
    await axiosV6.post<{ url: string }>('license/billing/portal', {
      origin: globalThis.location.origin,
    })
  ).data.url

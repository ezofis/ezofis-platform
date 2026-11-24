import type {
  LicenseKeyStatus,
  LicenseKeyType,
  LicensePayload,
} from '@/api/v6/licenseCenter'
import type { BadgeColor } from '@/components/base/Badge'

export const keyTypeLabels: Record<LicenseKeyType, string> = {
  ADDON_CREDITS: 'Add credits',
  ADDON_USERS: 'Add users',
  FEATURE: 'Add feature',
  PLAN_ACTIVATION: 'Plan activation',
  PLAN_UPGRADE: 'Plan upgrade',
  RENEWAL: 'Renewal',
  TRIAL_EXTENSION: 'Trial extension',
}

export const statusColors: Record<LicenseKeyStatus, BadgeColor> = {
  ACTIVATED: 'green',
  ISSUED: 'blue',
  PENDING_APPROVAL: 'orange',
  REJECTED: 'gray',
  REVOKED: 'red',
  SUPERSEDED: 'gray',
}

export const statusLabels: Record<LicenseKeyStatus, string> = {
  ACTIVATED: 'Activated',
  ISSUED: 'Issued',
  PENDING_APPROVAL: 'Waiting for approval',
  REJECTED: 'Rejected',
  REVOKED: 'Revoked',
  SUPERSEDED: 'Superseded',
}

export const approvalReasonLabels: Record<string, string> = {
  CREDITS_OVER_LIMIT: 'Credits above the limit',
  CUSTOMER_REQUEST: 'Customer request from the app',
  ENTERPRISE: 'Enterprise plan',
  FAIR_USAGE: 'Fair Usage',
  TERM_OVER_1Y: 'Term longer than 1 year',
  USERS_OVER_LIMIT: 'Users above the limit',
}

export const formatNumber = (n: null | number | undefined) =>
  n == null ? '-' : n.toLocaleString('en-US')

export const formatDate = (d: null | string | undefined) => {
  if (!d) return '-'
  const date = new Date(d.length === 10 ? `${d}T00:00:00Z` : d)
  return Number.isNaN(date.getTime())
    ? d
    : date.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        timeZone: 'UTC',
        year: 'numeric',
      })
}

/** One-line summary of what a key grants, e.g. "Business · 40 users · Fair Usage · 01 Dec 2026 – 30 Nov 2027". */
export const summarizePayload = (p: LicensePayload) => {
  const parts: string[] = []
  if (p.plan) parts.push(p.plan.charAt(0) + p.plan.slice(1).toLowerCase())
  if (p.users != null)
    parts.push(
      p.type === 'ADDON_USERS' ? `+${p.users} users` : `${p.users} users`,
    )
  if (p.credits) {
    parts.push(
      p.credits.mode === 'FAIR_USAGE'
        ? 'Fair Usage'
        : `${formatNumber(p.credits.amount)} credits${p.credits.cycle === 'MONTHLY' ? '/month' : p.credits.cycle === 'YEARLY' ? '/year' : ''}`,
    )
  }
  const extra = p.features.map((f) =>
    f.qty > 1 ? `${f.code} ×${f.qty}` : f.code,
  )
  if (p.type === 'FEATURE' && extra.length) parts.push(extra.join(', '))
  if (p.term)
    parts.push(`${formatDate(p.term.start)} – ${formatDate(p.term.end)}`)
  return parts.join(' · ')
}

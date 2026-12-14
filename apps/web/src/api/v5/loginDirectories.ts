import {
  type ClassicLoginResult,
  loginClassic,
  socialLoginClassic,
} from '@/api/v5/classicAuth'
import { authApiV6 } from '@/api/v6/auth'
import {
  isClassicGatewayEnabled,
  isClassicIdentity,
} from '@/lib/classic-gateway'
import { getRequiredSignIn } from '@/pages/sign-in/utils/requiredSignIn'

export type DirectoryAccount = {
  email: string
  id: number | string
  label: string
  /** Classic took the password and waits for a code: its reply, so the sign-in is not sent (and a code emailed) twice. */
  mfaReply?: unknown
  product: 'v5' | 'v6'
  readyIdentity?: unknown
  value: number | string
}

export type DirectoryLookupResult = {
  accounts: DirectoryAccount[]
  /** Why Classic refused someone who has an account there and none in V6. */
  classicRefusal?: string
  /** Classic did not answer (too slow or down), so its accounts may be missing from the list. */
  classicUnavailable?: boolean
  error: string
}

type TenantLookupResult = Awaited<ReturnType<typeof authApiV6.getTenants>>

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const classicWorkspaceLabel = (identity: unknown) => {
  const record = asRecord(identity)
  const nested = asRecord(record?.identity)
  const candidates = [
    record?.tenantName,
    record?.tenant,
    nested?.tenantName,
    record?.name,
    nested?.name,
  ]
  const found = candidates.find(
    (item) => typeof item === 'string' && item.trim().length > 0,
  )
  return typeof found === 'string' ? found.trim() : 'EZOFIS'
}

const asTenantRows = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value)
    ? value.filter((row) => row && typeof row === 'object')
    : []

const isClassicUnavailable = (
  v5Result: PromiseSettledResult<ClassicLoginResult>,
) =>
  v5Result.status === 'rejected' ||
  (Boolean(v5Result.value.error) &&
    (v5Result.value.status === 0 || v5Result.value.status >= 500))

const getClassicRefusal = (
  v6Result: PromiseSettledResult<TenantLookupResult>,
  v5Result: PromiseSettledResult<ClassicLoginResult>,
): DirectoryLookupResult['classicRefusal'] => {
  // V6 could not say whether it knows this email: let the V6 sign-in answer.
  if (v6Result.status !== 'fulfilled' || v6Result.value.error) return undefined
  if (v5Result.status !== 'fulfilled') return undefined

  const { error, status } = v5Result.value
  // 401 is Classic's answer for an account it knows, such as "You should login with Microsoft".
  // No answer at all: "try again" is truer than V6's "No organizations found".
  return (status === 401 || isClassicUnavailable(v5Result)) && error
    ? error
    : undefined
}

const collectDirectoryAccounts = (
  email: string,
  v6Result: PromiseSettledResult<TenantLookupResult>,
  v5Result: PromiseSettledResult<ClassicLoginResult>,
): DirectoryLookupResult => {
  const accounts: DirectoryAccount[] = []

  if (v6Result.status === 'fulfilled' && !v6Result.value.error) {
    const tenants = v6Result.value.data?.tenants || []
    for (const tenant of tenants) {
      const tenantId = tenant?.tenantId
      if (tenantId == null || tenantId === '') continue
      accounts.push({
        email,
        id: `v6:${tenantId}`,
        label: tenant.name || String(tenantId),
        product: 'v6',
        value: tenantId,
      })
    }
  }

  if (v5Result.status === 'fulfilled') {
    const classic = v5Result.value
    if (classic.mfa) {
      accounts.push({
        email,
        id: 'v5:mfa',
        label: classicWorkspaceLabel(null),
        mfaReply: classic.data,
        product: 'v5',
        value: 'current',
      })
    } else if (classic.status === 300) {
      for (const tenant of asTenantRows(classic.data)) {
        const tenantId = tenant.id ?? tenant.tenantId
        if (tenantId == null || tenantId === '') continue
        accounts.push({
          // Never tenant.email: that is the workspace's contact, someone else. Signing in with it would ask for, or open,
          // that person's account.
          email,
          id: `v5:${tenantId}`,
          label: String(tenant.name || tenantId),
          product: 'v5',
          value: tenantId as number | string,
        })
      }
    } else if (!classic.error && isClassicIdentity(classic.data)) {
      accounts.push({
        email,
        id: 'v5:current',
        label: classicWorkspaceLabel(classic.data),
        product: 'v5',
        readyIdentity: classic.data,
        value: 'current',
      })
    }
  }

  // Classic knows this email but wants another way in (its password, Microsoft or Google). Next to V6 accounts it is
  // still offered as a version; choosing it asks for that way in.
  const refusal = getClassicRefusal(v6Result, v5Result)
  if (
    accounts.length > 0 &&
    !accounts.some((account) => account.product === 'v5') &&
    getRequiredSignIn(refusal)
  ) {
    accounts.push({
      email,
      id: 'v5:current',
      label: classicWorkspaceLabel(null),
      product: 'v5',
      value: 'current',
    })
  }

  if (accounts.length > 0) {
    return {
      accounts,
      classicUnavailable: isClassicUnavailable(v5Result),
      error: '',
    }
  }

  const v6Error = v6Result.status === 'fulfilled' ? v6Result.value.error : ''
  const v5Error = v5Result.status === 'fulfilled' ? v5Result.value.error : ''

  return {
    accounts: [],
    classicRefusal: getClassicRefusal(v6Result, v5Result),
    error: v6Error || v5Error || '',
  }
}

export const lookupLoginDirectories = async (payload: {
  email: string
  password: string
}): Promise<DirectoryLookupResult> => {
  if (!isClassicGatewayEnabled()) {
    return { accounts: [], error: '' }
  }

  const [v6Result, v5Result] = await Promise.allSettled([
    authApiV6.getTenants(payload.email),
    loginClassic(payload),
  ])

  return collectDirectoryAccounts(payload.email, v6Result, v5Result)
}

export const lookupSocialDirectories = async (payload: {
  email: string
  loginType: string
}): Promise<DirectoryLookupResult> => {
  if (!isClassicGatewayEnabled()) {
    return { accounts: [], error: '' }
  }

  const [v6Result, v5Result] = await Promise.allSettled([
    authApiV6.getTenants(payload.email),
    socialLoginClassic(payload),
  ])

  return collectDirectoryAccounts(payload.email, v6Result, v5Result)
}

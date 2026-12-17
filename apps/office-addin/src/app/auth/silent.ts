import { authApi, type Tenant } from '../api/auth'
import { ApiError } from '../api/client'
import { config, microsoftSignInConfigured, missingClientIdAdvice } from '../config'
import { getHost, storageKey } from '../host'
import { logIssue, logStep } from '../log'
import { nestedAuthSupported, signInWithMicrosoft } from './microsoft'
import type { Session } from './session'

// Signing in with no screen (Outlook): the Office account's Microsoft token, then the EZOFIS organisation picked
// automatically. Anything that would need the person to type something ends as a SilentSignInError with one plain
// sentence; the panel shows it with a Retry button.

export class SilentSignInError extends Error {}

const tenantKey = () => storageKey('tenant')

/** The organisation to use: the one used last on this computer if the account still belongs to it, else the first. */
export function pickTenant(tenants: Tenant[], last: string | null): Tenant | null {
  return tenants.find((t) => t.tenantId === last) ?? tenants[0] ?? null
}

/** Organisations in the order to try: the one used last on this computer first, then EZOFIS's order. */
export function orderTenants(tenants: Tenant[], last: string | null): Tenant[] {
  const first = tenants.find((t) => t.tenantId === last)
  return first ? [first, ...tenants.filter((t) => t !== first)] : [...tenants]
}

/**
 * True when EZOFIS refused the Microsoft sign-in because of how the account is set up in that organisation (it signs in
 * with a password or another provider, or has no user there): another organisation may accept it. Anything else
 * (no connection, a server problem) is not about the organisation.
 */
export function refusesThisOrganisation(e: unknown): boolean {
  return e instanceof ApiError && e.status !== null && e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429
}

export interface SilentDeps {
  officeEmail: () => string
  /** `interactive`: allowed to open Microsoft's consent window (only after the person pressed Retry). */
  microsoft: (loginHint: string | undefined, interactive: boolean) => Promise<{ email: string; idToken: string }>
  api: Pick<typeof authApi, 'lookupTenants' | 'microsoftLogin'>
  canUseMicrosoft: () => boolean
}

const defaults: SilentDeps = {
  officeEmail: () => '',
  microsoft: (hint, interactive) => signInWithMicrosoft(hint, interactive),
  api: authApi,
  canUseMicrosoft: () => microsoftSignInConfigured() && nestedAuthSupported(),
}

const appName = () => (getHost() === 'word' ? 'Word' : 'Outlook')

export interface SignInOptions {
  /** Sign in to this organisation only (the organisation switcher). No other organisation is tried. */
  tenantId?: string
}

export async function signInSilently(interactive: boolean, deps: Partial<SilentDeps> = {}, options: SignInOptions = {}): Promise<Session> {
  const d = { ...defaults, ...deps }
  logStep('Sign-in', `Starting automatic sign-in${interactive ? ' (Microsoft may ask for permission)' : ''}`)
  if (!d.canUseMicrosoft()) {
    if (!config.msalClientId) {
      logIssue('Sign-in', `Stopped: no Microsoft app ID. ${missingClientIdAdvice()}`)
      throw new SilentSignInError('Automatic sign-in to EZOFIS is not set up for this add-in yet. Ask your EZOFIS administrator.')
    }
    logIssue('Sign-in', `Stopped: this ${appName()} has no Nested App Authentication (NestedAppAuth 1.1)`)
    throw new SilentSignInError(`This version of ${appName()} cannot sign you in to EZOFIS automatically. Update ${appName()}, or use Outlook on the web.`)
  }

  let proof: { email: string; idToken: string }
  try {
    proof = await d.microsoft(d.officeEmail() || undefined, interactive)
    logStep('Sign-in', 'Step 1 of 3: Microsoft gave your account')
  } catch (e) {
    logIssue('Sign-in', 'Step 1 of 3 failed: Microsoft did not give a token', e)
    throw new SilentSignInError(
      interactive
        ? "Microsoft didn't let EZOFIS sign you in. Ask your administrator to check that EZOFIS is allowed for your Microsoft account."
        : `${appName()} needs your permission once to sign you in to EZOFIS. Press Retry and confirm in the Microsoft window.`,
    )
  }

  const { tenants } = await d.api.lookupTenants(proof.email).catch((e: unknown) => {
    logIssue('Sign-in', 'Step 2 of 3 failed: could not look up your EZOFIS organisations', e)
    throw new SilentSignInError(e instanceof ApiError ? e.message : "EZOFIS couldn't be reached. Check your internet connection, then press Retry.")
  })
  let last: string | null = null
  try {
    last = window.localStorage.getItem(tenantKey())
  } catch {
    // storage blocked: the first organisation
  }
  if (!tenants.length) {
    logIssue('Sign-in', 'Step 2 of 3: the account belongs to no EZOFIS organisation')
    throw new SilentSignInError(`Your account ${proof.email} isn't part of an EZOFIS organisation yet. Ask your EZOFIS administrator to invite you.`)
  }
  // The organisation used last on this computer first, then the others in EZOFIS's order.
  const all = orderTenants(tenants, last)
  logStep('Sign-in', `Step 2 of 3: ${all.length} organisation(s): ${all.map((t) => t.name).join(', ')}`)
  // The switcher asks for one organisation: only that one is tried.
  const ordered = options.tenantId ? all.filter((t) => t.tenantId === options.tenantId) : all
  if (!ordered.length) {
    logIssue('Sign-in', 'The organisation asked for is not in the account\'s list', { tenantId: options.tenantId })
    throw new SilentSignInError("Your account isn't part of that organisation any more. Choose another organisation.")
  }

  // Step 3: the first organisation that accepts the Microsoft account. One where the account signs in with a password
  // (or another provider), or has no user, is skipped; a problem that is not about the organisation stops here.
  let tenant: Tenant | null = null
  let outcome: Awaited<ReturnType<SilentDeps['api']['microsoftLogin']>> | null = null
  const refusals = new Set<string>()
  let refusedOther: 'twoFactor' | 'setup' | null = null
  for (const candidate of ordered) {
    try {
      const result = await d.api.microsoftLogin(candidate.tenantId, proof.email, proof.idToken)
      if (result.kind === 'success') {
        tenant = candidate
        outcome = result
        break
      }
      logIssue('Sign-in', `Step 3 of 3: ${candidate.name} skipped: it ${result.kind === 'twoFactor' ? 'asks for a two-factor code' : 'needs the account set up first'}`)
      refusedOther ??= result.kind === 'twoFactor' ? 'twoFactor' : 'setup'
    } catch (e) {
      if (!refusesThisOrganisation(e)) {
        logIssue('Sign-in', `Step 3 of 3 failed at ${candidate.name}: EZOFIS could not be asked`, e)
        throw new SilentSignInError(e instanceof ApiError ? e.message : "EZOFIS couldn't sign you in. Please press Retry.")
      }
      logIssue('Sign-in', `Step 3 of 3: ${candidate.name} skipped: it doesn't accept this Microsoft account`, e)
      refusals.add(e instanceof ApiError ? e.message : 'refused')
    }
  }
  if (!tenant || !outcome || outcome.kind !== 'success') {
    if (refusedOther === 'twoFactor') {
      throw new SilentSignInError('Your EZOFIS account asks for a verification code, which the add-in cannot enter for you. Ask your EZOFIS administrator to allow Microsoft sign-in without a code.')
    }
    if (refusedOther === 'setup') {
      throw new SilentSignInError('Your EZOFIS account needs to be set up first. Open EZOFIS in the browser, finish the setup, then press Retry here.')
    }
    // One reason for every organisation (e.g. the account is locked): that reason says the most.
    const [only] = refusals
    if (options.tenantId) {
      throw new SilentSignInError(
        refusals.size === 1 && only !== 'refused'
          ? only!
          : `${ordered[0]!.name} doesn't accept Microsoft sign-in for ${proof.email}. Ask your EZOFIS administrator to set your login type to MS Entra ID there.`,
      )
    }
    throw new SilentSignInError(
      refusals.size === 1 && only !== 'refused'
        ? only!
        : ordered.length > 1
          ? `None of your ${ordered.length} EZOFIS organisations accepts Microsoft sign-in for ${proof.email}. Ask your EZOFIS administrator to set your login type to MS Entra ID in the organisation you use.`
          : "EZOFIS couldn't sign you in. Please press Retry.",
    )
  }
  if (ordered.length > 1) logStep('Sign-in', `Step 3 of 3: ${tenant.name} accepts the Microsoft account`)

  try {
    window.localStorage.setItem(tenantKey(), tenant.tenantId)
  } catch {
    // remembered next time only if storage works
  }
  logStep('Sign-in', `Signed in to ${tenant.name}`)
  return {
    accessToken: outcome.accessToken,
    expiresAt: Date.now() + outcome.expiresIn * 1000,
    tenantId: tenant.tenantId,
    tenantName: tenant.name,
    email: proof.email,
    userId: outcome.userId,
    tenants: all.map((t) => ({ tenantId: t.tenantId, name: t.name })),
  }
}

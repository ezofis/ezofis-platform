import { useState, type FormEvent } from 'react'

import { authApi, type LoginOutcome, type Tenant } from '../../shared/api/auth'
import { ApiError } from '../../shared/api/client'
import { nestedAuthSupported, signInWithMicrosoft } from '../../shared/auth/microsoft'
import type { Session } from '../../shared/auth/session'
import { microsoftSignInConfigured } from '../../shared/config'
import { outlookUserEmail } from '../../shared/office/mailbox'

type Method = { kind: 'microsoft'; idToken: string } | { kind: 'password' }

type Step =
  | { kind: 'start' }
  | { kind: 'email' }
  | { kind: 'org'; tenants: Tenant[]; method: Method }
  | { kind: 'password'; tenant: Tenant }
  | { kind: 'code'; tenant: Tenant; tempToken: string; message: string }

/** API errors carry the server's own message; Microsoft (MSAL) errors are mapped to plain words. */
export function signInErrorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message
  const code = (e as { errorCode?: unknown } | null)?.errorCode
  if (code === 'user_cancelled') return 'Microsoft sign-in was cancelled.'
  if (typeof code === 'string') return 'Microsoft sign-in did not complete. Try again, or sign in with email and password.'
  if (e instanceof Error && e.message) return e.message
  return 'Something went wrong. Please try again.'
}

interface Props {
  notice: string | null
  onSignedIn: (session: Session) => void
}

export function SignIn({ notice, onSignedIn }: Props) {
  const [step, setStep] = useState<Step>({ kind: 'start' })
  const [email, setEmail] = useState(() => outlookUserEmail())
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(notice)

  const microsoftAvailable = microsoftSignInConfigured() && nestedAuthSupported()

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (e) {
      setError(signInErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  function finish(tenant: Tenant, userEmail: string, outcome: LoginOutcome) {
    if (outcome.kind === 'success') {
      onSignedIn({
        accessToken: outcome.accessToken,
        expiresAt: Date.now() + outcome.expiresIn * 1000,
        tenantId: tenant.tenantId,
        tenantName: tenant.name,
        email: userEmail,
        userId: outcome.userId,
      })
    } else if (outcome.kind === 'twoFactor') {
      setCode('')
      setStep({
        kind: 'code',
        tenant,
        tempToken: outcome.tempToken,
        message: outcome.message ?? 'Enter the code from your authenticator app or email.',
      })
    } else {
      setError('Finish setting up your EZOFIS account in the web app first, then sign in here.')
      setStep({ kind: 'start' })
    }
  }

  /** After the email is known: pick the organisation (skipped when there is only one), then continue. */
  async function withOrganisation(userEmail: string, method: Method) {
    const { tenants } = await authApi.lookupTenants(userEmail)
    if (tenants.length === 0) {
      setError(`${userEmail} isn't part of any EZOFIS organisation.`)
      setStep({ kind: 'start' })
      return
    }
    if (tenants.length === 1) await continueWith(tenants[0], userEmail, method)
    else setStep({ kind: 'org', tenants, method })
  }

  async function continueWith(tenant: Tenant, userEmail: string, method: Method) {
    if (method.kind === 'microsoft') {
      finish(tenant, userEmail, await authApi.microsoftLogin(tenant.tenantId, userEmail, method.idToken))
    } else {
      setPassword('')
      setStep({ kind: 'password', tenant })
    }
  }

  const microsoft = () =>
    run(async () => {
      const proof = await signInWithMicrosoft(outlookUserEmail() || undefined)
      setEmail(proof.email)
      await withOrganisation(proof.email, { kind: 'microsoft', idToken: proof.idToken })
    })

  const submitEmail = (e: FormEvent) => {
    e.preventDefault()
    const value = email.trim()
    if (!value) return setError('Enter your work email.')
    void run(() => withOrganisation(value, { kind: 'password' }))
  }

  const submitPassword = (e: FormEvent, tenant: Tenant) => {
    e.preventDefault()
    if (!password) return setError('Enter your password.')
    void run(async () => finish(tenant, email.trim(), await authApi.passwordLogin(tenant.tenantId, email.trim(), password)))
  }

  const submitCode = (e: FormEvent, s: Extract<Step, { kind: 'code' }>) => {
    e.preventDefault()
    if (!code.trim()) return setError('Enter the code.')
    void run(async () => finish(s.tenant, email.trim(), await authApi.completeTwoFactor(s.tenant.tenantId, s.tempToken, code.trim())))
  }

  const back = () => {
    setError(null)
    setStep({ kind: 'start' })
  }

  return (
    <main className="signin">
      <div className="brand">
        <span className="logo logo-lg" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 5l8 7-8 7" />
          </svg>
        </span>
        <span className="brand-name">ezofis</span>
      </div>
      <h1>Your documents, right inside Outlook</h1>

      {error && (
        <div className="banner" role="alert">
          {error}
        </div>
      )}

      {step.kind === 'start' && (
        <div className="stack">
          {microsoftAvailable && (
            <button className="btn pri tall" disabled={busy} onClick={() => void microsoft()}>
              {busy ? 'Signing in…' : 'Sign in with your work account'}
            </button>
          )}
          <button className={microsoftAvailable ? 'btn' : 'btn pri tall'} disabled={busy} onClick={() => setStep({ kind: 'email' })}>
            Sign in with email and password
          </button>
          {!microsoftAvailable && (
            <p className="fine">
              {microsoftSignInConfigured()
                ? 'This version of Outlook does not support Microsoft sign-in for add-ins.'
                : 'Microsoft sign-in is not set up for this build (VITE_MSAL_CLIENT_ID).'}
            </p>
          )}
        </div>
      )}

      {step.kind === 'email' && (
        <form className="stack" onSubmit={submitEmail}>
          <label className="lbl" htmlFor="email">
            Work email
          </label>
          <input id="email" className="inp" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          <div className="row-btns">
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
            <button type="submit" className="btn pri" disabled={busy}>
              {busy ? 'Checking…' : 'Next'}
            </button>
          </div>
        </form>
      )}

      {step.kind === 'org' && (
        <div className="stack">
          <p className="lbl">Choose your organisation</p>
          {step.tenants.map((tenant) => (
            <button
              key={tenant.tenantId}
              className="btn org"
              disabled={busy}
              onClick={() => void run(() => continueWith(tenant, email.trim(), step.method))}
            >
              <span>{tenant.name}</span>
              <span className="muted">{tenant.role}</span>
            </button>
          ))}
          <button className="btn link" onClick={back}>
            Use a different account
          </button>
        </div>
      )}

      {step.kind === 'password' && (
        <form className="stack" onSubmit={(e) => submitPassword(e, step.tenant)}>
          <p className="fine">
            {email.trim()} · {step.tenant.name}
          </p>
          <label className="lbl" htmlFor="password">
            Password
          </label>
          <input id="password" className="inp" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="row-btns">
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
            <button type="submit" className="btn pri" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      )}

      {step.kind === 'code' && (
        <form className="stack" onSubmit={(e) => submitCode(e, step)}>
          <p className="fine">{step.message}</p>
          <label className="lbl" htmlFor="code">
            Verification code
          </label>
          <input id="code" className="inp" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          <div className="row-btns">
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
            <button type="submit" className="btn pri" disabled={busy}>
              {busy ? 'Checking…' : 'Verify'}
            </button>
          </div>
        </form>
      )}
    </main>
  )
}

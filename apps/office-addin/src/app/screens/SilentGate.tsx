import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { onSessionEnded } from '../api/client'
import { authApi } from '../api/auth'
import { loadSession, saveSession, type Session } from '../auth/session'
import { SilentSignInError, signInSilently } from '../auth/silent'
import { Icon } from '../ui/icons'
import { SlowHint } from '../ui/States'
import { logIssue, logStep } from '../log'

/** What the panel can do about the organisation it is signed in to. */
export interface OrganisationControl {
  /** Signs in to another organisation of the same account; the panel then starts again in it. Throws a SilentSignInError. */
  switchTo: (tenantId: string) => Promise<void>
}

interface Props {
  /** The Office user's email: which account Microsoft should sign in. */
  officeEmail: () => string
  children: (session: Session, organisation: OrganisationControl) => ReactNode
}

type State = { kind: 'working' } | { kind: 'ready'; session: Session } | { kind: 'failed'; message: string }

/**
 * Signs the person in with their Office account and no screen (change request A5): a short "Signing you in" state,
 * then the add-in. A failure shows one message with Retry; there is no login form, account sheet or sign-out. When
 * the EZOFIS session expires, it signs in again the same way.
 */
export function SilentGate({ officeEmail, children }: Props) {
  const [state, setState] = useState<State>(() => {
    const saved = loadSession()
    return saved ? { kind: 'ready', session: saved } : { kind: 'working' }
  })
  const running = useRef(false)
  /** Bumped on every organisation switch: the panel remounts, so nothing of the old organisation stays on screen. */
  const [epoch, setEpoch] = useState(0)

  const run = useCallback(
    async (interactive: boolean) => {
      if (running.current) return
      running.current = true
      setState({ kind: 'working' })
      try {
        const session = await signInSilently(interactive, { officeEmail })
        saveSession(session)
        setState({ kind: 'ready', session })
      } catch (e) {
        if (!(e instanceof SilentSignInError)) logIssue('Sign-in', 'Automatic sign-in stopped unexpectedly', e)
        setState({ kind: 'failed', message: e instanceof SilentSignInError ? e.message : "EZOFIS couldn't sign you in. Please press Retry." })
      } finally {
        running.current = false
      }
    },
    [officeEmail],
  )

  const switchTo = useCallback(
    async (tenantId: string) => {
      if (running.current) return
      running.current = true
      try {
        // From a tap: Microsoft may open its consent window if it needs to. A failure leaves the current organisation as it is.
        const session = await signInSilently(true, { officeEmail }, { tenantId })
        saveSession(session)
        logStep('Sign-in', `Switched to ${session.tenantName}`)
        setEpoch((n) => n + 1)
        setState({ kind: 'ready', session })
      } finally {
        running.current = false
      }
    },
    [officeEmail],
  )

  // A session saved before the organisation list was kept: look the list up once (free, no sign-in) so the switcher can show.
  const needsList = state.kind === 'ready' && !state.session.tenants
  useEffect(() => {
    if (state.kind !== 'ready' || state.session.tenants) return
    const current = state.session
    let live = true
    authApi.lookupTenants(current.email).then(
      ({ tenants }) => {
        if (!live || !tenants.length) return
        const next = { ...current, tenants: tenants.map((t) => ({ tenantId: t.tenantId, name: t.name })) }
        saveSession(next)
        setState((cur) => (cur.kind === 'ready' && cur.session.tenantId === current.tenantId ? { kind: 'ready', session: next } : cur))
      },
      (e: unknown) => logIssue('Sign-in', 'Could not look up your organisations for the switcher', e),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsList])

  useEffect(() => {
    if (state.kind === 'working') void run(false)
    // Only on first open: later runs come from Retry or an expired session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A 401 on any call ends the EZOFIS session: sign in again silently.
  useEffect(
    () =>
      onSessionEnded(() => {
        logStep('Sign-in', 'The EZOFIS session ended (expired or signed out elsewhere): signing in again automatically')
        void run(false)
      }),
    [run],
  )

  if (state.kind === 'ready') return <Fragment key={`${state.session.tenantId}:${epoch}`}>{children(state.session, { switchTo })}</Fragment>

  return (
    <main className="gate" aria-live="polite">
      {state.kind === 'working' ? (
        <>
          <span className="spin" aria-hidden="true" />
          <p>Signing you in to EZOFIS…</p>
          <SlowHint text="Still signing you in… this can take a moment the first time." />
        </>
      ) : (
        <>
          <span className="gate-ic">
            <Icon name="info" size={22} />
          </span>
          <p>{state.message}</p>
          <button className="btn pri" onClick={() => void run(true)}>
            <Icon name="refresh" size={16} />
            Retry
          </button>
        </>
      )}
    </main>
  )
}

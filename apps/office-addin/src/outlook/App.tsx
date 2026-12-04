import { useEffect, useState } from 'react'

import { onSessionEnded } from '../shared/api/client'
import { clearSession, loadSession, saveSession, type Session } from '../shared/auth/session'
import { Home } from './screens/Home'
import { SignIn } from './screens/SignIn'

export function App() {
  const [session, setSession] = useState<Session | null>(() => loadSession())
  const [notice, setNotice] = useState<string | null>(null)

  // A 401 on any signed-in call ends the session: back to sign-in with a short reason.
  useEffect(
    () =>
      onSessionEnded(() => {
        setSession(null)
        setNotice('Your EZOFIS sign-in has expired. Please sign in again.')
      }),
    [],
  )

  if (!session) {
    return (
      <SignIn
        notice={notice}
        onSignedIn={(next) => {
          saveSession(next)
          setNotice(null)
          setSession(next)
        }}
      />
    )
  }

  return (
    <Home
      session={session}
      onSignOut={() => {
        clearSession()
        setSession(null)
      }}
    />
  )
}

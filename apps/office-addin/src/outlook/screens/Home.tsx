import { useEffect, useState } from 'react'

import { ApiError } from '../../shared/api/client'
import { listRepositories, type RepositorySummary } from '../../shared/api/repositories'
import { displayName, type Session } from '../../shared/auth/session'
import { currentMessage, onSelectedMessageChanged, type CurrentMessage } from '../../shared/office/mailbox'

interface Props {
  session: Session
  onSignOut: () => void
}

type Load<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'error'; message: string }

/**
 * First milestone: proves sign-in, the organisation and a real API call work inside Outlook.
 * Ask AI, Find and Save email replace this screen in the next steps.
 */
export function Home({ session, onSignOut }: Props) {
  const [message, setMessage] = useState<CurrentMessage | null>(() => currentMessage())
  const [repos, setRepos] = useState<Load<RepositorySummary[]>>({ state: 'loading' })

  useEffect(() => onSelectedMessageChanged(() => setMessage(currentMessage())), [])

  useEffect(() => {
    let alive = true
    listRepositories()
      .then((data) => alive && setRepos({ state: 'ready', data }))
      .catch((e: unknown) =>
        alive && setRepos({ state: 'error', message: e instanceof ApiError ? e.message : 'Could not load repositories.' }),
      )
    return () => {
      alive = false
    }
  }, [session.tenantId])

  const name = displayName(session.accessToken) ?? session.email

  return (
    <main className="home">
      <header className="ph">
        <span className="logo" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 5l8 7-8 7" />
          </svg>
        </span>
        <span className="ptitle">EZOFIS</span>
        <button className="btn small" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      <section className="card">
        <div className="kv">
          <span>Signed in as</span>
          <span>{name}</span>
        </div>
        <div className="kv">
          <span>Organisation</span>
          <span>{session.tenantName}</span>
        </div>
      </section>

      <section className="card">
        <h2>This email</h2>
        {message ? (
          <>
            <p className="strong">{message.subject}</p>
            <p className="muted">
              {message.fromName || message.fromEmail}
              {message.attachmentCount > 0 &&
                ` · ${message.attachmentCount} attachment${message.attachmentCount === 1 ? '' : 's'}`}
            </p>
          </>
        ) : (
          <p className="muted">Open an email to save it to EZOFIS.</p>
        )}
      </section>

      <section className="card">
        <h2>Your repositories</h2>
        {repos.state === 'loading' && <p className="muted">Loading…</p>}
        {repos.state === 'error' && (
          <p className="banner" role="alert">
            {repos.message}
          </p>
        )}
        {repos.state === 'ready' &&
          (repos.data.length === 0 ? (
            <p className="muted">You don't have access to any repositories yet.</p>
          ) : (
            <ul className="list">
              {repos.data.map((repo) => (
                <li key={repo.id}>
                  <span>{repo.name}</span>
                  <span className="muted">{repo.fileCount} files</span>
                </li>
              ))}
            </ul>
          ))}
      </section>
    </main>
  )
}

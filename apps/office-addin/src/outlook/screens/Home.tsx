import { useEffect, useRef, useState } from 'react'

import { displayName, type Session } from '../../shared/auth/session'
import { currentMessage, onSelectedMessageChanged, type CurrentMessage } from '../../shared/office/mailbox'
import { Find } from './Find'

interface Props {
  session: Session
  onSignOut: () => void
}

type Tab = 'find' | 'email'

/** The signed-in task pane: header with tabs, the active tab, and a short confirmation (toast) at the bottom. */
export function Home({ session, onSignOut }: Props) {
  const [tab, setTab] = useState<Tab>('find')
  const [toast, setToast] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)

  function showToast(text: string) {
    setToast(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setToast(null), 3000)
  }
  useEffect(() => () => window.clearTimeout(timer.current), [])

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

      <nav className="tabs" role="tablist" aria-label="EZOFIS">
        <button role="tab" aria-selected={tab === 'find'} className="tab" onClick={() => setTab('find')}>
          Find
        </button>
        <button role="tab" aria-selected={tab === 'email'} className="tab" onClick={() => setTab('email')}>
          This email
        </button>
      </nav>

      <div className="tabpanel" role="tabpanel">
        {tab === 'find' ? <Find session={session} onToast={showToast} /> : <EmailTab session={session} />}
      </div>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </main>
  )
}

/** The email open in Outlook and who is signed in. "Save email to EZOFIS" will start here. */
function EmailTab({ session }: { session: Session }) {
  const [message, setMessage] = useState<CurrentMessage | null>(() => currentMessage())
  useEffect(() => onSelectedMessageChanged(() => setMessage(currentMessage())), [])

  return (
    <>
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
        <div className="kv">
          <span>Signed in as</span>
          <span>{displayName(session.accessToken) ?? session.email}</span>
        </div>
        <div className="kv">
          <span>Organisation</span>
          <span>{session.tenantName}</span>
        </div>
      </section>
    </>
  )
}

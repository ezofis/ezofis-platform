import { Component, StrictMode, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'

import { setHost, type Host } from './host'
import { logError, logStep } from './log'

// Starts an add-in's task pane. Without this, anything that goes wrong before or while the pane renders (Office.js
// blocked, a setup error in .env.local, a crash in a screen) leaves Office's pane blank white with no clue. Here each
// of those shows one readable message with the cause and a Reload button.

const HOST_NAME: Record<Host, string> = { outlook: 'Outlook', word: 'Word' }

/** How long Office.js may take to say it is ready before the pane says it is stuck. */
export const READY_TIMEOUT_MS = 15_000

/** The message shown in place of the pane: the cause, and a Reload button. */
export function StartupError({ title, detail }: { title: string; detail?: string }) {
  return (
    <main className="gate" role="alert">
      <span className="gate-ic" aria-hidden="true">
        !
      </span>
      <p>
        <strong>{title}</strong>
      </p>
      {detail && <p className="gate-detail">{detail}</p>}
      <button className="btn pri" onClick={() => window.location.reload()}>
        Reload
      </button>
    </main>
  )
}

/** Catches a crash while a screen renders, so the pane shows it instead of going blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    logError('Start-up', 'A screen crashed; the pane shows the error with Reload', { message: error.message, stack: error.stack?.split('\n').slice(0, 4).join(' | ') })
  }

  render() {
    if (this.state.error) return <StartupError title="EZOFIS stopped with an error." detail={this.state.error.message} />
    return this.props.children
  }
}

interface Deps {
  root: HTMLElement | null
  /** Office.onReady (it says which Office app opened the page), or undefined when Office.js did not load. */
  onReady: ((cb: (info?: { host?: unknown }) => void) => unknown) | undefined
  /** The page address's query, for `?host=` when the page runs outside Office (a browser while developing). */
  search?: string
  timeoutMs?: number
}

/** Which add-in to run: the Office app that opened the page, else `?host=`, else Outlook. */
export function hostFrom(officeHost: unknown, search = ''): Host {
  const name = String(officeHost ?? '').toLowerCase()
  if (name === 'word' || name === 'outlook') return name
  const asked = new URLSearchParams(search).get('host')
  return asked === 'word' ? 'word' : 'outlook'
}

/**
 * Waits for Office.js, finds out which Office app opened the page, then loads that app's configuration and renders
 * the add-in. `load` imports it lazily, so an error while its modules start (such as a bad VITE_V6_BASE_URL) is shown.
 */
export function startAddin(load: (host: Host) => Promise<{ App: ComponentType }>, deps: Deps = defaultDeps()) {
  const { root: el } = deps
  if (!el) return
  const root = createRoot(el)
  const show = (node: ReactNode) => root.render(<StrictMode>{node}</StrictMode>)
  // Until Office answers, the app's name is a guess from the address (or just "Office").
  const guess = new URLSearchParams(deps.search ?? '').get('host')
  const app = guess === 'word' || guess === 'outlook' ? HOST_NAME[guess] : 'Office'

  if (!deps.onReady) {
    logError('Start-up', 'Office.js did not load (appsforoffice.microsoft.com blocked or offline)')
    show(
      <StartupError
        title={`${app} could not load Office.js, so EZOFIS cannot start.`}
        detail="Your network may block appsforoffice.microsoft.com. Check your connection or proxy, then reload."
      />,
    )
    return
  }

  let ready = false
  const stuck = setTimeout(() => {
    if (!ready) logError('Start-up', `Office did not say it was ready within ${(deps.timeoutMs ?? READY_TIMEOUT_MS) / 1000} s`)
    if (!ready) show(<StartupError title={`${app} did not finish opening EZOFIS.`} detail={`Close the EZOFIS pane and open it again. If it stays like this, restart ${app}.`} />)
  }, deps.timeoutMs ?? READY_TIMEOUT_MS)

  deps.onReady((info) => {
    ready = true
    clearTimeout(stuck)
    const host = hostFrom(info?.host, deps.search)
    // Before anything renders: each app keeps its own storage keys and signs in as itself.
    setHost(host)
    logStep('Start-up', `Opened in ${HOST_NAME[host]}${info?.host ? '' : ' (outside Office: from ?host=, or Outlook by default)'}`)
    load(host).then(
      ({ App }) =>
        show(
          <ErrorBoundary>
            <App />
          </ErrorBoundary>,
        ),
      (e: unknown) => {
        logError('Start-up', 'The add-in could not start', e)
        show(<StartupError title="EZOFIS could not start." detail={e instanceof Error ? e.message : String(e)} />)
      },
    )
  })
}

function defaultDeps(): Deps {
  const office = (globalThis as { Office?: typeof Office }).Office
  return { root: document.getElementById('root'), onReady: office ? (cb) => office.onReady(cb) : undefined, search: window.location.search }
}

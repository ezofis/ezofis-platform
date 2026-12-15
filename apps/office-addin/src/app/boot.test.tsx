import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ErrorBoundary, hostFrom, startAddin } from './boot'
import { getHost } from './host'

function Boom(): never {
  throw new Error('Cannot read properties of undefined')
}

describe('startAddin', () => {
  let root: HTMLElement
  beforeEach(() => {
    root = document.createElement('div')
    document.body.appendChild(root)
  })
  afterEach(() => {
    cleanup()
    root.remove()
    vi.useRealTimers()
  })

  it('asks Office which app opened the page, then loads that app and renders it', async () => {
    let ready: (info?: { host?: unknown }) => void = () => {}
    const load = vi.fn((host: string) => Promise.resolve({ App: () => <p>EZOFIS for {host}</p> }))
    startAddin(load, { root, onReady: (cb) => (ready = cb) })
    await act(async () => ready({ host: 'Word' }))
    expect(load).toHaveBeenCalledWith('word')
    expect(getHost()).toBe('word')
    expect(root.textContent).toBe('EZOFIS for word')
  })

  it('knows the app from Office, else from ?host= (a browser while developing), else Outlook', () => {
    expect(hostFrom('Outlook')).toBe('outlook')
    expect(hostFrom('Word', '?host=outlook')).toBe('word')
    expect(hostFrom(null, '?host=word')).toBe('word')
    expect(hostFrom(undefined, '')).toBe('outlook')
    expect(hostFrom('Excel')).toBe('outlook')
  })

  it('says Office.js did not load instead of a blank pane', async () => {
    await act(async () => startAddin(() => Promise.reject(new Error('unused')), { root, onReady: undefined, search: '?host=outlook' }))
    expect(root.textContent).toContain('Outlook could not load Office.js')
  })

  it('says when Office never gets ready', async () => {
    vi.useFakeTimers()
    startAddin(() => Promise.resolve({ App: () => <p>never</p> }), { root, onReady: () => {}, timeoutMs: 100, search: '?host=outlook' })
    await act(async () => vi.advanceTimersByTime(150))
    expect(root.textContent).toContain('Outlook did not finish opening EZOFIS')
  })

  it('shows an error while the App starts (e.g. a setup error), with its message', async () => {
    await act(async () =>
      startAddin(() => Promise.reject(new Error('VITE_V6_BASE_URL points at production.')), { root, onReady: (cb) => cb({ host: 'Outlook' }) }),
    )
    expect(root.textContent).toContain('EZOFIS could not start.')
    expect(root.textContent).toContain('VITE_V6_BASE_URL points at production.')
  })
})

describe('ErrorBoundary', () => {
  afterEach(cleanup)

  it('shows a crash while a screen renders, with a Reload button', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert').textContent).toContain('Cannot read properties of undefined')
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    fireEvent.click(screen.getByText('Reload'))
    expect(reload).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})

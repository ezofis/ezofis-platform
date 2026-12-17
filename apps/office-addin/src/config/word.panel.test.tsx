import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type { Session } from '../app/auth/session'
import { setHost } from '../app/host'
import { Shell } from '../app/screens/Shell'
import word from './word'

// Find loads the repositories when the panel opens; no network in tests.
vi.mock('../app/api/repositories', async (orig) => ({
  ...(await orig<typeof import('../app/api/repositories')>()),
  listRepositories: () => Promise.resolve([]),
}))

const session: Session = {
  accessToken: 'header.payload.signature',
  expiresAt: Date.now() + 3_600_000,
  tenantId: '11111111-1111-1111-1111-111111111111',
  tenantName: 'Test Org',
  email: 'priya.shah@example.com',
  userId: '22222222-2222-2222-2222-222222222222',
}

function open(search: string) {
  window.history.replaceState(null, '', `/index.html${search}`)
  return render(<Shell config={word} session={session} />)
}

describe('Word panel', () => {
  beforeEach(() => {
    setHost('word')
    window.sessionStorage.clear()
    window.localStorage.clear()
    window.localStorage.setItem('ezofis.word.tourDone', '1') // tour seen (its own tests below)
  })
  afterEach(() => {
    cleanup()
    setHost('outlook')
  })

  it.each([
    ['?tab=ai', 'Ask AI'],
    ['?tab=find', 'Find'],
    ['?tab=save', 'Save document'],
    ['', 'Ask AI'],
    ['?tab=home', 'Ask AI'],
  ])('opens "%s" with the title %s (no launcher: Ask AI by default)', (search, title) => {
    open(search)
    expect(document.querySelector('.ptitle')?.textContent).toBe(title)
  })

  it('has the same header as Outlook: Home button, title, the three tabs; Home opens Ask AI', () => {
    open('?tab=find')
    expect([...document.querySelectorAll('.ptab')].map((b) => b.getAttribute('aria-label'))).toEqual(['Home', 'Ask AI', 'Find a document', 'Save this document'])
    fireEvent.click(screen.getByLabelText('Save this document'))
    expect(document.querySelector('.ptitle')?.textContent).toBe('Save document')
    fireEvent.click(screen.getByLabelText('Home'))
    expect(document.querySelector('.ptitle')?.textContent).toBe('Ask AI')
    // No last-tab memory any more, and nothing of Outlook's.
    expect(Object.keys(window.localStorage).some((k) => k.startsWith('ezofis.outlook.'))).toBe(false)
  })

  it('shows Find with the search box on the Find tab', async () => {
    open('?tab=find')
    expect(await screen.findByText("You don't have access to any repositories in Test Org. Ask your EZOFIS administrator.")).toBeTruthy()
  })

  it('has no account sheet, avatar or sign-out: Word signs in with the Microsoft account only, like Outlook', () => {
    open('')
    expect(screen.queryByLabelText(/^Account/)).toBeNull()
    expect(screen.queryByText('Sign out')).toBeNull()
    expect(word).not.toHaveProperty('signIn')
  })

  it('shows the tour on first use only, pointing at each tab', () => {
    window.localStorage.removeItem('ezofis.word.tourDone')
    open('')
    expect(screen.getByText('Welcome to EZOFIS for Word')).toBeTruthy()
    fireEvent.click(screen.getByText('Next'))
    expect(screen.getByText('Ask AI', { selector: 'h3' })).toBeTruthy()
    expect(document.querySelector('.ptab.coach')?.getAttribute('aria-label')).toBe('Ask AI')
    fireEvent.click(screen.getByText('Next'))
    expect(document.querySelector('.ptab.coach')?.getAttribute('aria-label')).toBe('Find a document')
    expect(document.querySelector('.ptitle')?.textContent).toBe('Find')
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Get started'))
    expect(screen.queryByText('Keep EZOFIS at hand')).toBeNull()
    expect(window.localStorage.getItem('ezofis.word.tourDone')).toBe('1')
    cleanup()
    open('')
    expect(screen.queryByText('Welcome to EZOFIS for Word')).toBeNull()
  })

  it('remembers a skipped tour too', () => {
    window.localStorage.removeItem('ezofis.word.tourDone')
    open('')
    fireEvent.click(screen.getByText('Skip'))
    cleanup()
    open('')
    expect(screen.queryByText('Welcome to EZOFIS for Word')).toBeNull()
  })
})

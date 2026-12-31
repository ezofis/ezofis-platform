// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { finishSignInTab } from '@/lib/connectorOAuthReturn'
import {
  MAIL_INTAKE_DONE_EVENT,
  peekAnyMailIntakeDone,
} from '@/lib/mailIntakeReturn'
import { SIGN_IN_BLOCKED, startMailIntakeSignIn } from './mailIntakeSignIn'

const api = vi.hoisted(() => ({ authorizeOAuth: vi.fn() }))
vi.mock('@/api/connector', () => ({ default: api }))

const openWindow = () => {
  const tab = { close: vi.fn(), closed: false, location: { href: '' } }
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  return tab
}

describe('startMailIntakeSignIn', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    api.authorizeOAuth.mockResolvedValue({
      payload: 'https://sign-in.example.com/start',
    })
  })
  afterEach(() => vi.restoreAllMocks())

  it('signs in in its own window and hands the mailbox back to this page', async () => {
    const tab = openWindow()
    const here = window.location.href
    const done = vi.fn()
    window.addEventListener(MAIL_INTAKE_DONE_EVENT, done)

    expect(await startMailIntakeSignIn('gmail', 'wf-1')).toBeNull()
    expect(tab.location.href).toBe('https://sign-in.example.com/start')
    expect(window.location.href).toBe(here)

    const { successRedirectUrl } = api.authorizeOAuth.mock.calls[0][0]
    const id = new URL(successRedirectUrl).searchParams.get('signInTab')!
    finishSignInTab(id, { connectorId: 'c-1', succeeded: true })
    window.dispatchEvent(new Event('focus'))

    expect(done).toHaveBeenCalledTimes(1)
    expect(peekAnyMailIntakeDone()).toMatchObject({
      connectorId: 'c-1',
      linking: true,
      provider: 'gmail',
      workflowId: 'wf-1',
    })
    window.removeEventListener(MAIL_INTAKE_DONE_EVENT, done)
  })

  it('says so when the browser blocks the window', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    expect(await startMailIntakeSignIn('outlook', 'wf-1')).toBe(SIGN_IN_BLOCKED)
    expect(api.authorizeOAuth).not.toHaveBeenCalled()
  })

  it('closes the window when the sign-in cannot start', async () => {
    const tab = openWindow()
    api.authorizeOAuth.mockResolvedValue({ error: 'nope' })
    expect(await startMailIntakeSignIn('gmail', 'wf-1')).toBe('nope')
    expect(tab.close).toHaveBeenCalled()
  })
})

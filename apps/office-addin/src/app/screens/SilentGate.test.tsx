import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

import { loadSession, saveSession, type Session } from '../auth/session'
import { SilentSignInError } from '../auth/silent'
import { setHost } from '../host'
import { SilentGate, type OrganisationControl } from './SilentGate'

const m = vi.hoisted(() => ({ signIn: vi.fn(), lookup: vi.fn() }))
vi.mock('../auth/silent', async (orig) => ({ ...(await orig<typeof import('../auth/silent')>()), signInSilently: (...a: unknown[]) => m.signIn(...a) }))
vi.mock('../api/auth', async (orig) => ({ ...(await orig<typeof import('../api/auth')>()), authApi: { lookupTenants: (...a: unknown[]) => m.lookup(...a) } }))

const tenants = [
  { tenantId: 't1', name: 'Ezofis' },
  { tenantId: 't2', name: 'Contoso (test)' },
]
const session: Session = { accessToken: 'a.b.c', expiresAt: Date.now() + 3_600_000, tenantId: 't1', tenantName: 'Ezofis', email: 'priya@example.com', userId: 'u1', tenants }

let control: OrganisationControl
function open() {
  return render(
    <SilentGate officeEmail={() => 'priya@example.com'}>
      {(s, organisation) => {
        control = organisation
        return <p>In {s.tenantName}</p>
      }}
    </SilentGate>,
  )
}

describe('silent gate: switching organisation', () => {
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
    m.signIn.mockReset()
    m.lookup.mockReset()
    saveSession(session)
  })
  afterEach(cleanup)

  it('signs in to the chosen organisation (one only), saves it and starts the panel again in it', async () => {
    m.signIn.mockResolvedValue({ ...session, tenantId: 't2', tenantName: 'Contoso (test)' })
    open()
    expect(screen.getByText('In Ezofis')).toBeTruthy()
    await act(() => control.switchTo('t2'))
    expect(m.signIn).toHaveBeenCalledWith(true, expect.anything(), { tenantId: 't2' })
    expect(await screen.findByText('In Contoso (test)')).toBeTruthy()
    expect(loadSession()?.tenantId).toBe('t2')
  })

  it('a refusal leaves the current organisation signed in and passes the sentence on', async () => {
    m.signIn.mockRejectedValue(new SilentSignInError("Contoso (test) doesn't accept Microsoft sign-in for priya@example.com."))
    open()
    await expect(act(() => control.switchTo('t2'))).rejects.toThrow(/doesn't accept Microsoft sign-in/)
    expect(screen.getByText('In Ezofis')).toBeTruthy()
    expect(loadSession()?.tenantId).toBe('t1')
  })

  it('a session saved before the organisation list existed gets the list looked up once', async () => {
    saveSession({ ...session, tenants: undefined })
    m.lookup.mockResolvedValue({ tenants: [{ ...tenants[0], role: 'User' }, { ...tenants[1], role: 'User' }], requiresOrgSelection: true })
    open()
    await waitFor(() => expect(loadSession()?.tenants).toEqual(tenants))
    expect(m.lookup).toHaveBeenCalledTimes(1)
    expect(m.lookup).toHaveBeenCalledWith('priya@example.com')
    expect(screen.getByText('In Ezofis')).toBeTruthy()
  })

  it('does not look the list up when the session already has it', () => {
    open()
    expect(m.lookup).not.toHaveBeenCalled()
  })
})

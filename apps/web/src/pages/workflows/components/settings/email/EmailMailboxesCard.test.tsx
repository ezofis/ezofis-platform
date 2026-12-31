// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import EmailMailboxesCard from './EmailMailboxesCard'

const api = vi.hoisted(() => ({
  connectEmailIntakeMailbox: vi.fn(),
  disconnectEmailIntakeMailbox: vi.fn(),
  disconnectMailAccount: vi.fn(),
  listEmailIntakeMailboxes: vi.fn(),
}))
const connections = vi.hoisted(() => ({ gmail: [] as unknown[] }))
vi.mock('@/api/v6/emailIntake', () => api)
vi.mock('@/api/connectorQueries', () => ({
  getConnectionQueryOptions: (type: string) => ({
    queryKey: ['connections', type],
    queryFn: () => (type === 'gmail' ? connections.gmail : []),
  }),
}))

const link = (id: string, email: string) => ({
  connectorId: `c-${id}`,
  connectorProviderCode: 'GMAIL',
  externalAccountEmail: email,
  id,
  isEnabled: true,
  lastError: null,
  lastPolledAtUtc: null,
  workflowId: 'wf-1',
})
const connection = (id: string, email: string, oAuthStatus = 'Connected') => ({
  externalAccountEmail: email,
  id,
  oAuthStatus,
})
const A = 'a@example.com'
const B = 'b@example.com'

const show = async (waitForEmail: string) => {
  const onDisconnected = vi.fn()
  renderWithProviders(
    <EmailMailboxesCard workflowId='wf-1' onDisconnected={onDisconnected} />,
  )
  await screen.findByText(waitForEmail)
  return onDisconnected
}
const confirmDisconnect = async (email: string) => {
  fireEvent.click(screen.getByLabelText(`Disconnect ${email}`))
  await screen.findByText('Disconnect this mailbox?')
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
}

describe('EmailMailboxesCard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.disconnectEmailIntakeMailbox.mockResolvedValue(undefined)
    api.disconnectMailAccount.mockResolvedValue(undefined)
    api.listEmailIntakeMailboxes.mockResolvedValue([])
    connections.gmail = []
  })
  afterEach(cleanup)

  it('says nothing is left when the last watched mailbox is removed', async () => {
    api.listEmailIntakeMailboxes.mockResolvedValue([link('1', A)])
    const onDisconnected = await show(A)

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(onDisconnected).toHaveBeenCalledWith(['c-1'], A, true),
    )
    expect(api.disconnectMailAccount).not.toHaveBeenCalled()
  })

  it('says a mailbox is left when another is still watched', async () => {
    api.listEmailIntakeMailboxes.mockResolvedValue([link('1', A), link('2', B)])
    const onDisconnected = await show(A)

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    await waitFor(() =>
      expect(onDisconnected).toHaveBeenCalledWith(['c-1'], A, false),
    )
  })

  it('disconnects every sign-in of an address, only after confirming', async () => {
    connections.gmail = [
      connection('g1', A),
      connection('g2', A.toUpperCase()),
      connection('g3', B),
    ]
    const onDisconnected = await show(A)

    fireEvent.click(screen.getByLabelText(`Disconnect ${A}`))
    await screen.findByText('Disconnect this mailbox?')
    expect(api.disconnectMailAccount).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    await waitFor(() =>
      expect(onDisconnected).toHaveBeenCalledWith(['g1', 'g2'], A, false),
    )
    expect(api.disconnectMailAccount.mock.calls.map(([id]) => id)).toEqual([
      'g1',
      'g2',
    ])
  })

  it('stops watching before it disconnects a watched mailbox', async () => {
    api.listEmailIntakeMailboxes.mockResolvedValue([link('1', A)])
    connections.gmail = [connection('c-1', A), connection('g3', B)]
    const onDisconnected = await show(B)

    await confirmDisconnect(A)
    await waitFor(() =>
      expect(api.disconnectMailAccount).toHaveBeenCalledTimes(1),
    )
    expect(onDisconnected).toHaveBeenCalledWith(['c-1'], A, true)
    expect(
      api.disconnectEmailIntakeMailbox.mock.invocationCallOrder[0],
    ).toBeLessThan(api.disconnectMailAccount.mock.invocationCallOrder[0])
  })

  it('hides a disconnected mailbox', async () => {
    connections.gmail = [connection('g1', A, 'Revoked'), connection('g3', B)]
    await show(B)
    expect(screen.queryByText(A)).toBeNull()
  })
})

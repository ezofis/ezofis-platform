// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentScopeSection from './AgentScopeSection'

const WF = '33333333-3333-4333-8333-333333333333'
const api = vi.hoisted(() => ({
  archive: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  promote: vi.fn(),
  updateFromShared: vi.fn(),
}))
vi.mock('@/api/v6/agentCopies', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentCopies')>()),
  agentCopiesApi: api,
}))

const repoint = vi.hoisted(() => vi.fn())
const workflow = vi.hoisted(() => ({ id: '' as string }))
vi.mock('../../../stores/useWorkflowStore', () => ({
  default: (sel: (s: { workflowId: string }) => unknown) =>
    sel({ workflowId: workflow.id }),
}))
const session = vi.hoisted(() => ({ role: 'User', staff: false }))
vi.mock('@/stores/authUserStore', () => ({
  default: (sel: (s: { session: { role: string } }) => unknown) =>
    sel({ session: { role: session.role } }),
}))
vi.mock('@/hooks/useStaffAccess', () => ({
  default: () => ({ isLoading: false, isStaff: session.staff, sections: [] }),
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const copy = (over = {}) => ({
  basedOnVersion: 3,
  baseName: 'Invoice Prep',
  baseSlug: 'invoice-prep',
  copyLiveVersion: 1,
  copyName: 'Invoice Prep (this workflow)',
  copySlug: 'invoice-prep--33333333',
  sharedLiveVersion: 3,
  state: 'active',
  updateAvailable: false,
  workflowId: WF,
  ...over,
})

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset())
  repoint.mockReset()
  workflow.id = WF
  session.role = 'User'
  session.staff = false
})
afterEach(cleanup)

const mountShared = () =>
  renderWithProviders(
    <AgentScopeSection
      agentName='Invoice Prep'
      agentSlug='invoice-prep'
      onRepoint={repoint}
    />,
  )
const mountCopy = () =>
  renderWithProviders(
    <AgentScopeSection
      agentName='Invoice Prep'
      agentSlug='invoice-prep--33333333'
      onRepoint={repoint}
    />,
  )

describe('AgentScopeSection', () => {
  it('asks the user to save the workflow first when it has no id yet', () => {
    workflow.id = ''
    mountShared()
    expect(screen.getByTestId('agent-scope-unsaved')).toBeTruthy()
    expect(screen.queryByText('This workflow only')).toBeNull()
  })

  it('on a shared agent says changes apply to every workflow, and makes no call', () => {
    mountShared()
    expect(
      screen.getByText(/apply to every workflow that uses it/),
    ).toBeTruthy()
    expect(api.get).not.toHaveBeenCalled()
    expect(screen.queryByTestId('agent-copy-badge')).toBeNull()
  })

  it('makes a copy only after the user confirms, then points the steps at it', async () => {
    api.create.mockResolvedValue(copy())
    mountShared()
    fireEvent.click(screen.getByText('This workflow only'))
    expect(api.create).not.toHaveBeenCalled()
    expect(screen.getByTestId('agent-scope-confirm').textContent).toContain(
      'for this workflow only',
    )

    fireEvent.click(screen.getByText('Make a copy'))
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith('invoice-prep', WF),
    )
    await waitFor(() =>
      expect(repoint).toHaveBeenCalledWith(
        'invoice-prep',
        'invoice-prep--33333333',
      ),
    )
  })

  it('cancel leaves everything as it was', () => {
    mountShared()
    fireEvent.click(screen.getByText('This workflow only'))
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByTestId('agent-scope-confirm')).toBeNull()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('on a copy shows the badge with the shared version it is based on', async () => {
    api.get.mockResolvedValue(copy())
    mountCopy()
    expect(
      (await screen.findByTestId('agent-copy-badge')).textContent,
    ).toContain('from shared v3')
    expect(screen.queryByTestId('agent-copy-update')).toBeNull()
  })

  it("on a copy offers to open the copy's own page in a new tab", async () => {
    api.get.mockResolvedValue(copy())
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    mountCopy()
    fireEvent.click(await screen.findByTestId('agent-copy-open'))
    expect(open).toHaveBeenCalledWith(
      '/agents/invoice-prep--33333333',
      '_blank',
      'noopener',
    )
    open.mockRestore()
  })

  it('with unsaved agent changes, "This workflow only" waits for the Agent tab Save (same choice as the save bar)', () => {
    const onPending = vi.fn()
    const { rerender } = renderWithProviders(
      <AgentScopeSection
        agentName='Invoice Prep'
        agentSlug='invoice-prep'
        dirty
        onPending={onPending}
        onRepoint={repoint}
      />,
    )
    fireEvent.click(screen.getByText('This workflow only'))
    expect(onPending).toHaveBeenCalledWith('workflow')
    expect(api.create).not.toHaveBeenCalled()
    rerender(
      <AgentScopeSection
        agentName='Invoice Prep'
        agentSlug='invoice-prep'
        dirty
        pendingWorkflow
        onPending={onPending}
        onRepoint={repoint}
      />,
    )
    expect(
      screen.getByText(/only this workflow gets your changes/),
    ).toBeTruthy()
  })

  it('on a shared agent has no link to a copy', () => {
    mountShared()
    expect(screen.queryByTestId('agent-copy-open')).toBeNull()
  })

  it('shows the update note and only writes a draft after the user confirms', async () => {
    api.get.mockResolvedValue(
      copy({ sharedLiveVersion: 5, updateAvailable: true }),
    )
    api.updateFromShared.mockResolvedValue(copy({ basedOnVersion: 5 }))
    mountCopy()
    const note = await screen.findByTestId('agent-copy-update')
    expect(note.textContent).toContain('version 5')
    expect(note.textContent).toContain('based on version 3')

    fireEvent.click(screen.getByText('Update my copy'))
    expect(api.updateFromShared).not.toHaveBeenCalled()
    expect(screen.getByTestId('agent-scope-confirm').textContent).toContain(
      'as a draft',
    )
    fireEvent.click(screen.getAllByText('Update my copy')[1])
    await waitFor(() =>
      expect(api.updateFromShared).toHaveBeenCalledWith(
        'invoice-prep--33333333',
      ),
    )
  })

  it('choosing All workflows on a copy offers promote to an Admin, not to another user', async () => {
    api.get.mockResolvedValue(copy())
    mountCopy()
    await screen.findByTestId('agent-copy-badge')
    fireEvent.click(screen.getByText('All workflows that use this agent'))
    expect(screen.queryByText('Use my changes in all workflows')).toBeNull()
    cleanup()

    session.role = 'Admin'
    api.promote.mockResolvedValue(copy())
    mountCopy()
    await screen.findByTestId('agent-copy-badge')
    fireEvent.click(screen.getByText('All workflows that use this agent'))
    fireEvent.click(screen.getByText('Use my changes in all workflows'))
    await waitFor(() =>
      expect(api.promote).toHaveBeenCalledWith('invoice-prep--33333333'),
    )
  })

  it('staff may promote too', async () => {
    session.staff = true
    api.get.mockResolvedValue(copy())
    mountCopy()
    await screen.findByTestId('agent-copy-badge')
    fireEvent.click(screen.getByText('All workflows that use this agent'))
    expect(screen.getByText('Use my changes in all workflows')).toBeTruthy()
  })

  it('going back to the shared agent retires the copy and points the steps back', async () => {
    api.get.mockResolvedValue(copy())
    api.archive.mockResolvedValue(copy({ state: 'archived' }))
    mountCopy()
    await screen.findByTestId('agent-copy-badge')
    fireEvent.click(screen.getByText('All workflows that use this agent'))
    expect(api.archive).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Use the shared agent'))
    await waitFor(() =>
      expect(api.archive).toHaveBeenCalledWith('invoice-prep--33333333'),
    )
    await waitFor(() =>
      expect(repoint).toHaveBeenCalledWith(
        'invoice-prep--33333333',
        'invoice-prep',
      ),
    )
  })

  it('says plainly when a call fails and changes nothing', async () => {
    api.create.mockRejectedValue(new Error('boom'))
    mountShared()
    fireEvent.click(screen.getByText('This workflow only'))
    fireEvent.click(screen.getByText('Make a copy'))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Nothing was changed',
    )
    expect(repoint).not.toHaveBeenCalled()
  })
})

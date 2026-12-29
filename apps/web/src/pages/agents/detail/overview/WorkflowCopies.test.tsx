// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import WorkflowCopies from './WorkflowCopies'

const WF = '33333333-3333-4333-8333-333333333333'
const list = vi.hoisted(() => vi.fn())
const getWorkflows = vi.hoisted(() => vi.fn())
const navigate = vi.hoisted(() => vi.fn())
vi.mock('@/api/v6/agentCopies', () => ({ agentCopiesApi: { list } }))
vi.mock('@/api/v6/workflows', () => ({ workflowsApiV6: { getWorkflows } }))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const copy = (over = {}) => ({
  basedOnVersion: 11,
  baseName: 'AP Invoice',
  baseSlug: 'ap-invoice',
  copyLiveVersion: 1,
  copyName: 'AP Invoice (this workflow)',
  copySlug: 'ap-invoice--33333333',
  sharedLiveVersion: 13,
  state: 'active',
  updateAvailable: true,
  workflowId: WF,
  ...over,
})

beforeEach(() => {
  list.mockReset()
  navigate.mockReset()
  getWorkflows.mockResolvedValue({
    data: { items: [{ id: WF, name: 'Accounts Payable' }] },
    error: '',
  })
})
afterEach(cleanup)

describe('WorkflowCopies', () => {
  it('lists the workflow by name, its base version and the update, and opens the copy', async () => {
    list.mockResolvedValue([copy()])
    renderWithProviders(<WorkflowCopies slug='ap-invoice' />)
    expect(await screen.findByText('Accounts Payable')).toBeTruthy()
    const section = screen.getByTestId('agent-workflow-copies')
    expect(section.textContent).toContain('Customised in these workflows')
    expect(section.textContent).toContain('based on v11')
    expect(section.textContent).toContain('update available (v13)')
    fireEvent.click(screen.getByTestId('agent-workflow-copy-open'))
    expect(navigate).toHaveBeenCalledWith({
      params: { slug: 'ap-invoice--33333333' },
      to: '/agents/$slug',
    })
  })

  it('shows nothing when no workflow has its own version', async () => {
    list.mockResolvedValue([])
    renderWithProviders(<WorkflowCopies slug='ap-invoice' />)
    await vi.waitFor(() => expect(list).toHaveBeenCalled())
    expect(screen.queryByTestId('agent-workflow-copies')).toBeNull()
  })

  it('on a copy itself does not ask for copies', () => {
    renderWithProviders(<WorkflowCopies slug='ap-invoice--33333333' />)
    expect(list).not.toHaveBeenCalled()
  })
})

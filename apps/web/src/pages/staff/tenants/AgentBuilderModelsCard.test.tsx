// @vitest-environment jsdom
//
// Staff console > Tenants and models > Agent Builder models, with the API mocked by the documented answer.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentModelsView } from '@/api/v6/staff'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentBuilderModelsCard from './AgentBuilderModelsCard'

const api = vi.hoisted(() => ({
  getAgentBuilderModels: vi.fn(),
  setAgentBuilderAllowedModels: vi.fn(),
  setAgentBuilderModel: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const fixture = loadContractFixture<AgentModelsView>(
  'agent-model/staff.agent-models.json',
)
const [mini, nano] = fixture.models

beforeEach(() => {
  api.getAgentBuilderModels.mockResolvedValue(fixture)
  api.setAgentBuilderAllowedModels.mockResolvedValue(fixture)
  api.setAgentBuilderModel.mockResolvedValue(fixture)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const show = () =>
  renderWithProviders(<AgentBuilderModelsCard tenantId='tenant-1' />)
const choose = async (agent: string, option: string) => {
  const field = await screen.findByLabelText(`Model for ${agent}`)
  fireEvent.click(field)
  // Every row has its own list; take the options of the one that opened.
  const list = await waitFor(() => {
    const id = field.getAttribute('aria-controls')
    const found = id ? document.getElementById(id) : null
    if (!found) throw new Error('the list did not open')
    return found
  })
  fireEvent.click(within(list).getByText(option))
}

describe('AgentBuilderModelsCard', () => {
  it('shows the model of every agent and where it comes from', async () => {
    show()
    expect(await screen.findByText('Set for this agent')).toBeTruthy()
    expect(screen.getByText('Follows its agent')).toBeTruthy()
    expect(screen.getByText('Default for all agents')).toBeTruthy()
    expect(screen.getByText('Workflow copy of ap-invoice')).toBeTruthy()
    expect(
      screen.getByLabelText('Model for AP Invoice (this workflow)').textContent,
    ).toContain('Same as its agent')
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('saves the model of one agent only after Save', async () => {
    show()
    await choose('Chat', nano.label)
    expect(api.setAgentBuilderModel).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(api.setAgentBuilderModel).toHaveBeenCalledWith(
        'tenant-1',
        'chat',
        nano.id,
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull(),
    )
  })

  it('puts an agent back on the default', async () => {
    show()
    await choose('AP Invoice', 'Use the default')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(api.setAgentBuilderModel).toHaveBeenCalledWith(
        'tenant-1',
        'ap-invoice',
        null,
      ),
    )
  })

  it('opens and closes models for the customer', async () => {
    show()
    const save = await screen.findByRole('button', {
      name: 'Save allowed models',
    })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText(mini.label))
    fireEvent.click(screen.getByLabelText(nano.label))
    fireEvent.click(save)
    await waitFor(() =>
      expect(api.setAgentBuilderAllowedModels).toHaveBeenCalledWith(
        'tenant-1',
        [mini.id],
      ),
    )
  })

  it('says when the customer uses its own model', async () => {
    api.getAgentBuilderModels.mockResolvedValue({
      ...fixture,
      own_model: 'Our Azure',
    })
    show()
    expect(await screen.findByText(/uses its own model/)).toBeTruthy()
  })

  it('tells a customer without Agent Builder apart from a failure', async () => {
    api.getAgentBuilderModels.mockRejectedValueOnce({
      response: { status: 404 },
    })
    show()
    expect(await screen.findByText(/not switched on/)).toBeTruthy()
    cleanup()
    api.getAgentBuilderModels.mockRejectedValueOnce({
      response: { status: 503 },
    })
    show()
    expect(await screen.findByText(/could not be read/)).toBeTruthy()
  })
})

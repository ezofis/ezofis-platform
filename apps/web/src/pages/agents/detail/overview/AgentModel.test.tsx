// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentModelView } from '@/api/v6/agentModel'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const http = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/api/axios', () => ({ axiosV6: http }))
vi.mock('../AgentDetailContext', () => ({
  useAgentDetail: () => ({ slug: 'ap-invoice' }),
}))

import AgentModel from './AgentModel'

const fixture = loadContractFixture<AgentModelView>(
  'agent-model/agent-model.get.json',
)
const URL = '/agent-builder/agents/ap-invoice/model'
const onDefault = { ...fixture, chosen: null, effective: fixture.default }

const choose = async (option: string) => {
  fireEvent.click(await screen.findByLabelText('Model'))
  // By text: jsdom never finishes the opening animation, so the list has no visible roles.
  fireEvent.click(
    await screen.findByText(option, { selector: '[role=option] *' }),
  )
}

describe('AgentModel', () => {
  beforeEach(() => {
    http.get.mockReset().mockResolvedValue({ data: fixture })
    http.put.mockReset()
  })
  afterEach(cleanup)

  it('lets an admin choose an allowed model, saved only on Save', async () => {
    http.get.mockResolvedValue({ data: onDefault })
    http.put.mockResolvedValue({ data: fixture })
    renderWithProviders(<AgentModel />)
    await choose('GPT-5 nano')
    expect(http.put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(
      await screen.findByText('Saved. The next run uses GPT-5 nano.'),
    ).toBeTruthy()
    expect(http.put).toHaveBeenCalledWith(URL, {
      model_id: fixture.choices[0].id,
    })
  })

  it('goes back to the default with null', async () => {
    http.put.mockResolvedValue({ data: onDefault })
    renderWithProviders(<AgentModel />)
    await choose('Default (GPT-4.1 mini)')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(http.put).toHaveBeenCalledWith(URL, { model_id: null }),
    )
  })

  it('only shows the model to people who may not change it', async () => {
    http.get.mockResolvedValue({
      data: { ...fixture, can_change: false, choices: [] },
    })
    renderWithProviders(<AgentModel />)
    expect(await screen.findByText('GPT-5 nano')).toBeTruthy()
    expect(screen.queryByLabelText('Model')).toBeNull()
  })

  it("offers no choice while the account's own model is on", async () => {
    http.get.mockResolvedValue({
      data: {
        ...fixture,
        effective: { label: 'Our Azure', slug: null, source: 'own_model' },
      },
    })
    renderWithProviders(<AgentModel />)
    expect(
      await screen.findByText(/^Our Azure\. This is your own/),
    ).toBeTruthy()
    expect(screen.queryByLabelText('Model')).toBeNull()
  })

  it('keeps the choice and says so when saving fails', async () => {
    http.get.mockResolvedValue({ data: onDefault })
    http.put.mockRejectedValue(new Error('no'))
    renderWithProviders(<AgentModel />)
    await choose('GPT-5 nano')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'could not be changed',
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })
})

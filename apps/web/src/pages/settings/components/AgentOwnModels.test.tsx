// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const api = vi.hoisted(() => ({
  clearDefault: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  makeDefault: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  update: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('./SettingsPageHeader', () => ({ default: () => null }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/api/v6/agentModels', async (orig) => ({
  ...(await orig<typeof import('@/api/v6/agentModels')>()),
  agentModelsApi: api,
}))

import AgentOwnModels from './AgentOwnModels'

const model = {
  api_version: '',
  deployment: 'gpt-test',
  enabled: true,
  endpoint: 'https://example.com',
  has_key: true,
  id: '1',
  is_default: false,
  key_hint: '••••1234',
  label: 'Our model',
  last_test_at: null,
  last_test_ok: null,
  provider: 'openai-compatible',
}

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentOwnModels', () => {
  it('says the EZOFIS models are used when none is added', async () => {
    api.list.mockResolvedValue([])
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    expect(await screen.findByText('No models yet')).toBeTruthy()
  })

  it('adds a model by picking a provider and how to connect', async () => {
    // jsdom has no scrollTo; the wizard scrolls to the top of each step.
    Element.prototype.scrollTo = () => undefined
    api.list.mockResolvedValue([])
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    await screen.findByText('No models yet')
    fireEvent.click(screen.getByLabelText('Add Model'))
    fireEvent.click(await screen.findByLabelText('Connect OpenAI'))
    const apiKey = await screen.findByText('OpenAI API key')
    expect(screen.queryByText('Codex login')).toBeNull()
    fireEvent.click(apiKey)
    expect(await screen.findByDisplayValue('OpenAI')).toBeTruthy()
  }, 15000)

  it('offers browser sign-in for OpenRouter', async () => {
    api.list.mockResolvedValue([])
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    await screen.findByText('No models yet')
    fireEvent.click(screen.getByLabelText('Add Model'))
    fireEvent.click(await screen.findByLabelText('Connect OpenRouter'))
    expect(await screen.findByText('Sign in with OpenRouter')).toBeTruthy()
    expect(screen.getByText('OpenRouter API key')).toBeTruthy()
  })

  it('offers the OpenRouter sign-in for OpenAI too', async () => {
    api.list.mockResolvedValue([])
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    await screen.findByText('No models yet')
    fireEvent.click(screen.getByLabelText('Add Model'))
    fireEvent.click(await screen.findByLabelText('Connect OpenAI'))
    expect(await screen.findByText('Sign in with OpenRouter')).toBeTruthy()
  })

  it('saves an Azure model that signs in with Entra ID', async () => {
    Element.prototype.scrollTo = () => undefined
    api.list.mockResolvedValue([])
    api.create.mockResolvedValue({})
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    await screen.findByText('No models yet')
    fireEvent.click(screen.getByLabelText('Add Model'))
    fireEvent.click(await screen.findByLabelText('Connect Azure OpenAI'))
    fireEvent.click(await screen.findByText('Microsoft Entra ID'))
    const type = (label: RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    await screen.findByDisplayValue('Azure OpenAI')
    expect(screen.getByText('Provider')).toBeTruthy()
    type(/Deployment name/, 'gpt-4.1')
    type(/Endpoint/, 'https://r.openai.azure.com')
    type(/Directory \(tenant\) ID/, 'tid')
    type(/Application \(client\) ID/, 'cid')
    type(/Client secret/, 'sec')
    expect(screen.queryByText('Continue')).toBeNull()
    fireEvent.click(await screen.findByText('Save Model'))
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        expect.objectContaining({ api_key: 'entra:tid:cid:sec' }),
      ),
    )
    expect(api.create.mock.calls[0][0]).not.toHaveProperty('auth')
  }, 15000)

  it('marks a model as default', async () => {
    api.list.mockResolvedValue([model])
    api.makeDefault.mockResolvedValue({})
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    fireEvent.click(await screen.findByText('Use as default'))
    await waitFor(() => expect(api.makeDefault).toHaveBeenCalledWith('1'))
  })

  it('asks before deleting', async () => {
    api.list.mockResolvedValue([model])
    renderWithProviders(<AgentOwnModels onBack={() => undefined} />)
    fireEvent.click(await screen.findByLabelText('More actions'))
    fireEvent.click(await screen.findByText('Delete'))
    expect(await screen.findByText('Delete this model?')).toBeTruthy()
    expect(api.remove).not.toHaveBeenCalled()
  })
})

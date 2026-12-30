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

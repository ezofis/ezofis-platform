// @vitest-environment jsdom
//
// Staff console → AI gateway → Models with the API mocked: the table, key state, the connection test, and the switch.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayModel, GatewayModels } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import ModelsTab from './ModelsTab'

const api = vi.hoisted(() => ({
  addGatewayModel: vi.fn(),
  editGatewayModel: vi.fn(),
  encryptGatewayKeys: vi.fn(),
  listGatewayModels: vi.fn(),
  testGatewayModel: vi.fn(),
  setGatewayProviderKey: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const model = (over: Partial<GatewayModel>): GatewayModel => ({
  api_base: '',
  api_key_last4: 'abcd',
  api_style: 'chat',
  capabilities: ['text'],
  enabled: true,
  has_api_key: true,
  id: 'm1',
  key_encrypted: true,
  label: 'gpt-4.1-mini',
  model: 'azure/gpt-4.1-mini',
  provider: 'azure',
  slug: 'gpt-4.1-mini',
  ...over,
})

const data = (over: Partial<GatewayModels> = {}): GatewayModels => ({
  keys: { can_encrypt: true, keys: 1, plain: 0 },
  models: [
    model({}),
    model({
      capabilities: ['text', 'vision'],
      has_api_key: false,
      id: 'm2',
      label: 'gpt-5-nano',
      provider: 'openai',
    }),
  ],
  providers: [
    { models: 1, provider: 'azure', with_key: 1 },
    { models: 1, provider: 'openai', with_key: 0 },
  ],
  ...over,
})

describe('ModelsTab', () => {
  beforeEach(() => {
    api.listGatewayModels.mockResolvedValue(data())
    api.testGatewayModel.mockResolvedValue({
      kind: 'ok',
      message: 'The model answered.',
      ms: 10,
      ok: true,
    })
    api.editGatewayModel.mockResolvedValue({ model: model({}) })
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('adds a model from the popup with the provider chosen and its saved key reused', async () => {
    api.addGatewayModel.mockResolvedValue({ model: model({}) })
    renderWithProviders(<ModelsTab />)
    await screen.findByText('gpt-4.1-mini')
    fireEvent.click(screen.getByRole('button', { name: 'Add New Model' }))
    expect(
      await screen.findByText('Which provider?', {}, { timeout: 4000 }),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /azure/ }))
    expect(screen.getByText(/Nothing to add/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Model ID/), {
      target: { value: 'gpt-5.4-large' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Vision' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add model' }))
    await waitFor(() => expect(api.addGatewayModel).toHaveBeenCalledTimes(1))
    expect(api.addGatewayModel.mock.calls[0][0]).toMatchObject({
      api_key: undefined,
      capabilities: ['text', 'vision'],
      model: 'azure/gpt-5.4-large',
    })
  })

  it('lists models with the key hint (never the key) and asks for a key where there is none', async () => {
    renderWithProviders(<ModelsTab />)
    expect(await screen.findByText('gpt-4.1-mini')).toBeTruthy()
    expect(screen.getByText('••••abcd')).toBeTruthy()
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.getByText('Needs key')).toBeTruthy()
    expect(screen.getByText('Add key')).toBeTruthy()
  })

  it('shows Success after a passing connection test', async () => {
    renderWithProviders(<ModelsTab />)
    fireEvent.click(
      await screen.findByText('Test connection', {
        selector: 'button, button *',
      }),
    )
    await waitFor(() => expect(api.testGatewayModel).toHaveBeenCalled())
    expect(api.testGatewayModel.mock.calls[0][0]).toBe('m1')
    expect(await screen.findByText('Success ✓')).toBeTruthy()
  })

  it('switches a model off', async () => {
    renderWithProviders(<ModelsTab />)
    fireEvent.click(
      await screen.findByLabelText('Master template for gpt-4.1-mini'),
    )
    await waitFor(() => expect(api.editGatewayModel).toHaveBeenCalled())
    expect(api.editGatewayModel.mock.calls[0][0]).toBe('m1')
    expect(api.editGatewayModel.mock.calls[0][1]).toEqual({ enabled: false })
  })

  it('shows no plain-text warning when no encryption key is set', async () => {
    api.listGatewayModels.mockResolvedValue(
      data({ keys: { can_encrypt: false, keys: 3, plain: 3 } }),
    )
    renderWithProviders(<ModelsTab />)
    await screen.findByText('gpt-4.1-mini')
    expect(screen.queryByText(/stored as plain text/)).toBeNull()
  })

  it('offers to encrypt plain-text keys when an encryption key is set', async () => {
    api.listGatewayModels.mockResolvedValue(
      data({ keys: { can_encrypt: true, keys: 3, plain: 3 } }),
    )
    api.encryptGatewayKeys.mockResolvedValue({ encrypted: 3 })
    renderWithProviders(<ModelsTab />)
    fireEvent.click(await screen.findByText('Encrypt now'))
    await waitFor(() => expect(api.encryptGatewayKeys).toHaveBeenCalled())
  })

  it('says how many models are listed', async () => {
    renderWithProviders(<ModelsTab />)
    await screen.findByText('gpt-5-nano')
    expect(screen.getByText('Showing 2 models')).toBeTruthy()
  })
})

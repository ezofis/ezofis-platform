// @vitest-environment jsdom
//
// Staff console → AI gateway → Our own models with the API mocked: the table, the switch, the key state and adding one.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnModel } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import OwnModelsTab from './OwnModelsTab'

const api = vi.hoisted(() => ({
  addOwnModel: vi.fn(),
  editOwnModel: vi.fn(),
  listOwnModels: vi.fn(),
  removeOwnModel: vi.fn(),
  testOwnModel: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const row = (over: Partial<OwnModel>): OwnModel => ({
  address: 'box.example.net',
  api_base: 'https://box.example.net/v1',
  custom: false,
  enabled: true,
  entry: 'private/box-a',
  has_key: true,
  id: 'box-a',
  model: 'qwen3.5-9b',
  ...over,
})

beforeEach(() => {
  api.listOwnModels.mockResolvedValue({
    can_store_key: true,
    models: [row({}), row({ enabled: false, has_key: false, id: 'box-b' })],
  })
  api.editOwnModel.mockResolvedValue(undefined)
  api.addOwnModel.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('OwnModelsTab', () => {
  it('shows each model with its key state and the right link', async () => {
    renderWithProviders(<OwnModelsTab />)
    expect(await screen.findByText('box-a')).toBeTruthy()
    expect(screen.getByText('missing')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add key' })).toBeTruthy()
  })

  it('switches a model on or off', async () => {
    renderWithProviders(<OwnModelsTab />)
    await screen.findByText('box-a')
    fireEvent.click(screen.getByLabelText('Use box-a in routing'))
    await waitFor(() =>
      expect(api.editOwnModel.mock.calls[0]).toEqual([
        'box-a',
        { enabled: false },
      ]),
    )
  })

  it('keeps Save disabled until the name, model and address are given, then adds it', async () => {
    renderWithProviders(<OwnModelsTab />)
    await screen.findByText('box-a')
    fireEvent.click(screen.getByRole('button', { name: 'Add Own Model' }))
    const save = await screen.findByRole(
      'button',
      { name: 'Save' },
      { timeout: 4000 },
    )
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText(/Entry name/), {
      target: { value: 'new-box' },
    })
    fireEvent.change(screen.getByLabelText(/^Model/), {
      target: { value: 'qwen3.5-9b' },
    })
    fireEvent.change(screen.getByLabelText(/Address/), {
      target: { value: 'https://x.example.net/v1' },
    })
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(save)
    await waitFor(() => expect(api.addOwnModel).toHaveBeenCalledTimes(1))
    expect(api.addOwnModel.mock.calls[0][0]).toMatchObject({
      api_base: 'https://x.example.net/v1',
      model: 'qwen3.5-9b',
      name: 'new-box',
    })
  })
})

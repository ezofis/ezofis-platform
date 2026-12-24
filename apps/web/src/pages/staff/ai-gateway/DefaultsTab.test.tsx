// @vitest-environment jsdom
//
// Staff console → AI gateway → System defaults with the API mocked: the table, the unsaved-changes state, and what is saved.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SystemDefaults } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import DefaultsTab from './DefaultsTab'

const api = vi.hoisted(() => ({
  listGatewayModels: vi.fn(),
  getSystemDefaults: vi.fn(),
  setSystemDefault: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const data: SystemDefaults = {
  models: [
    {
      enabled: true,
      has_api_key: true,
      id: 'a',
      label: 'Model A',
      model: 'azure/a',
    },
    {
      enabled: true,
      has_api_key: true,
      id: 'b',
      label: 'Model B',
      model: 'azure/b',
    },
  ],
  points: [
    {
      configured: false,
      description: null,
      fallback2_model_id: null,
      fallback_model_id: null,
      model_id: null,
      name: 'Chat',
      slug: 'chat',
      settings_default: 'qwen3.5-9b',
    },
    {
      configured: true,
      description: null,
      fallback2_model_id: null,
      fallback_model_id: 'b',
      model_id: 'a',
      name: 'Summary',
      slug: 'summary',
      settings_default: 'qwen3.5-9b',
    },
  ],
}

describe('DefaultsTab', () => {
  beforeEach(() => {
    api.getSystemDefaults.mockResolvedValue(data)
    api.setSystemDefault.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('lists the inference points and shows what an empty one uses today in the model box', async () => {
    renderWithProviders(<DefaultsTab />)
    expect(await screen.findByText('Chat')).toBeTruthy()
    expect(screen.getByText('Summary')).toBeTruthy()
    expect(screen.getAllByText(/uses qwen3\.5-9b/).length).toBeGreaterThan(0)
  })

  it('has nothing to save until something is changed', async () => {
    renderWithProviders(<DefaultsTab />)
    await screen.findByText('Chat')
    expect(
      (screen.getByText('Save defaults').closest('button') as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('saves only the inference point that was changed', async () => {
    renderWithProviders(<DefaultsTab />)
    await screen.findByText('Chat')
    const input = screen.getByLabelText('Model · Chat')
    fireEvent.mouseDown(input)
    fireEvent.click(input)
    fireEvent.click((await screen.findAllByText('Model A'))[0])
    fireEvent.click(screen.getByText('Save defaults'))
    await waitFor(() => expect(api.setSystemDefault).toHaveBeenCalledTimes(1))
    expect(api.setSystemDefault.mock.calls[0][0]).toBe('chat')
    expect(api.setSystemDefault.mock.calls[0][1]).toEqual({
      fallback2_model_id: null,
      fallback_model_id: null,
      model_id: 'a',
    })
  })
})

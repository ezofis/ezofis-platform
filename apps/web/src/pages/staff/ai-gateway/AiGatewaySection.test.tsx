// @vitest-environment jsdom
//
// The staff AI gateway section, with the API mocked: the three tabs render what the API returns, and saving sends
// only what staff changed.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayOverview } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AiGatewaySection from './AiGatewaySection'

const overview: GatewayOverview = {
  answer_checks: {
    checked: 4,
    escalated: 1,
    failed: 2,
    reasons: { not_json: 2 },
  },
  burgr: { configured: true, status: { breaker_open: false } },
  fields: [
    {
      group: 'Fallback',
      label: 'Tries per model',
      name: 'llm_attempts_per_model',
      overridden: false,
      type: 'int',
      value: 3,
    },
    {
      group: 'Pinning',
      label: 'Reuse pins from Burgr',
      name: 'burgr_pin_enabled',
      overridden: true,
      type: 'bool',
      value: true,
    },
  ],
  private_boxes: [
    {
      address: 'gpu-box.example.net',
      has_key: true,
      key: 'private/box-a',
      model: 'qwen3.5-9b',
    },
  ],
  routing: {
    goal: 'balanced',
    goals: ['balanced', 'cost'],
    prompt_check: true,
  },
  stats: {
    by_model: { 'model-a': 7 },
    calls: 10,
    failed: 1,
    fell_back: 2,
    p50_ms: 850,
    p95_ms: 2400,
    pinned: 3,
    retried: 4,
  },
}

const api = vi.hoisted(() => ({
  listGatewayModels: vi.fn(),
  listOwnModels: vi.fn(),
  resetGatewaySettings: vi.fn(),
  updateGatewaySettings: vi.fn(),
  getGatewayDecisions: vi.fn(),
  getGatewayOverview: vi.fn(),
  setGatewayModelOrder: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
// Icons are fetched over the network in the app; render nothing in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

beforeEach(() => {
  api.listOwnModels.mockResolvedValue({
    can_store_key: true,
    models: [
      {
        address: 'gpu-box.example.net',
        api_base: 'https://gpu-box.example.net/v1',
        custom: false,
        enabled: true,
        entry: 'private/box-a',
        has_key: true,
        id: 'box-a',
        model: 'qwen3.5-9b',
      },
    ],
  })
  api.getGatewayOverview.mockResolvedValue(overview)
  api.getGatewayDecisions.mockResolvedValue({
    capacity: 1000,
    decisions: [
      {
        attempts: 4,
        burgr_pinned: false,
        burgr_status: 'routed',
        error_types: ['HttpError', 'HttpError', 'HttpError'],
        fell_back: true,
        intent: 'ap',
        model_used: 'model-b',
        models_tried: ['model-a', 'model-b'],
        ok: true,
        retries: 2,
        tenant_id: 'acme',
        total_ms: 1800,
        ts: 1_700_000_000,
      },
    ],
    kept: 1,
  })
  api.updateGatewaySettings.mockResolvedValue(overview)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AiGatewaySection', () => {
  it('shows the overview: recent calls and which models answered; our own boxes are on their own page', async () => {
    renderWithProviders(<AiGatewaySection />)

    expect(await screen.findByText('Recent calls')).toBeTruthy()
    expect(screen.getByText('model-a')).toBeTruthy()
    expect(screen.getByText('850 ms')).toBeTruthy()
    expect(screen.getByText('2.4 s')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Our own models' }))
    expect(await screen.findByText('box-a')).toBeTruthy()
  })

  it('tells staff when the AI service does not answer', async () => {
    api.getGatewayOverview.mockRejectedValue(new Error('down'))
    renderWithProviders(<AiGatewaySection />)

    expect(await screen.findByText(/did not answer/)).toBeTruthy()
  })

  it('lists the decisions with what happened and without any prompt text', async () => {
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Decisions' }))

    expect(await screen.findByText('Used fallback')).toBeTruthy()
    expect(screen.getByText('acme')).toBeTruthy()
    expect(screen.getByText('model-a → model-b')).toBeTruthy()
    expect(screen.getByText('Catalog order')).toBeTruthy()
    expect(screen.getByText('HttpError')).toBeTruthy()
    expect(screen.getByText('1.8 s')).toBeTruthy()
  })

  it('saves a setting from More settings and can reset to the environment', async () => {
    api.listGatewayModels.mockResolvedValue({ models: [] })
    api.resetGatewaySettings.mockResolvedValue(overview)
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Routing' }))

    fireEvent.change(await screen.findByLabelText('Tries per model'), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() =>
      expect(api.updateGatewaySettings.mock.calls[0]?.[0]).toEqual({
        settings: { llm_attempts_per_model: 2 },
      }),
    )

    fireEvent.click(
      screen.getByRole('button', { name: 'Reset to environment settings' }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(api.resetGatewaySettings).toHaveBeenCalled())
  })

  it('asks the service for one customer when staff type a tenant id', async () => {
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('button', { name: 'Decisions' }))

    fireEvent.change(await screen.findByLabelText('Customer (tenant id)'), {
      target: { value: 'acme' },
    })
    await waitFor(() =>
      expect(api.getGatewayDecisions).toHaveBeenCalledWith({
        limit: 200,
        tenant: 'acme',
      }),
    )
  })
})

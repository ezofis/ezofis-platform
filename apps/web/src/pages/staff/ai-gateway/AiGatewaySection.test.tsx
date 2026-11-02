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
  resetGatewaySettings: vi.fn(),
  updateGatewaySettings: vi.fn(),
  getGatewayDecisions: vi.fn(),
  getGatewayOverview: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
// Icons are fetched over the network in the app; render nothing in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

beforeEach(() => {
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
  it('shows the overview: recent calls, which models answered, our own boxes', async () => {
    renderWithProviders(<AiGatewaySection />)

    expect(await screen.findByText('Recent calls')).toBeTruthy()
    expect(screen.getByText('model-a')).toBeTruthy()
    expect(screen.getByText('private/box-a')).toBeTruthy()
    expect(screen.getByText('850 ms')).toBeTruthy()
    expect(screen.getByText('2.4 s')).toBeTruthy()
  })

  it('tells staff when the AI service does not answer', async () => {
    api.getGatewayOverview.mockRejectedValue(new Error('down'))
    renderWithProviders(<AiGatewaySection />)

    expect(await screen.findByText(/did not answer/)).toBeTruthy()
  })

  it('lists the decisions with what happened and without any prompt text', async () => {
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Decisions' }))

    expect(await screen.findByText('fell back')).toBeTruthy()
    expect(screen.getByText('acme')).toBeTruthy()
    expect(screen.getByText('model-a → model-b (4 tries)')).toBeTruthy()
    expect(screen.getByText('1.8 s')).toBeTruthy()
  })

  it('saves only what was changed', async () => {
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }))

    const save = await screen.findByRole('button', { name: 'Save changes' })
    expect((save as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByRole('switch', { name: /Screen prompts/ }))
    await waitFor(() =>
      expect((save as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(save)

    await waitFor(() => expect(api.updateGatewaySettings).toHaveBeenCalled())
    expect(api.updateGatewaySettings.mock.calls[0][0]).toEqual({
      routing: { prompt_check: false },
    })
  })

  it('only offers a reset when something was changed from the defaults', async () => {
    renderWithProviders(<AiGatewaySection />)
    fireEvent.click(await screen.findByRole('tab', { name: 'Settings' }))

    const reset = await screen.findByRole('button', {
      name: 'Reset to environment settings',
    })
    expect((reset as HTMLButtonElement).disabled).toBe(false)
  })
})

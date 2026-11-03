// @vitest-environment jsdom
//
// The per-customer staff screens with the API mocked: the route an inference point uses, the Burgr sample run, saving
// Burgr's pick, and the customer policy.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InferencePoint, TenantDetail } from '@/api/v6/staff'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import InferencePointPanel from './InferencePointPanel'
import PolicyCard from './PolicyCard'

const api = vi.hoisted(() => ({
  runGatewaySample: vi.fn(),
  setGatewayAgentModel: vi.fn(),
  setGatewayTenantPolicy: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

const point: InferencePoint = {
  description: 'Invoice jobs',
  fallbacks: [{ label: 'GPT-4.1 mini', slug: 'gpt-4.1-mini' }],
  model: { label: 'GPT-5 nano', slug: 'gpt-5-nano' },
  name: 'Accounts Payable',
  own_row: true,
  recent: {
    fell_back: true,
    model_used: 'gpt-4.1-mini',
    models_tried: ['gpt-5-nano', 'gpt-4.1-mini'],
    ok: true,
    retries: 2,
    ts: 1,
  },
  slug: 'ap',
  source: 'agent',
}

const detail: TenantDetail = {
  effective: { burgr_configured: true, goal: 'Balanced', own_models: 'off' },
  inference_points: [point],
  models: [
    {
      id: 'id-mini',
      label: 'GPT-4.1 mini',
      model: 'gpt-4.1-mini',
      slug: 'gpt-4.1-mini',
    },
    {
      id: 'id-nano',
      label: 'GPT-5 nano',
      model: 'gpt-5-nano',
      slug: 'gpt-5-nano',
    },
  ],
  policy: [
    {
      global_value: 'shadow',
      help: 'Checks answers',
      label: 'Smart retry (answer checks)',
      name: 'llm_answer_check_mode',
      tenant_value: null,
      type: 'enum',
      values: ['off', 'shadow', 'enforce'],
    },
    {
      global_value: true,
      help: 'Screens prompts',
      label: 'Governance screen',
      name: 'prompt_check',
      note: 'A hard list applies.',
      tenant_value: null,
      type: 'bool',
    },
  ],
  tenant: { id: 't-1', name: 'Acme Ltd' },
  tenant_default: null,
}

beforeEach(() => {
  api.runGatewaySample.mockResolvedValue({
    agent_slug: 'ap',
    goal: 'Balanced',
    private_mode: 'allow',
    ranking: [
      {
        model: 'qwen3.5-4b',
        name: 'Own 4B',
        own_model: true,
        role: 'chosen',
        warnings: [],
      },
      {
        estimated_cost: 0.00002,
        model: 'gpt-5-nano',
        name: 'Nano',
        own_model: false,
        role: 'fallback',
        score: 7,
        slug: 'gpt-5-nano',
        warnings: [],
      },
      {
        model: 'gpt-4.1-mini',
        name: 'Mini',
        own_model: false,
        role: 'fallback',
        score: 8,
        slug: 'gpt-4.1-mini',
        warnings: [],
      },
    ],
    sample: 'Invoice INV-2041',
    status: 'ok',
    use_case: 'Extraction',
    why: ['difficulty: easy'],
  })
  api.setGatewayAgentModel.mockResolvedValue(detail)
  api.setGatewayTenantPolicy.mockResolvedValue(detail)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('InferencePointPanel', () => {
  it('shows the route this point uses, where it comes from, and the last call', () => {
    renderWithProviders(<InferencePointPanel detail={detail} point={point} />)

    expect(screen.getByText('Accounts Payable')).toBeTruthy()
    expect(screen.getByText('Set for this point')).toBeTruthy()
    expect(screen.getByText('Model: GPT-5 nano')).toBeTruthy()
    expect(screen.getByText('Fallback 1: GPT-4.1 mini')).toBeTruthy()
    expect(screen.getByText(/Last call: gpt-4.1-mini/)).toBeTruthy()
  })

  it('asks Burgr for a sample and shows its ranking, marking our own models', async () => {
    renderWithProviders(<InferencePointPanel detail={detail} point={point} />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Try a sample with Burgr' }),
    )

    expect(await screen.findByText("Burgr's pick")).toBeTruthy()
    expect(api.runGatewaySample).toHaveBeenCalledWith('t-1', 'ap')
    expect(screen.getByText('our own model')).toBeTruthy()
    expect(screen.getByText(/Kind of task: Extraction/)).toBeTruthy()
    expect(screen.getByText('difficulty: easy')).toBeTruthy()
  })

  it("saves Burgr's pick without our own boxes, and says why they were skipped", async () => {
    renderWithProviders(<InferencePointPanel detail={detail} point={point} />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Try a sample with Burgr' }),
    )
    fireEvent.click(
      await screen.findByRole('button', {
        name: "Use Burgr's pick as this point's default",
      }),
    )

    await waitFor(() => expect(api.setGatewayAgentModel).toHaveBeenCalled())
    expect(api.setGatewayAgentModel.mock.calls[0]).toEqual([
      't-1',
      'ap',
      {
        fallback2_model_id: null,
        fallback_model_id: 'id-mini',
        model_id: 'id-nano',
      },
    ])
    expect(
      screen.getByText(/Our own models are not saved as a default/),
    ).toBeTruthy()
  })

  it('tells staff when Burgr cannot be reached', async () => {
    api.runGatewaySample.mockResolvedValue({
      message: 'Burgr did not answer.',
      status: 'burgr_unavailable',
    })
    renderWithProviders(<InferencePointPanel detail={detail} point={point} />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Try a sample with Burgr' }),
    )

    expect(await screen.findByText('Burgr did not answer.')).toBeTruthy()
  })

  it('removes the override only when the point has its own', async () => {
    renderWithProviders(<InferencePointPanel detail={detail} point={point} />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove (use the customer default)' }),
    )

    await waitFor(() => expect(api.setGatewayAgentModel).toHaveBeenCalled())
    expect(api.setGatewayAgentModel.mock.calls[0][2]).toEqual({
      model_id: null,
    })

    cleanup()
    renderWithProviders(
      <InferencePointPanel
        detail={detail}
        point={{ ...point, own_row: false, source: 'system' }}
      />,
    )
    const remove = screen.getByRole('button', {
      name: 'Remove (use the customer default)',
    })
    expect((remove as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('PolicyCard', () => {
  it('lists each setting with the global value and any hard-list note', () => {
    renderWithProviders(<PolicyCard detail={detail} />)

    expect(screen.getByText('Smart retry (answer checks)')).toBeTruthy()
    expect(screen.getByText('Governance screen')).toBeTruthy()
    expect(screen.getByText('A hard list applies.')).toBeTruthy()
    expect(screen.getAllByText('Use global (shadow)').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Use global (on)').length).toBeGreaterThan(0)
  })

  it('keeps Save disabled until something changes', () => {
    renderWithProviders(<PolicyCard detail={detail} />)
    const save = screen.getByRole('button', { name: 'Save policy' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
  })
})

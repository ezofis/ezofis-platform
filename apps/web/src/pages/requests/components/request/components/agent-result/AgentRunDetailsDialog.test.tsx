// @vitest-environment jsdom
//
// P4-7: the run record in plain language for everyone; model, tokens, run id and the raw record only when the API sent them (admins).
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentRunEnvelope,
  AgentRunNarrativeLine,
} from '@/api/v6/agentRuns'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentRunDetailsDialog from './AgentRunDetailsDialog'

const api = vi.hoisted(() => ({
  getAgentRunRecord: vi.fn(async () => ({ trace: { model_calls: [] } })),
}))
vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const lines: AgentRunNarrativeLine[] = [
  { kind: 'tool_call', seq: 2, text: 'Looked up rule RT-014', tone: 'neutral' },
  {
    kind: 'validator',
    seq: 3,
    text: 'Check failed: shipping not allowed (rule RT-009), fixed on repair 1',
    tone: 'warning',
  },
]

const restricted = {
  agent: 'demo',
  agent_version: 1,
  error: null,
  outcome: 'OK',
  output: {},
  review: null,
  status: 'succeeded',
  warnings: [],
} as unknown as AgentRunEnvelope

const admin = {
  ...restricted,
  model_ref: 'azure/model-for-test',
  run_id: '00000000-0000-4000-8000-0000000000aa',
  usage: { latency_ms: 5000, tokens_in: 1200, tokens_out: 80 },
} as AgentRunEnvelope

const render = (env: AgentRunEnvelope) =>
  renderWithProviders(
    <AgentRunDetailsDialog
      env={env}
      lines={lines}
      nodeName='Demo'
      opened
      onClose={() => {}}
    />,
  )

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentRunDetailsDialog', () => {
  it('a normal user reads the steps and sees no technical section', async () => {
    render(restricted)
    expect(await screen.findByText('Looked up rule RT-014')).toBeTruthy()
    expect(
      screen.getByText(
        'Check failed: shipping not allowed (rule RT-009), fixed on repair 1',
      ),
    ).toBeTruthy()
    expect(screen.queryByTestId('run-technical')).toBeNull()
    expect(document.body.textContent).not.toContain('azure/model-for-test')
  })

  it('tells an admin that a fallback answered, which one and why', async () => {
    render({
      ...admin,
      model_params: {
        models_skipped: [
          { calls: 8, error: 'NotFoundError(404)', model: 'first-model' },
        ],
        models_used: [{ calls: 8, fallback: true, model: 'azure/second' }],
      },
    })
    const technical = await screen.findByTestId('run-technical')
    expect(technical.textContent).toContain('Another model answered')
    fireEvent.click(screen.getByRole('button', { name: /Technical details/ }))
    expect(technical.textContent).toContain('Model selected')
    expect(screen.getByTestId('run-models-used').textContent).toBe(
      'azure/second (fallback, calls: 8)',
    )
    expect(technical.textContent).toContain(
      'first-model failed: NotFoundError(404)',
    )
  })

  it('an admin also sees model, tokens and run id, and loads the raw record only on request', async () => {
    render(admin)
    const technical = await screen.findByTestId('run-technical')
    expect(technical.textContent).not.toContain('azure/model-for-test')
    fireEvent.click(screen.getByRole('button', { name: /Technical details/ }))
    expect(technical.textContent).toContain('azure/model-for-test')
    expect(technical.textContent).not.toContain('Another model answered')
    expect(screen.queryByTestId('run-models-used')).toBeNull()
    expect(technical.textContent).toContain('1200 in, 80 out')
    expect(technical.textContent).toContain(
      '00000000-0000-4000-8000-0000000000aa',
    )
    expect(api.getAgentRunRecord).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show raw record' }))
    await waitFor(() =>
      expect(api.getAgentRunRecord).toHaveBeenCalledWith(
        '00000000-0000-4000-8000-0000000000aa',
      ),
    )
    const writeText = vi.fn(async () => {})
    Object.assign(navigator, { clipboard: { writeText } })
    fireEvent.click(await screen.findByRole('button', { name: /Copy/ }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        JSON.stringify({ trace: { model_calls: [] } }, null, 2),
      ),
    )
  })
})

// @vitest-environment jsdom
//
// The run card shows outcome, confidence, agent and duration. Model, token counts and the run id are not for the people working the ticket.
import { cleanup, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentRunCard from './AgentRunCard'
import { instanceRuns } from './fixtures'

vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))
afterEach(cleanup)

const run = {
  ...instanceRuns()[1].run,
  model_ref: 'tenant_default:gpt-6-luna',
  run_id: '4e741fdd-0000-4000-8000-000000000001',
  usage: { latency_ms: 14_000, tokens_in: 60_000, tokens_out: 6284 },
} as AgentRunEnvelope

describe('AgentRunCard', () => {
  it('shows confidence, agent and duration', () => {
    renderWithProviders(<AgentRunCard attention={0} run={run} />)
    expect(screen.getByText('Confidence')).toBeTruthy()
    expect(screen.getByText('Agent')).toBeTruthy()
    expect(screen.getByText('Duration')).toBeTruthy()
  })

  it('never shows the model, the token count or the run id', () => {
    const { container } = renderWithProviders(
      <AgentRunCard attention={0} run={run} />,
    )
    for (const label of ['Model', 'Tokens', 'Run'])
      expect(screen.queryByText(label)).toBeNull()
    const text = container.textContent ?? ''
    expect(text).not.toContain('gpt-6-luna')
    expect(text).not.toContain('tenant_default')
    expect(text).not.toContain('66,284')
    expect(text).not.toContain('66284')
    expect(text).not.toContain('4e741fdd')
  })

  it('keeps the Run details button when the user may view it', () => {
    renderWithProviders(
      <AgentRunCard attention={0} run={run} onOpenTrace={() => undefined} />,
    )
    expect(screen.getByRole('button', { name: 'Run details' })).toBeTruthy()
  })
})

// @vitest-environment jsdom
//
// A generic Agent step that is running shows what the agent is doing (the legacy tick/spinner list); without live data it keeps the old text;
// a finished result never shows the list. The summary card keeps its Processing / Pending states.
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentNodeTab from './AgentNodeTab'
import AgentSummaryCard from './AgentSummaryCard'
import { instanceRuns, versionSummary } from './fixtures'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunLive: vi.fn(),
  getAgentRunRecord: vi.fn(),
  getAgentVersionSummary: vi.fn(),
}))
vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const base = {
  activityId: 'act_qualify',
  instanceId: 'inst-1',
  nodeName: 'FTL Qualify',
  workflowId: 'wf-1',
}
const live = {
  runId: 'r1',
  startedAt: new Date().toISOString(),
  status: 'running',
  steps: [
    { kind: 'model_call', label: 'Thinking', ms: 3000 },
    { kind: 'current', label: "Searching catalog for 'door operator'" },
  ],
}

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view', 'edit'],
    tenantAllowed: true,
  })
  api.getAgentVersionSummary.mockResolvedValue(versionSummary('ftl-qualify'))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('a running generic Agent step on the ticket', () => {
  it('shows the live list while the ticket is on the node and the run is running', async () => {
    api.getAgentRunLive.mockResolvedValue(live)
    renderWithProviders(<AgentNodeTab {...base} nodeIsCurrent />)
    expect(
      await screen.findByText("Searching catalog for 'door operator'…"),
    ).toBeTruthy()
    expect(screen.getByText('Thinking')).toBeTruthy()
    expect(screen.getByText('FTL Qualify')).toBeTruthy()
    expect(api.getAgentRunLive).toHaveBeenCalledWith(
      'wf-1',
      'inst-1',
      'act_qualify',
    )
  })

  it('keeps the old "is starting" text when there is no live data (nothing running yet, or an older API)', async () => {
    api.getAgentRunLive.mockResolvedValue(null)
    renderWithProviders(<AgentNodeTab {...base} nodeIsCurrent />)
    await waitFor(() => expect(api.getAgentRunLive).toHaveBeenCalled())
    expect(screen.getByText(/FTL Qualify is starting/)).toBeTruthy()
    expect(screen.queryByTestId('agent-activity')).toBeNull()
  })

  it('asks for nothing when the ticket is not on the node and there is no run', async () => {
    renderWithProviders(<AgentNodeTab {...base} nodeIsCurrent={false} />)
    expect(await screen.findByText(/has not produced a result/)).toBeTruthy()
    expect(api.getAgentRunLive).not.toHaveBeenCalled()
  })

  it('a finished result shows the result and never asks for progress', async () => {
    renderWithProviders(
      <AgentNodeTab {...base} run={instanceRuns()[1]} nodeIsCurrent />,
    )
    expect(await screen.findByTestId('agent-node-tab')).toBeTruthy()
    expect(api.getAgentRunLive).not.toHaveBeenCalled()
    expect(screen.queryByTestId('agent-activity')).toBeNull()
  })
})

describe('the summary card', () => {
  it('shows Processing with the skeleton while the step runs and Pending before it', () => {
    const { container, rerender } = renderWithProviders(
      <AgentSummaryCard label='FTL Qualify' pending />,
    )
    expect(screen.getByText('Processing')).toBeTruthy()
    expect(container.querySelector('.animate-pulse')).toBeTruthy()
    rerender(<AgentSummaryCard label='FTL Qualify' />)
    expect(screen.getByText('Pending')).toBeTruthy()
    expect(container.querySelector('.animate-pulse')).toBeNull()
  })
})

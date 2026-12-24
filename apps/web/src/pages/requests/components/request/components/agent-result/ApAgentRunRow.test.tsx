// @vitest-environment jsdom
//
// The agent's run on the invoice screen: what it ended with, View run and Re-run.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import ApAgentRunRow from './ApAgentRunRow'
import { instanceRuns } from './fixtures'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunLive: vi.fn(async () => null),
  getAgentRunRecord: vi.fn(async () => ({ run: { id: 'x' } })),
  getInstanceAgentRuns: vi.fn(),
}))

vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const base = {
  activityId: 'act_qualify',
  instanceId: 'inst-1',
  nodeIsCurrent: false,
  nodeName: 'AP Invoice',
  workflowId: 'wf-1',
}

const runWith = (over: Record<string, unknown>) => {
  const run = instanceRuns()[1]
  return [
    {
      ...run,
      activityId: 'act_qualify',
      narrative: [{ kind: 'read', text: 'Read the invoice', tone: 'success' }],
      run: { ...run.run, ...over },
    },
  ]
}

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view', 'edit'],
    tenantAllowed: true,
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ApAgentRunRow', () => {
  it('shows a failed run with its error, View run and Re-run', async () => {
    api.getInstanceAgentRuns.mockResolvedValue(
      runWith({ error: 'The invoice could not be read.', status: 'failed' }),
    )
    renderWithProviders(<ApAgentRunRow {...base} />)

    expect(await screen.findByText('AP Invoice failed')).toBeTruthy()
    expect(screen.getByText('The invoice could not be read.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /View run/ })).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /Re-run/ }))
    // Re-run asks first: nothing is started by the click itself.
    expect(api.rerunAgent).not.toHaveBeenCalled()
  })

  it('offers no Re-run on a view-only request', async () => {
    api.getInstanceAgentRuns.mockResolvedValue(
      runWith({ status: 'succeeded', summary: 'Matched the PO.' }),
    )
    renderWithProviders(<ApAgentRunRow {...base} viewOnly />)

    expect(await screen.findByText('AP Invoice succeeded')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Re-run/ })).toBeNull()
    // A finished run's explanation is in AI Insights, not repeated here.
    expect(screen.queryByText('Matched the PO.')).toBeNull()
  })

  it('is not shown for a request that never used the agent', async () => {
    api.getInstanceAgentRuns.mockResolvedValue([])
    renderWithProviders(<ApAgentRunRow {...base} />)

    await waitFor(() => expect(api.getInstanceAgentRuns).toHaveBeenCalled())
    expect(screen.queryByTestId('ap-agent-run-row')).toBeNull()
  })

  it('offers Run while the request waits on the agent with no result', async () => {
    api.getInstanceAgentRuns.mockResolvedValue([])
    renderWithProviders(<ApAgentRunRow {...base} nodeIsCurrent />)

    expect(await screen.findByText('AP Invoice has no result yet')).toBeTruthy()
    expect(await screen.findByRole('button', { name: /^Run$/ })).toBeTruthy()
  })
})

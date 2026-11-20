// @vitest-environment jsdom
//
// Re-run runs in the background of the page: the dialog closes at once, the node's card and tab show "Re-running", the earlier result stays
// until the new one is there, failures are an inline banner (not only a toast), and a second start for the same node is refused.
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentNodeTab from './AgentNodeTab'
import AgentSummaryCard from './AgentSummaryCard'
import { instanceRuns, versionSummary } from './fixtures'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunLive: vi.fn(async () => null),
  getAgentRunRecord: vi.fn(async () => ({ run: { id: 'x' } })),
  getAgentVersionSummary: vi.fn(),
}))
const toast = vi.hoisted(() => vi.fn())

vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@/components/base/toast/showToast', () => ({ default: toast }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const run = instanceRuns()[1]
const base = {
  activityId: 'act_qualify',
  instanceId: 'inst-1',
  nodeIsCurrent: true,
  nodeName: 'Qualify',
  workflowId: 'wf-1',
}

let finish: (v: unknown) => void

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view', 'edit'],
    tenantAllowed: true,
  })
  api.getAgentVersionSummary.mockResolvedValue(versionSummary('ftl-qualify'))
  api.rerunAgent.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const startRerun = async () => {
  const button = await screen.findByRole('button', { name: 'Re-run' })
  await waitFor(() =>
    expect((button as HTMLButtonElement).disabled).toBe(false),
  )
  fireEvent.click(button)
  const dialog = await screen.findByRole('alertdialog')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Re-run' }))
}

describe('Re-run in the background', () => {
  it('closes the dialog at once, shows Re-running, keeps the earlier result and refuses a second start', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    await startRerun()

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(api.rerunAgent).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Re-running…')).toBeTruthy()
    expect(
      screen.getByText(
        /The earlier result stays below until the new one is ready/,
      ),
    ).toBeTruthy()
    const tab = screen.getByTestId('agent-node-tab')
    expect(tab.getAttribute('aria-busy')).toBe('true')
    // the earlier result is still on the page
    // A qualify agent's run is drawn with the legacy Qualify screen.
    expect(screen.getAllByText(/Matched Items/).length).toBeGreaterThan(0)
    // the button says Running and cannot be used again
    const running = screen.getByRole('button', { name: 'Running' })
    expect((running as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(running)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(api.rerunAgent).toHaveBeenCalledTimes(1)

    finish({
      data: { attempt: 2, moved: false, runId: 'r2', status: 'succeeded' },
      error: '',
    })
    await waitFor(() => expect(screen.queryByText('Re-running…')).toBeNull())
    expect(screen.getByTestId('agent-node-tab').getAttribute('aria-busy')).toBe(
      'false',
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'success' }),
    )
  })

  it('a failed new run is an inline banner with the error and the earlier result, and can be dismissed', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    await startRerun()
    finish({
      data: {
        attempt: 2,
        moved: false,
        run: { error: 'model_error: model call failed' },
        runId: 'r2',
        status: 'failed',
      },
      error: '',
    })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The re-run failed.')
    expect(alert.textContent).toContain('model_error: model call failed')
    expect(alert.textContent).toContain('The earlier result is shown below.')
    // A qualify agent's run is drawn with the legacy Qualify screen.
    expect(screen.getAllByText(/Matched Items/).length).toBeGreaterThan(0)
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error' }),
    )
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a request error (not a run) is also an inline banner', async () => {
    renderWithProviders(<AgentNodeTab {...base} run={run} />)
    await startRerun()
    finish({ data: null, error: 'The agents service is unavailable.' })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The agents service is unavailable.')
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error' }),
    )
  })

  it("the node's summary card shows Re-running while the tab's request runs, then goes back", async () => {
    renderWithProviders(
      <>
        <AgentSummaryCard
          activityId='act_qualify'
          instanceId='inst-1'
          label='Qualify'
          run={run}
        />
        <AgentNodeTab {...base} run={run} />
      </>,
    )
    expect(screen.queryByText('Re-running')).toBeNull()
    await startRerun()
    await waitFor(() => expect(screen.getByText('Re-running')).toBeTruthy())
    finish({
      data: { attempt: 2, moved: false, runId: 'r2', status: 'succeeded' },
      error: '',
    })
    await waitFor(() => expect(screen.queryByText('Re-running')).toBeNull())
  })

  it('a card of another node is not affected', async () => {
    renderWithProviders(
      <>
        <AgentSummaryCard
          activityId='act_other'
          instanceId='inst-1'
          label='Other'
          run={run}
        />
        <AgentNodeTab {...base} run={run} />
      </>,
    )
    await startRerun()
    await waitFor(() => expect(screen.getByText('Re-running…')).toBeTruthy())
    expect(screen.queryByText('Re-running')).toBeNull()
  })
})

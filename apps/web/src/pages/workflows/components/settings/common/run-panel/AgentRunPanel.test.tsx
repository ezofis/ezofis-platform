// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeRunView } from '@/api/v6/agentRunPanel'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentRunPanel from './AgentRunPanel'

const api = vi.hoisted(() => ({
  saveTestCase: vi.fn(),
  startRun: vi.fn(),
  getHistory: vi.fn(),
  getRun: vi.fn(),
  getTestSets: vi.fn(),
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentRunPanel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentRunPanel')>()),
  agentRunPanelApi: api,
}))
vi.mock('@/api/v6/agentBuilder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentBuilder')>()),
  agentBuilderApi: {
    uploadTestFiles: vi.fn(),
    listVersions: () =>
      Promise.resolve([
        { id: 'v3', number: 3, state: 'draft' },
        { id: 'v2', number: 2, state: 'published' },
      ]),
  },
}))
vi.mock('@/api/v6/agentRuns', () => ({
  getAgentVersionSummaryById: () => Promise.resolve(null),
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))
vi.mock('../../../../hooks/useAgentBuilder', () => ({
  useAgentBuilderStatus: () => ({
    data: { features: { testRun: true }, permissions: ['view', 'create'] },
  }),
}))
vi.mock('../../../agent/useAgentNode', () => ({
  default: () => ({ agent: { agentSlug: 'toy', inputs: {} } }),
}))
vi.mock('../../../../stores/useWorkflowStore', () => ({
  default: (sel: (s: { workflowId: string }) => unknown) =>
    sel({ workflowId: '11111111-1111-4111-8111-111111111111' }),
}))
vi.mock(
  '@/pages/requests/components/request/components/agent-result/AgentResultView',
  () => ({ default: () => <div data-testid='result-view' /> }),
)

const node = { data: {}, id: 'node1', position: { x: 0, y: 0 } } as Node

const running = normalizeRunView({
  run: { status: 'running' },
  trace: {
    narrative: [
      {
        kind: 'tool_call',
        seq: 1,
        text: 'Looked up travel in limits',
        tone: 'neutral',
      },
    ],
    steps: [
      { kind: 'tool_call', sentence: 'Looked up travel in limits', seq: 1 },
    ],
  },
})
const done = (restricted: boolean) =>
  normalizeRunView({
    ...(restricted ? { restricted: true } : {}),
    run: { output: { decision: 'approve' }, status: 'succeeded' },
    trace: {
      narrative: [
        {
          kind: 'tool_call',
          seq: 1,
          text: 'Looked up travel in limits',
          tone: 'neutral',
        },
        {
          kind: 'final',
          seq: null,
          text: 'The agent gave its answer',
          tone: 'success',
        },
      ],
      steps: [
        restricted
          ? {
              kind: 'tool_call',
              sentence: 'Looked up travel in limits',
              seq: 1,
            }
          : {
              kind: 'tool_call',
              request: { name: 'lookup' },
              sentence: 'Looked up travel in limits',
              seq: 1,
            },
      ],
    },
  })

beforeEach(() => {
  api.getHistory.mockResolvedValue([
    {
      id: 'r9',
      isTest: true,
      mine: true,
      outcome: 'qualify',
      startedAt: '2026-11-22T10:00:00Z',
      status: 'succeeded',
      version: 2,
      onTicket: false,
    },
  ])
  api.getTestSets.mockResolvedValue([
    { caseCount: 1, cases: [], id: 's1', name: 'Saved from the run panel' },
  ])
  api.startRun.mockResolvedValue({ runId: 'r1' })
  api.saveTestCase.mockResolvedValue({
    caseName: 'Quote 3 pallets',
    created: false,
    testSet: 'Saved from the run panel',
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const typeMessage = (text: string) =>
  fireEvent.change(screen.getByLabelText('Message'), {
    target: { value: text },
  })

// The versions load first; the button is enabled once there is something to run and a version to run it on.
const clickRun = async () => {
  await waitFor(() =>
    expect(screen.getByTestId('run-start').hasAttribute('disabled')).toBe(
      false,
    ),
  )
  fireEvent.click(screen.getByTestId('run-start'))
}

describe('AgentRunPanel', () => {
  it('says it is a test run, starts a typed message on the chosen version, and lists the history', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    expect(screen.getByTestId('test-run-notice').textContent).toContain(
      'Nothing is written to any ticket or form',
    )
    await screen.findByText('Finished')
    expect(screen.getByTestId('run-start').hasAttribute('disabled')).toBe(true)
    typeMessage('Quote 3 pallets')
    await waitFor(() =>
      expect(screen.getByTestId('run-start').hasAttribute('disabled')).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByTestId('run-start'))
    await waitFor(() => expect(api.startRun).toHaveBeenCalled())
    const body = api.startRun.mock.calls[0][0]
    expect(body).toMatchObject({
      agentSlug: 'toy',
      message: 'Quote 3 pallets',
      source: { blobPaths: [], kind: 'message' },
      versionId: 'v3', // the newest saved version is the default
    })
    await screen.findByTestId('run-status')
    expect(screen.getByTestId('run-status').textContent).toContain(
      'This test run',
    )
  })

  it('shows a collapsed, plain trace that opens on a click, and no technical detail for a normal user', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    typeMessage('hello')
    await clickRun()
    await screen.findByTestId('run-trace')
    expect(screen.queryByTestId('run-steps')).toBeNull() // collapsed by default
    expect(screen.getByTestId('trace-summary').textContent).toContain('2 steps')
    fireEvent.click(screen.getByText('What the agent did'))
    expect(screen.getByTestId('run-steps').textContent).toContain(
      'Looked up travel in limits',
    )
    expect(screen.queryByTestId('step-detail-toggle')).toBeNull()
    expect(screen.queryByTestId('run-technical')).toBeNull()
    expect(screen.queryByText(/token/i)).toBeNull()
  })

  it('offers raw detail on a step when the API sent it (administrators)', async () => {
    api.getRun.mockImplementation((_id: string, detail: string) =>
      Promise.resolve(detail === 'full' ? done(false) : done(false)),
    )
    renderWithProviders(<AgentRunPanel node={node} />)
    typeMessage('hello')
    await clickRun()
    await screen.findByTestId('run-trace')
    fireEvent.click(screen.getByText('What the agent did'))
    await waitFor(() =>
      expect(screen.getByTestId('step-detail-toggle')).toBeTruthy(),
    )
    fireEvent.click(screen.getByTestId('step-detail-toggle'))
    expect(screen.getByTestId('step-detail').textContent).toContain('lookup')
    expect(screen.getByTestId('step-detail').textContent).toContain(
      'administrators only',
    )
  })

  it('updates while the run is going, with a working line', async () => {
    api.getRun.mockResolvedValue(running)
    renderWithProviders(<AgentRunPanel node={node} />)
    typeMessage('hello')
    await clickRun()
    await screen.findByTestId('run-trace')
    fireEvent.click(screen.getByText('What the agent is doing'))
    expect(screen.getByTestId('trace-working')).toBeTruthy()
    expect(screen.queryByTestId('result-view')).toBeNull() // no result until the run finishes
  })

  it('saves the run as a test case with the edited expected answer', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    typeMessage('Quote 3 pallets')
    await clickRun()
    fireEvent.click(await screen.findByTestId('save-case-open'))
    const box = screen.getByLabelText(
      'Expected answer (JSON)',
    ) as HTMLTextAreaElement
    expect(JSON.parse(box.value)).toEqual({ decision: 'approve' })
    fireEvent.change(box, { target: { value: '{"decision":"reject"}' } })
    fireEvent.click(screen.getByTestId('save-case-submit'))
    await waitFor(() => expect(api.saveTestCase).toHaveBeenCalled())
    expect(api.saveTestCase.mock.calls[0][0]).toBe('toy')
    expect(api.saveTestCase.mock.calls[0][1]).toMatchObject({
      expected: { decision: 'reject' },
      inputs: { message: 'Quote 3 pallets' },
      name: 'Quote 3 pallets',
    })
    expect((await screen.findByTestId('case-saved')).textContent).toContain(
      'Saved from the run panel',
    )
  })

  it('does not let a broken expected answer be saved', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    typeMessage('x')
    await clickRun()
    fireEvent.click(await screen.findByTestId('save-case-open'))
    fireEvent.change(screen.getByLabelText('Expected answer (JSON)'), {
      target: { value: '{nope' },
    })
    expect(screen.getByTestId('expected-invalid')).toBeTruthy()
    expect(
      screen.getByTestId('save-case-submit').hasAttribute('disabled'),
    ).toBe(true)
  })

  it('starts a ticket run from a pasted address, with this node', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    fireEvent.click(screen.getByText('A real ticket'))
    const inst = '22222222-2222-4222-8222-222222222222'
    fireEvent.change(screen.getByLabelText('Ticket'), {
      target: {
        value: `https://x.example.com/requests?workflowId=11111111-1111-4111-8111-111111111111&processId=${inst}`,
      },
    })
    await clickRun()
    await waitFor(() => expect(api.startRun).toHaveBeenCalled())
    expect(api.startRun.mock.calls[0][0].source).toEqual({
      activityId: 'node1',
      instanceId: inst,
      kind: 'ticket_readonly',
      workflowId: '11111111-1111-4111-8111-111111111111',
    })
  })

  it('opens an earlier run from the history as a read-only record', async () => {
    api.getRun.mockResolvedValue(done(true))
    renderWithProviders(<AgentRunPanel node={node} />)
    const row = await screen.findByTestId('history-row')
    expect(row.textContent).toContain('You')
    expect(row.textContent).toContain('Test run')
    fireEvent.click(screen.getByText('View'))
    await screen.findByTestId('run-trace')
    expect(api.getRun).toHaveBeenCalledWith('r9')
    expect(screen.getByTestId('run-status').textContent).toContain(
      'An earlier run',
    )
    expect(screen.queryByTestId('save-case-open')).toBeNull() // no input is known for a past run
  })
})

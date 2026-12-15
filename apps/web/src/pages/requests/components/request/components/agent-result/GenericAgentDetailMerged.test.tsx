// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { envelope, instanceRuns, versionSummary } from './fixtures'
import GenericAgentDetail from './GenericAgentDetail'

const api = vi.hoisted(() => ({
  rerunAgent: vi.fn(),
  getAgentBuilderStatus: vi.fn(),
  getAgentRunRecord: vi.fn(async () => ({ run: { id: 'x' } })),
  getAgentVersionSummary: vi.fn(),
}))
vi.mock('@/api/v6/agentRuns', () => ({ ...api }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const [prepRun, qualifyRun] = instanceRuns()
const request = {
  activityId: 'act_qualify',
  workflowId: 'wf-1',
  workflowInstanceId: 'inst-1',
}
const merged = [{ block: { id: 'act_prep' }, run: prepRun, title: 'Documents' }]

beforeEach(() => {
  api.getAgentBuilderStatus.mockResolvedValue({
    enabled: true,
    permissions: ['view'],
    tenantAllowed: true,
  })
  api.getAgentVersionSummary.mockResolvedValue(versionSummary('ftl-qualify'))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Agent tab with a merged earlier node', () => {
  it('shows the host result and the merged node as a collapsed, keyboard-reachable section once the host has a result', async () => {
    renderWithProviders(
      <GenericAgentDetail
        agentBlock={{ id: 'act_qualify' }}
        merged={merged}
        requestData={request}
        run={qualifyRun}
        title='Qualifier'
      />,
    )
    const section = (await screen.findByTestId(
      'merged-agent-act_prep',
    )) as HTMLDetailsElement
    expect(section.open).toBe(false)
    expect(section.querySelector('summary')?.textContent).toContain('Documents')
    fireEvent.click(section.querySelector('summary') as HTMLElement)
    await waitFor(() => expect(section.open).toBe(true))
  })

  it('opens the merged section while the host has no result yet, and renders nothing extra without merged nodes', async () => {
    const { unmount } = renderWithProviders(
      <GenericAgentDetail
        agentBlock={{ id: 'act_qualify' }}
        merged={merged}
        requestData={request}
        title='Qualifier'
      />,
    )
    expect(
      (
        (await screen.findByTestId(
          'merged-agent-act_prep',
        )) as HTMLDetailsElement
      ).open,
    ).toBe(true)
    unmount()
    renderWithProviders(
      <GenericAgentDetail
        agentBlock={{ id: 'act_qualify' }}
        requestData={request}
        run={qualifyRun}
        title='Qualifier'
      />,
    )
    expect(screen.queryByTestId('merged-agent-act_prep')).toBeNull()
  })
})

// REQ-494 shape: the request waits at the host step ("Document Preparation"); the failed Summary agent is shown inside it (showWithNext).
describe('Retry on a failed agent shown inside the step the request waits at', () => {
  const failedMerged = [
    {
      block: { id: 'act_summary' },
      run: {
        ...prepRun,
        activityId: 'act_summary',
        run: envelope('ftl-qualify.failed'),
      },
      title: 'Summary',
    },
  ]
  const renderDetail = (activityId: string) =>
    renderWithProviders(
      <GenericAgentDetail
        agentBlock={{ id: 'act_qualify' }}
        merged={failedMerged}
        requestData={{ ...request, activityId }}
        run={qualifyRun}
        title='Document Preparation'
      />,
    )

  beforeEach(() => {
    api.getAgentBuilderStatus.mockResolvedValue({
      enabled: true,
      permissions: ['view', 'edit'],
      tenantAllowed: true,
    })
    api.rerunAgent.mockResolvedValue({
      data: { attempt: 2, moved: false, runId: 'r2', status: 'running' },
      error: '',
    })
  })

  it('offers Retry, and re-runs that agent without moving the request', async () => {
    renderDetail('act_qualify')
    const section = await screen.findByTestId('merged-agent-act_summary')
    fireEvent.click(section.querySelector('summary') as HTMLElement)
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() =>
      expect(api.rerunAgent).toHaveBeenCalledWith('wf-1', 'inst-1', {
        activityId: 'act_summary',
        confirmMove: false,
        excludeDocIds: [],
        newDocIds: [],
      }),
    )
  })

  it('does not offer Retry when the request is somewhere else', async () => {
    renderDetail('act_other')
    const section = await screen.findByTestId('merged-agent-act_summary')
    fireEvent.click(section.querySelector('summary') as HTMLElement)
    await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('does not offer Retry on a view-only request', async () => {
    renderWithProviders(
      <GenericAgentDetail
        agentBlock={{ id: 'act_qualify' }}
        merged={failedMerged}
        requestData={{ ...request, activityId: 'act_qualify' }}
        run={qualifyRun}
        title='Document Preparation'
        viewOnly
      />,
    )
    const section = await screen.findByTestId('merged-agent-act_summary')
    fireEvent.click(section.querySelector('summary') as HTMLElement)
    await waitFor(() => expect(api.getAgentBuilderStatus).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import GenericAgentDetail from './GenericAgentDetail'
import { instanceRuns, versionSummary } from './fixtures'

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

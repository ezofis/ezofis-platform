// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  api: { attach: vi.fn(), newWorkflow: vi.fn(), whereUsed: vi.fn() },
  goToTab: vi.fn(),
  status: 'live' as string,
  workflows: { getWorkflowById: vi.fn(), getWorkflows: vi.fn() },
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    ...p
  }: {
    children: React.ReactNode
    params: { workflowId: string }
  }) => (
    <a
      data-testid={(p as { 'data-testid'?: string })['data-testid']}
      data-workflow={params.workflowId}
      href='#'
    >
      {children}
    </a>
  ),
}))
// A native select stands in for the Mantine combobox.
vi.mock('@/components/base/inputs/InputSelect', () => ({
  default: ({
    disabled,
    label,
    options,
    value,
    onChange,
  }: {
    disabled?: boolean
    label: string
    options: { id: string; name: string }[]
    value: { id: string } | null
    onChange: (o: unknown) => void
  }) => (
    <select
      aria-label={label}
      disabled={disabled}
      value={value?.id ?? ''}
      onChange={(e) =>
        onChange(options.find((o) => o.id === e.target.value) ?? null)
      }
    >
      <option value=''>-</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  ),
}))
vi.mock('../detail/AgentDetailContext', () => ({
  useAgentDetail: () => ({
    agent: {
      name: 'Purchase triage',
      slug: 'purchase-triage',
      status: mocks.status,
    },
    goToTab: mocks.goToTab,
  }),
}))
vi.mock('@/api/v6/workflows', () => ({ workflowsApiV6: mocks.workflows }))
vi.mock('@/api/v6/agentUse', async (orig) => {
  const real = await orig<typeof import('@/api/v6/agentUse')>()
  return { ...real, agentUseApi: mocks.api }
})

import {
  normalizeAttach,
  normalizeNewWorkflow,
  normalizeWhereUsed,
  toUseError,
} from '@/api/v6/agentUse'
import UseItTab from './UseItTab'

const fx = (name: string) => loadContractFixture(`use/${name}`)
const httpError = (status: number, name: string) =>
  toUseError({ response: { data: fx(name), status } })

const WORKFLOW = {
  workflowJson: {
    blocks: [
      { id: 'start', type: 'START', settings: { label: 'Start' } },
      {
        id: 'act_intake',
        type: 'INTERNAL',
        settings: { label: 'Manager approval' },
      },
      { id: 'end', type: 'END', settings: { label: 'End' } },
    ],
  },
}

const renderTab = () => renderWithProviders(<UseItTab slug='purchase-triage' />)

const pickWorkflowAndStep = async () => {
  await waitFor(() =>
    expect(
      screen.getByRole('option', { name: 'Purchase requests' }),
    ).toBeTruthy(),
  )
  fireEvent.change(screen.getByLabelText('Workflow'), {
    target: { value: 'wf-1' },
  })
  await waitFor(() =>
    expect(
      screen.getByRole('option', { name: 'Manager approval' }),
    ).toBeTruthy(),
  )
  expect(screen.queryByRole('option', { name: 'End' })).toBeNull()
  fireEvent.change(screen.getByLabelText('After this step'), {
    target: { value: 'act_intake' },
  })
}

beforeEach(() => {
  mocks.status = 'live'
  mocks.api.whereUsed.mockResolvedValue(
    normalizeWhereUsed(fx('where-used.response.json')),
  )
  mocks.workflows.getWorkflows.mockResolvedValue({
    data: { items: [{ id: 'wf-1', name: 'Purchase requests' }] },
    error: '',
  })
  mocks.workflows.getWorkflowById.mockResolvedValue({
    data: WORKFLOW,
    error: '',
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('UseItTab', () => {
  it('lists where the agent is used, one row per workflow, with the scope', async () => {
    renderTab()
    const rows = await screen.findAllByTestId('use-where-used-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('Purchase requests')
    expect(rows[0].textContent).toContain('Published')
    expect(rows[1].textContent).toContain('Runs version 2')
    expect(rows[1].querySelector('[data-scope="own_copy"]')).toBeTruthy()
    expect(screen.getByTestId('use-edit-scope').textContent).toContain(
      'This workflow only',
    )
    expect(screen.queryByTestId('use-not-published')).toBeNull()
  })

  it('says when no workflow uses it yet', async () => {
    mocks.api.whereUsed.mockResolvedValue(
      normalizeWhereUsed({ count: 0, steps: [] }),
    )
    renderTab()
    expect(await screen.findByTestId('use-where-used-empty')).toBeTruthy()
  })

  it('hints to publish first for a draft-only agent', async () => {
    mocks.status = 'draft'
    renderTab()
    expect(await screen.findByTestId('use-not-published')).toBeTruthy()
  })

  it('starts a new workflow and links to the editor', async () => {
    mocks.api.newWorkflow.mockResolvedValue(
      normalizeNewWorkflow(fx('new-workflow.response.json')),
    )
    renderTab()
    fireEvent.change(screen.getByLabelText('Workflow name (optional)'), {
      target: { value: 'Purchase request triage' },
    })
    fireEvent.click(screen.getByTestId('use-new-submit'))
    const result = await screen.findByTestId('use-result')
    expect(mocks.api.newWorkflow).toHaveBeenCalledWith(
      'purchase-triage',
      'Purchase request triage',
    )
    expect(result.textContent).toContain(
      'Start → Purchase triage → Review → End',
    )
    expect(
      screen.getByTestId('use-open-editor').getAttribute('data-workflow'),
    ).toBe('5b0c1d2e-3f40-4a51-8b62-7c8d9e0f1a2b')
    // Where-used is read again after the change.
    await waitFor(() => expect(mocks.api.whereUsed).toHaveBeenCalledTimes(2))
  })

  it('shows the server sentence when the agent is not published', async () => {
    mocks.api.newWorkflow.mockRejectedValue(
      httpError(409, 'error.not_published.json'),
    )
    renderTab()
    fireEvent.click(screen.getByTestId('use-new-submit'))
    expect((await screen.findByTestId('use-new-error')).textContent).toMatch(
      /has no live version yet/,
    )
  })

  it('adds the agent after a step, choosing a way out when asked', async () => {
    mocks.api.attach
      .mockRejectedValueOnce(httpError(422, 'attach.error.choose_rule.json'))
      .mockResolvedValueOnce(normalizeAttach(fx('attach.response.json')))
    renderTab()
    await pickWorkflowAndStep()
    fireEvent.click(screen.getByTestId('use-attach-submit'))
    const choose = await screen.findByTestId('use-attach-rules')
    expect(choose.textContent).toContain('2 ways out')
    fireEvent.click(screen.getByTestId('use-attach-rule-r_approve'))
    await screen.findByTestId('use-result')
    expect(mocks.api.attach).toHaveBeenLastCalledWith('purchase-triage', {
      afterStepId: 'act_intake',
      ruleId: 'r_approve',
      workflowId: 'wf-1',
    })
    expect(screen.getByTestId('use-unmapped').textContent).toContain('amount')
  })

  it('asks before changing a published workflow and resends with confirmLive', async () => {
    mocks.api.attach
      .mockRejectedValueOnce(httpError(409, 'attach.error.live.json'))
      .mockResolvedValueOnce({
        ...normalizeAttach(fx('attach.response.json')),
        live: true,
      })
    renderTab()
    await pickWorkflowAndStep()
    fireEvent.click(screen.getByTestId('use-attach-submit'))
    expect(
      (await screen.findByTestId('use-attach-live')).textContent,
    ).toContain('is published')
    fireEvent.click(screen.getByTestId('use-attach-confirm-live'))
    expect((await screen.findByTestId('use-result')).textContent).toContain(
      'New requests run it now',
    )
    expect(mocks.api.attach).toHaveBeenLastCalledWith(
      'purchase-triage',
      expect.objectContaining({ confirmLive: true }),
    )
  })

  it('opens Try it from the tab', async () => {
    renderTab()
    fireEvent.click(screen.getByTestId('use-try-now'))
    expect(mocks.goToTab).toHaveBeenCalledWith('try')
    await screen.findAllByTestId('use-where-used-row')
  })
})

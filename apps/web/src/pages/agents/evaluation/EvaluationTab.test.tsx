// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadContractFixture } from '@/test-utils/contractFixtures'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  api: {
    addCase: vi.fn(),
    cancel: vi.fn(),
    createSet: vi.fn(),
    deleteCase: vi.fn(),
    deleteSet: vi.fn(),
    estimate: vi.fn(),
    get: vi.fn(),
    list: vi.fn(),
    listCases: vi.fn(),
    listSets: vi.fn(),
    readiness: vi.fn(),
    start: vi.fn(),
    updateCase: vi.fn(),
    updateSet: vi.fn(),
    why: vi.fn(),
  },
  history: vi.fn(),
  perms: ['view', 'create', 'edit'] as string[],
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
    params: { tab: string }
  }) => (
    <a
      data-tab={params.tab}
      data-testid={(p as { 'data-testid'?: string })['data-testid']}
      href='#'
    >
      {children}
    </a>
  ),
}))
vi.mock('../useAgentsModule', () => ({
  default: () => ({
    isLoading: false,
    visible: true,
    can: (a: string) => mocks.perms.includes(a),
  }),
}))
vi.mock('@/api/v6/agentDraft', () => ({
  agentDraftApi: { getHistory: mocks.history },
}))
vi.mock('@/api/v6/agentEvaluation', async (orig) => {
  const real = await orig<typeof import('@/api/v6/agentEvaluation')>()
  return { ...real, agentEvaluationApi: mocks.api }
})

import {
  EvalError,
  normalizeCase,
  normalizeEstimate,
  normalizeEvaluation,
  normalizeReadinessMeters,
  normalizeWhy,
} from '@/api/v6/agentEvaluation'
import EvaluationTab from './EvaluationTab'

const fx = (name: string) => loadContractFixture(`evaluation/${name}`)
const completed = () => normalizeEvaluation(fx('evaluation.get.completed.json'))
const SET = { caseCount: 1, description: '', id: 'set-1', name: 'Everyday' }
const CASE = normalizeCase((fx('case.get.json') as { case: unknown }).case)

const renderTab = () => renderWithProviders(<EvaluationTab slug='triage' />)

beforeEach(() => {
  mocks.perms = ['view', 'create', 'edit']
  mocks.api.readiness.mockResolvedValue(
    normalizeReadinessMeters(fx('readiness.blocked.json')),
  )
  mocks.api.list.mockResolvedValue([completed()])
  mocks.api.get.mockResolvedValue(completed())
  mocks.api.estimate.mockResolvedValue(
    normalizeEstimate(fx('estimate.response.user.json')),
  )
  mocks.api.listSets.mockResolvedValue([SET])
  mocks.api.listCases.mockResolvedValue([CASE])
  mocks.api.why.mockResolvedValue(normalizeWhy(fx('case.why.json')))
  mocks.history.mockResolvedValue([
    { id: 'v-live', live: true, number: 3, state: 'published' },
    { id: 'v-draft', live: false, number: 4, state: 'draft' },
  ])
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('EvaluationTab', () => {
  it('shows the gate, the meters with the thresholds and the results', async () => {
    renderTab()
    expect((await screen.findByTestId('eval-gate')).textContent).toBe(
      'Not ready to publish: 1 thing to fix.',
    )
    const correct = screen.getByTestId('eval-meter-correct')
    expect(correct.dataset.ok).toBe('false')
    expect(correct.textContent).toMatch(/83%/)
    expect(correct.textContent).toMatch(/90% needed/)
    expect(screen.getByTestId('eval-meter-cases').textContent).toMatch(
      /At least 5/,
    )
    const rows = await screen.findAllByTestId(/^eval-row-/)
    // the wrong case comes first
    expect(rows[0].dataset.result).toBe('different')
    expect(
      screen.getByTestId('eval-try-7a8b9c0d-1111-4222-8333-444455556666')
        .dataset.tab,
    ).toBe('try')
    expect(
      screen.queryByTestId('eval-try-9d3e51a0-3b0b-4c86-8f55-4a7d9b0a7c01'),
    ).toBeNull()
    expect((await screen.findByTestId('eval-estimate')).textContent).toMatch(
      /6 cases, about a minute/,
    )
  })

  it('opens "Why?" with the suggestion and a link to its tab', async () => {
    renderTab()
    const id = '7a8b9c0d-1111-4222-8333-444455556666'
    fireEvent.click(await screen.findByTestId(`eval-why-toggle-${id}`))
    expect((await screen.findByTestId(`eval-why-${id}`)).textContent).toMatch(
      /It answered approve where you expected reject/,
    )
    expect(mocks.api.why).toHaveBeenCalledWith(
      'triage',
      'c2f9a6e4-7d41-4e0a-9b52-6d1f7f3b2e10',
      id,
    )
    expect(screen.getByTestId('eval-suggestion-link').dataset.tab).toBe(
      'tables',
    )
  })

  it('runs every case on the draft, or on the published version', async () => {
    mocks.api.start.mockResolvedValue(
      normalizeEvaluation(fx('evaluation.start.response.json')),
    )
    mocks.api.get.mockResolvedValue(
      normalizeEvaluation(fx('evaluation.get.running.json')),
    )
    mocks.api.list.mockResolvedValue([])
    renderTab()
    await screen.findByTestId('eval-never-run')
    await act(async () => {
      fireEvent.click(await screen.findByTestId('eval-run-all'))
    })
    expect(mocks.api.start).toHaveBeenCalledWith('triage', {
      versionId: undefined,
      sets: undefined,
    })
    expect(await screen.findByTestId('eval-progress')).toBeTruthy()
    expect(screen.getByTestId('eval-state').dataset.state).toBe('running')
    cleanup()

    mocks.api.get.mockResolvedValue(completed())
    renderTab()
    await waitFor(() => expect(mocks.history).toHaveBeenCalled())
    fireEvent.click(await screen.findByText('Published version'))
    await waitFor(() =>
      expect(mocks.api.estimate).toHaveBeenCalledWith('triage', {
        versionId: 'v-live',
      }),
    )
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-run-all'))
    })
    expect(mocks.api.start).toHaveBeenLastCalledWith('triage', {
      versionId: 'v-live',
      sets: undefined,
    })
  })

  it('runs one set and shows a refusal in plain words', async () => {
    mocks.api.start.mockRejectedValue(
      new EvalError('cases_need_files', 422, 'These cases use sample files.', [
        'Scanned invoice',
      ]),
    )
    renderTab()
    await act(async () => {
      fireEvent.click(await screen.findByTestId('eval-run-set'))
    })
    expect(mocks.api.start).toHaveBeenCalledWith('triage', {
      versionId: undefined,
      sets: ['set-1'],
    })
    const error = await screen.findByTestId('eval-start-error')
    expect(error.textContent).toMatch(/These cases use sample files/)
    expect(error.textContent).toMatch(/Scanned invoice/)
  })

  it('adds, edits and deletes a case through the API', async () => {
    mocks.api.addCase.mockResolvedValue(CASE)
    mocks.api.updateCase.mockResolvedValue(CASE)
    mocks.api.deleteCase.mockResolvedValue(true)
    renderTab()
    fireEvent.click(await screen.findByTestId('eval-add-case'))
    const form = screen.getByTestId('eval-case-form')
    fireEvent.change(form.querySelectorAll('input')[0], {
      target: { value: 'Big order' },
    })
    fireEvent.change(screen.getAllByLabelText('Message')[0], {
      target: { value: 'Approve 40 desks.' },
    })
    fireEvent.change(screen.getByLabelText('Expected decision'), {
      target: { value: 'reject' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-case-save'))
    })
    expect(mocks.api.addCase).toHaveBeenCalledWith('set-1', {
      expected: { decision: 'reject' },
      important: false,
      inputs: { message: 'Approve 40 desks.' },
      name: 'Big order',
      notes: '',
    })

    fireEvent.click(await screen.findByTestId(`eval-case-edit-${CASE.id}`))
    fireEvent.change(screen.getByLabelText('Expected decision'), {
      target: { value: 'reject' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-case-save'))
    })
    expect(mocks.api.updateCase).toHaveBeenCalledWith(
      CASE.id,
      expect.objectContaining({
        expected: { decision: 'reject' },
        inputs: { fields: { amount: 450 }, message: CASE.inputs.message },
      }),
    )

    fireEvent.click(await screen.findByTestId(`eval-case-delete-${CASE.id}`))
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-case-delete-confirm'))
    })
    expect(mocks.api.deleteCase).toHaveBeenCalledWith(CASE.id)
  })

  it('shows view-only people the gate and the last run, not the cases', async () => {
    mocks.perms = ['view']
    renderTab()
    await screen.findByTestId('eval-meters')
    expect(await screen.findByTestId('eval-read-only')).toBeTruthy()
    expect(await screen.findByTestId('eval-state')).toBeTruthy()
    expect(screen.queryByTestId('eval-run-all')).toBeNull()
    expect(screen.queryByTestId('eval-cases')).toBeNull()
    expect(mocks.api.get).not.toHaveBeenCalled()
    expect(mocks.api.listSets).not.toHaveBeenCalled()
    expect(mocks.history).not.toHaveBeenCalled()
  })
})

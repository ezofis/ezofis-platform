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
    importCases: vi.fn(),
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
    search,
    ...p
  }: {
    children: React.ReactNode
    params: { tab: string }
    search?: { case?: string }
  }) => (
    <a
      data-case={search?.case}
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
  normalizeImport,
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
    // the failed case opens Try it filled with that case's input
    expect(
      screen.getByTestId('eval-try-7a8b9c0d-1111-4222-8333-444455556666')
        .dataset.case,
    ).toBe('7a8b9c0d-1111-4222-8333-444455556666')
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
    // The wait is shown as live activity, not only an empty bar.
    expect(screen.getByTestId('agent-activity')).toBeTruthy()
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

  it('runs one case, and says a partial run does not count for publishing', async () => {
    mocks.api.start.mockResolvedValue(
      normalizeEvaluation(fx('evaluation.start.response.json')),
    )
    renderTab()
    await act(async () => {
      fireEvent.click(await screen.findByTestId(`eval-case-run-${CASE.id}`))
    })
    expect(mocks.api.start).toHaveBeenCalledWith('triage', {
      cases: [CASE.id],
      versionId: undefined,
    })
    cleanup()

    mocks.api.get.mockResolvedValue({ ...completed(), partial: true })
    renderTab()
    expect((await screen.findByTestId('eval-partial')).textContent).toMatch(
      /does not count for publishing/,
    )
  })

  it('offers no case run for a case that uses files', async () => {
    mocks.api.listCases.mockResolvedValue([
      { ...CASE, inputs: { files: [{ name: 'a.pdf' }] } },
    ])
    renderTab()
    await screen.findByTestId(`eval-case-${CASE.id}`)
    expect(screen.queryByTestId(`eval-case-run-${CASE.id}`)).toBeNull()
  })

  it('imports cases: check with preview and row problems, then import', async () => {
    mocks.api.importCases.mockImplementation(
      (_set: string, body: { check: boolean }) =>
        Promise.resolve(
          body.check
            ? normalizeImport(fx('import.response.problems.json'))
            : {
                ...normalizeImport(fx('import.response.problems.json')),
                check: false,
                created: 1,
                preview: [],
              },
        ),
    )
    renderTab()
    fireEvent.click(await screen.findByTestId('eval-import-open'))
    const sample = screen.getByTestId('eval-import-sample-csv')
    expect(sample.getAttribute('download')).toBe('test-cases-sample.csv')
    expect(decodeURIComponent(sample.getAttribute('href') ?? '')).toMatch(
      /^data:text\/csv;charset=utf-8,name,message,expected/,
    )
    expect(
      screen.getByTestId('eval-import-sample-json').getAttribute('download'),
    ).toBe('test-cases-sample.json')
    expect(
      (screen.getByTestId('eval-import-check') as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.change(screen.getByLabelText('Or paste the cases'), {
      target: { value: 'name,message,expected\nSmall order,hi,approve\n' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-import-check'))
    })
    expect(mocks.api.importCases).toHaveBeenLastCalledWith('set-1', {
      check: true,
      content: 'name,message,expected\nSmall order,hi,approve\n',
      format: 'csv',
    })
    expect(
      (await screen.findByTestId('eval-import-counts')).textContent,
    ).toMatch(/1 cases will be added. 2 rows will be skipped./)
    expect(screen.getByTestId('eval-import-problem-2').textContent).toMatch(
      /Row 2: name must be/,
    )
    expect(screen.getByTestId('eval-import-row-1').textContent).toMatch(
      /Small order.*Expects: approve/,
    )
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-import-save'))
    })
    expect(mocks.api.importCases).toHaveBeenLastCalledWith(
      'set-1',
      expect.objectContaining({ check: false }),
    )
    expect((await screen.findByTestId('eval-import-done')).textContent).toMatch(
      /Added 1 test cases. Skipped 2 rows./,
    )
    // the case list is read again
    await waitFor(() => expect(mocks.api.listCases).toHaveBeenCalledTimes(2))
  })

  it('shows a refusal of the whole import in plain words', async () => {
    mocks.api.importCases.mockRejectedValue(
      new EvalError('invalid', 422, 'The text is not valid JSON.'),
    )
    renderTab()
    fireEvent.click(await screen.findByTestId('eval-import-open'))
    fireEvent.click(screen.getByText('JSON'))
    fireEvent.change(screen.getByLabelText('Or paste the cases'), {
      target: { value: '[' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('eval-import-check'))
    })
    expect(mocks.api.importCases).toHaveBeenLastCalledWith(
      'set-1',
      expect.objectContaining({ format: 'json' }),
    )
    expect((await screen.findByTestId('eval-import-error')).textContent).toBe(
      'The text is not valid JSON.',
    )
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

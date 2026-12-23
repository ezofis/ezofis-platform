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
    end: vi.fn(),
    read: vi.fn(),
    saveCase: vi.fn(),
    start: vi.fn(),
    turn: vi.fn(),
    uploadFiles: vi.fn(),
    getInputs: vi.fn(),
  },
  forms: vi.fn(),
  perms: ['view', 'create', 'edit'] as string[],
  search: {} as { case?: string },
  whereUsed: vi.fn(),
  getCase: vi.fn(),
}))

vi.mock('@/api/form/queries', () => ({
  getPublishedFormsByType: () => ({
    queryFn: mocks.forms,
    queryKey: ['forms'],
  }),
}))
vi.mock('@/api/form/form', () => ({
  default: { getFormDataById: vi.fn(async () => ({ data: {} })) },
}))
vi.mock('@/api/v6/agentUse', () => ({
  agentUseApi: { whereUsed: mocks.whereUsed },
  agentUseKeys: { whereUsed: (slug: string) => ['where-used', slug] },
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentRuns', () => ({}))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    ...p
  }: {
    children: React.ReactNode
    params: unknown
  }) => (
    <a data-testid={(p as { 'data-testid'?: string })['data-testid']} href='#'>
      {children}
    </a>
  ),
  useSearch: () => mocks.search,
}))
vi.mock('@/api/v6/agentEvaluation', async (orig) => {
  const real = await orig<typeof import('@/api/v6/agentEvaluation')>()
  return { ...real, agentEvaluationApi: { getCase: mocks.getCase } }
})
vi.mock('../useAgentsModule', () => ({
  default: () => ({
    isLoading: false,
    visible: true,
    can: (a: string) => mocks.perms.includes(a),
  }),
}))
vi.mock('@/api/v6/agentTry', async (orig) => {
  const real = await orig<typeof import('@/api/v6/agentTry')>()
  return { ...real, agentTryApi: mocks.api }
})

import { normalizeCase } from '@/api/v6/agentEvaluation'
import { normalizeTryAnswer, type TryAnswer, TryError } from '@/api/v6/agentTry'
import { validateAgentTabSearch } from './tryCaseSearch'
import TryItTab from './TryItTab'

/** The contract answer, changed per test. */
const answer = (change: Partial<TryAnswer> = {}): TryAnswer => ({
  ...normalizeTryAnswer(loadContractFixture('evaluation/try.response.json')),
  ...change,
})

const renderTab = () => renderWithProviders(<TryItTab slug='purchase-triage' />)

const typeMessage = (text: string) =>
  fireEvent.change(screen.getByLabelText('Message'), {
    target: { value: text },
  })

const run = async () => {
  await act(async () => {
    fireEvent.click(screen.getByTestId('try-run'))
  })
}

beforeEach(() => {
  mocks.perms = ['view', 'create', 'edit']
  mocks.search = {}
  mocks.api.getInputs.mockResolvedValue({
    acceptsFiles: false,
    fields: ['amount'],
  })
  mocks.api.end.mockResolvedValue(true)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const CASE_ID = '9d3e51a0-3b0b-4c86-8f55-4a7d9b0a7c01'

describe('TryItTab filled from a test case (?case=)', () => {
  it('fills the message and fields from the case, once', async () => {
    mocks.search = { case: CASE_ID }
    const c = normalizeCase(
      (loadContractFixture('evaluation/case.get.json') as { case: unknown })
        .case,
    )
    mocks.getCase.mockResolvedValue({
      ...c,
      inputs: { ...c.inputs, fields: { amount: 450, cost_centre: 'CC-7' } },
    })
    mocks.api.start.mockResolvedValue(answer())
    renderTab()
    expect((await screen.findByTestId('try-from-case')).textContent).toMatch(
      /Filled in from the test case "Small office order"/,
    )
    expect(mocks.getCase).toHaveBeenCalledWith(CASE_ID)
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toBe('Please approve 3 office chairs for 450 EUR.')
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe(
      '450',
    )
    // a field the agent's input list does not name still shows
    expect(
      (screen.getByLabelText('Cost centre') as HTMLInputElement).value,
    ).toBe('CC-7')
    // the person can change it; it is not filled again
    typeMessage('Changed.')
    await run()
    expect(mocks.api.start).toHaveBeenCalledWith(
      'purchase-triage',
      expect.objectContaining({
        fields: { amount: 450, cost_centre: 'CC-7' },
        message: 'Changed.',
      }),
      'draft',
    )
    expect(
      (screen.getByLabelText('Message') as HTMLTextAreaElement).value,
    ).toBe('Changed.')
  })

  it('says when a case uses files, and when it cannot be loaded', async () => {
    mocks.search = { case: CASE_ID }
    mocks.getCase.mockResolvedValue({
      ...normalizeCase({ id: CASE_ID, name: 'Scanned' }),
      inputs: { files: [{ name: 'a.pdf' }], message: 'See file' },
    })
    renderTab()
    expect((await screen.findByTestId('try-from-case')).textContent).toMatch(
      /uses sample files/,
    )
    cleanup()

    mocks.getCase.mockRejectedValue(new Error('404'))
    renderTab()
    expect(await screen.findByTestId('try-case-error')).toBeTruthy()
  })

  it('does not read the case without permission to edit', async () => {
    mocks.search = { case: CASE_ID }
    mocks.perms = ['view', 'create']
    renderTab()
    await screen.findByTestId('try-read-only')
    expect(mocks.getCase).not.toHaveBeenCalled()
  })
})

describe('validateAgentTabSearch', () => {
  it('keeps a case id and drops anything else', () => {
    expect(validateAgentTabSearch({ case: CASE_ID })).toEqual({ case: CASE_ID })
    expect(validateAgentTabSearch({ case: 'x' })).toEqual({})
    expect(validateAgentTabSearch({ case: 5, other: 'y' })).toEqual({})
  })
})

describe('TryItTab', () => {
  it('keeps the panels inside the window and scrolls the answer in its own box', () => {
    renderTab()
    const grid = screen.getByTestId('try-it-tab').firstElementChild
    expect(grid?.className).toMatch(
      /lg:h-\[max\(26rem,calc\(100dvh-14rem\)\)\]/,
    )
    const answer = screen.getByLabelText('Answer')
    expect(answer.className).toContain('min-h-0')
    expect(answer.querySelector('.overflow-y-auto')).not.toBeNull()
  })

  it('runs the draft and shows the label, answer and checks', async () => {
    mocks.api.start.mockResolvedValue(answer())
    renderTab()
    expect(screen.getByTestId('try-banner').textContent).toMatch(/draft only/)
    // No box per field: the person types everything in the message box, which says what the agent looks for.
    expect(screen.queryByLabelText('Amount')).toBeNull()
    await waitFor(() =>
      expect(
        screen.getByLabelText('Message').getAttribute('placeholder'),
      ).toMatch(/The agent looks for: amount/),
    )
    typeMessage('Please approve 3 office chairs, 450 in total.')
    await run()
    expect(mocks.api.start).toHaveBeenCalledWith(
      'purchase-triage',
      expect.objectContaining({
        message: 'Please approve 3 office chairs, 450 in total.',
      }),
      'draft',
    )
    expect(screen.getByTestId('try-banner').textContent).toBe(
      answer().ran.label,
    )
    expect(screen.getByTestId('try-summary').textContent).toBe(answer().summary)
    expect(screen.getAllByTestId('try-check-ok')).toHaveLength(1)
    expect(screen.getByText('Within the limit.')).toBeTruthy()
    expect(screen.getByTestId('try-run-all')).toBeTruthy()
  })

  it('shows failed checks and keeps cost and time for admins only', async () => {
    mocks.api.start.mockResolvedValue(
      answer({
        admin: undefined,
        checks: [
          { ok: false, severity: 'error', text: 'The amount is too high.' },
        ],
      }),
    )
    renderTab()
    typeMessage('A big order.')
    await run()
    expect(screen.getByTestId('try-check-failed').textContent).toMatch(
      /The amount is too high/,
    )
    expect(screen.queryByTestId('try-admin')).toBeNull()

    mocks.api.start.mockResolvedValue(answer())
    await run()
    expect(screen.getByTestId('try-admin').textContent).toMatch(
      /Done in 4.2 seconds/,
    )
  })

  it('follows up in the conversation when the agent allows it', async () => {
    mocks.api.start.mockResolvedValue(answer())
    mocks.api.turn.mockResolvedValue(
      answer({ summary: 'The agent answered: needs review.', turn: 2 }),
    )
    renderTab()
    typeMessage('First question.')
    await run()
    fireEvent.click(screen.getByText('Conversation'))
    expect(screen.getByTestId('try-conversation').textContent).toMatch(
      /First question\./,
    )
    fireEvent.change(screen.getByLabelText('Follow up'), {
      target: { value: 'And what if it is 5 chairs?' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('try-follow-up'))
    })
    expect(mocks.api.turn).toHaveBeenCalledWith(
      'purchase-triage',
      answer().session,
      expect.objectContaining({ message: 'And what if it is 5 chairs?' }),
    )
    expect(screen.getByTestId('try-conversation').textContent).toMatch(
      /needs review/,
    )
  })

  it('hides follow-up when the agent does not take one', async () => {
    mocks.api.start.mockResolvedValue(answer({ followUpAllowed: false }))
    renderTab()
    typeMessage('Hello.')
    await run()
    fireEvent.click(screen.getByText('Conversation'))
    expect(screen.queryByTestId('try-follow-up')).toBeNull()
  })

  it('offers the published version when there is no draft', async () => {
    mocks.api.start.mockRejectedValueOnce(new TryError('no_draft', 409))
    mocks.api.start.mockResolvedValueOnce(
      answer({
        ran: {
          label: 'Running the published version (3), live.',
          target: 'published',
          version: { id: 'v3', number: 3, state: 'published' },
        },
      }),
    )
    renderTab()
    typeMessage('Hello.')
    await run()
    expect(screen.getByTestId('try-error-no_draft')).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByTestId('try-published'))
    })
    expect(mocks.api.start).toHaveBeenLastCalledWith(
      'purchase-triage',
      expect.anything(),
      'published',
    )
    expect(screen.getByTestId('try-banner').textContent).toMatch(/published/)
  })

  it('explains an ended session and starts a new one', async () => {
    mocks.api.start.mockResolvedValue(answer())
    mocks.api.turn.mockRejectedValue(new TryError('session_expired', 404))
    renderTab()
    typeMessage('Hello.')
    await run()
    fireEvent.click(screen.getByText('Conversation'))
    fireEvent.change(screen.getByLabelText('Follow up'), {
      target: { value: 'Still there?' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('try-follow-up'))
    })
    expect(screen.getByTestId('try-error-session_expired').textContent).toMatch(
      /This test session ended/,
    )
    await act(async () => {
      fireEvent.click(screen.getByTestId('try-restart'))
    })
    expect(mocks.api.start).toHaveBeenCalledTimes(2)
  })

  it('says when there were too many tries', async () => {
    mocks.api.start.mockRejectedValue(new TryError('too_many_tries', 429))
    renderTab()
    typeMessage('Hello.')
    await run()
    expect(screen.getByTestId('try-error-too_many_tries').textContent).toMatch(
      /Wait a minute/,
    )
  })

  it('saves the turn as a test case with the edited expected answer', async () => {
    mocks.api.start.mockResolvedValue(answer())
    mocks.api.saveCase.mockResolvedValue({
      caseId: 'c1',
      caseName: 'Three chairs',
      testSet: { created: true, id: 's1', name: 'Saved from Try it' },
    })
    renderTab()
    typeMessage('Three chairs')
    await run()
    fireEvent.click(screen.getByTestId('try-save-open'))
    fireEvent.change(screen.getByLabelText('Expected answer'), {
      target: { value: '{"decision": "reject"}' },
    })
    await act(async () => {
      fireEvent.click(screen.getByTestId('try-save-submit'))
    })
    await waitFor(() => screen.getByTestId('try-case-saved'))
    expect(mocks.api.saveCase).toHaveBeenCalledWith(
      'purchase-triage',
      answer().session,
      expect.objectContaining({
        expected: { decision: 'reject' },
        name: 'Three chairs',
        turn: 1,
      }),
    )
  })

  it('is read-only without edit permission', async () => {
    mocks.perms = ['view', 'create']
    renderTab()
    expect(screen.getByTestId('try-read-only')).toBeTruthy()
    expect((screen.getByTestId('try-run') as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('ends the session when the tab closes', async () => {
    mocks.api.start.mockResolvedValue(answer())
    const view = renderTab()
    typeMessage('Hello.')
    await run()
    view.unmount()
    expect(mocks.api.end).toHaveBeenCalledWith(
      'purchase-triage',
      answer().session,
    )
  })

  it('reads a slow run until it ends', async () => {
    vi.useFakeTimers()
    try {
      mocks.api.start.mockResolvedValue(
        answer({ output: null, status: 'running' }),
      )
      mocks.api.read
        .mockResolvedValueOnce(
          answer({
            output: null,
            status: 'running',
            steps: ['Looked up the order'],
          }),
        )
        .mockResolvedValue(answer({ summary: 'Finished now.' }))
      renderTab()
      typeMessage('Hello.')
      await run()
      expect(screen.getByTestId('try-working')).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(screen.getByTestId('try-progress').textContent).toContain(
        'Looked up the order',
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000)
      })
      expect(mocks.api.read).toHaveBeenCalledWith(
        'purchase-triage',
        answer().session,
      )
      expect(screen.getByTestId('try-summary').textContent).toBe(
        'Finished now.',
      )
      expect(screen.queryByTestId('try-working')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fills the form of the workflow that already uses a chat agent', async () => {
    mocks.api.getInputs.mockResolvedValue({
      acceptsFiles: false,
      chat: true,
      fields: [],
    })
    mocks.forms.mockResolvedValue([
      { formId: 'f1', name: 'Leave' },
      { formId: 'f2', name: 'Purchase request' },
    ])
    mocks.whereUsed.mockResolvedValue({
      steps: [
        {
          formId: 'f2',
          stepId: 'chat-form',
          workflowLive: true,
          workflowName: 'Purchases',
        },
      ],
    })
    renderTab()
    await waitFor(() =>
      expect(screen.getByTestId('try-form-hint').textContent).toContain(
        'Purchases',
      ),
    )
    expect(document.body.textContent).toContain('Purchase request')
  })
})

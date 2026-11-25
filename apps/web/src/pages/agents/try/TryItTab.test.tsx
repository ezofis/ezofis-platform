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
    saveCase: vi.fn(),
    start: vi.fn(),
    turn: vi.fn(),
    uploadFiles: vi.fn(),
    getInputs: vi.fn(),
  },
  perms: ['view', 'create', 'edit'] as string[],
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
}))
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

import { normalizeTryAnswer, type TryAnswer, TryError } from '@/api/v6/agentTry'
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

describe('TryItTab', () => {
  it('runs the draft and shows the label, answer and checks', async () => {
    mocks.api.start.mockResolvedValue(answer())
    renderTab()
    expect(screen.getByTestId('try-banner').textContent).toMatch(/draft only/)
    const amount = await screen.findByLabelText('Amount')
    typeMessage('Please approve 3 office chairs.')
    fireEvent.change(amount, { target: { value: '450' } })
    await run()
    expect(mocks.api.start).toHaveBeenCalledWith(
      'purchase-triage',
      expect.objectContaining({
        fields: { amount: 450 },
        message: 'Please approve 3 office chairs.',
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
})

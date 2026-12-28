// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  draft: vi.fn(),
  navigate: vi.fn(),
  one: vi.fn(),
  overview: vi.fn(),
  readiness: vi.fn(),
  can: (_: string): boolean => true,
}))

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => mocks.navigate,
  useSearch: () => ({}),
}))
vi.mock('../useAgentsModule', () => ({
  default: () => ({ can: mocks.can, isLoading: false, visible: true }),
}))
vi.mock('@/api/v6/agentLifecycle', () => ({
  getAgentOne: mocks.one,
  getAgentsOverview: mocks.overview,
}))
vi.mock('@/api/v6/agentReadiness', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPublishReadiness: mocks.readiness,
}))
vi.mock('@/api/v6/agentDraft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/v6/agentDraft')>()
  return {
    ...real,
    agentDraftApi: {
      ...real.agentDraftApi,
      getDraft: mocks.draft,
      getHistory: async () => [],
    },
  }
})
// The tab bodies are tested where they live; here only the shell matters.
vi.mock('./overview/OverviewTab', () => ({
  default: () => <p>overview body</p>,
}))
vi.mock('./editor-tabs/InstructionsTab', () => ({
  default: () => <p>instructions body</p>,
}))

import { normalizeReadiness } from '@/api/v6/agentReadiness'
import AgentDetailPage from './AgentDetailPage'

const row = {
  name: 'Purchase triage',
  needsAttention: false,
  purpose: 'Sorts purchase requests.',
  slug: 'triage',
  status: 'live_changes_waiting' as const,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.can = () => true
  mocks.overview.mockResolvedValue([row])
  mocks.one.mockResolvedValue(null)
  mocks.readiness.mockResolvedValue(
    normalizeReadiness({ headline: 'Ready to publish.', state: 'passing' }),
  )
  mocks.draft.mockResolvedValue({
    etag: 'v5-x',
    gated: true,
    headVersion: 5,
    instructions: 'Be brief.',
    knowledge: [],
    liveVersion: 4,
    pendingDraft: true,
    rules: [],
    skills: [],
    slug: 'triage',
    tables: [],
    usedBy: { count: 2, items: [] },
    writable: ['instructions'],
  })
})
afterEach(cleanup)

describe('AgentDetailPage', () => {
  it('shows name, status, version and the gate bar, then the tab', async () => {
    renderWithProviders(<AgentDetailPage slug='triage' tab='instructions' />)
    expect(await screen.findByText('Purchase triage')).toBeTruthy()
    expect(screen.getByText('Unpublished changes')).toBeTruthy()
    expect(await screen.findByText('v5 draft')).toBeTruthy()
    expect(await screen.findByText('Ready to publish.')).toBeTruthy()
    expect(screen.getByText('instructions body')).toBeTruthy()
  })

  it('view-only people get a panel instead of the draft text, and no draft read', async () => {
    mocks.can = (a: string) => a === 'view'
    renderWithProviders(<AgentDetailPage slug='triage' tab='instructions' />)
    expect(
      await screen.findByText(/You can see the results, not the text/),
    ).toBeTruthy()
    expect(screen.queryByText('instructions body')).toBeNull()
    expect(mocks.draft).not.toHaveBeenCalled()
  })

  it('an agent released by EZOFIS opens like any other: its text shows, no Managed badge', async () => {
    mocks.overview.mockResolvedValue([
      { ...row, managed: true, status: 'live' },
    ])
    renderWithProviders(<AgentDetailPage slug='triage' tab='instructions' />)
    expect(await screen.findByText('instructions body')).toBeTruthy()
    expect(screen.queryByText('Managed by EZOFIS')).toBeNull()
    expect(screen.queryByText('View only')).toBeNull()
    await waitFor(() => expect(mocks.draft).toHaveBeenCalled())
  })

  it('an unknown tab goes to the overview', async () => {
    renderWithProviders(<AgentDetailPage slug='triage' tab='nope' />)
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { slug: 'triage', tab: 'overview' },
          replace: true,
        }),
      ),
    )
  })

  it('says so when the agent does not exist', async () => {
    mocks.overview.mockResolvedValue([])
    renderWithProviders(<AgentDetailPage slug='triage' tab='overview' />)
    expect(
      await screen.findByText('This agent could not be found'),
    ).toBeTruthy()
    expect(mocks.one).toHaveBeenCalledWith('triage')
  })

  it("opens a workflow's own copy, which the list hides, and labels it", async () => {
    mocks.overview.mockResolvedValue([])
    mocks.one.mockResolvedValue({
      ...row,
      name: 'Purchase triage (this workflow)',
      status: 'live',
    })
    renderWithProviders(<AgentDetailPage slug='triage' tab='overview' />)
    expect(
      await screen.findByText('Purchase triage (this workflow)'),
    ).toBeTruthy()
    expect(screen.getByTestId('agent-workflow-copy')).toBeTruthy()
    expect(screen.queryByText('This agent could not be found')).toBeNull()
  })

  it('does not ask again for an agent that is in the list', async () => {
    renderWithProviders(<AgentDetailPage slug='triage' tab='overview' />)
    expect(await screen.findByText('Purchase triage')).toBeTruthy()
    expect(mocks.one).not.toHaveBeenCalled()
    expect(screen.queryByTestId('agent-workflow-copy')).toBeNull()
  })
})

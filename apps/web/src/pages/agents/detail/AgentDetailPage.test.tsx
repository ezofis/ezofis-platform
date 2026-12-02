// @vitest-environment jsdom
import { cleanup, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  draft: vi.fn(),
  navigate: vi.fn(),
  overview: vi.fn(),
  readiness: vi.fn(),
  can: (_: string): boolean => true,
}))

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => mocks.navigate,
}))
vi.mock('../useAgentsModule', () => ({
  default: () => ({ can: mocks.can, isLoading: false, visible: true }),
}))
vi.mock('@/api/v6/agentLifecycle', () => ({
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
  it('shows name, status, version, "Used by" and the gate bar, then the tab', async () => {
    renderWithProviders(<AgentDetailPage slug='triage' tab='instructions' />)
    expect(await screen.findByText('Purchase triage')).toBeTruthy()
    expect(screen.getByText('Live · changes not published')).toBeTruthy()
    expect(await screen.findByText('Version 5 (draft)')).toBeTruthy()
    expect(screen.getByTestId('agent-used-by-count').textContent).toBe(
      'Used by 2 workflows',
    )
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

  it('an agent released by EZOFIS is read-only: badge, no draft read, a panel instead of its text', async () => {
    mocks.overview.mockResolvedValue([
      { ...row, managed: true, status: 'live' },
    ])
    renderWithProviders(<AgentDetailPage slug='triage' tab='instructions' />)
    expect(await screen.findAllByText('Managed by EZOFIS')).toHaveLength(2)
    expect(
      screen.getByText(/EZOFIS provides and updates this agent/),
    ).toBeTruthy()
    expect(screen.queryByText('instructions body')).toBeNull()
    expect(screen.queryByText('View only')).toBeNull()
    expect(mocks.draft).not.toHaveBeenCalled()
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
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  module: {
    isLoading: false,
    visible: true,
    can: (_: string) => true,
  } as { isLoading: boolean; visible: boolean; can: (a: string) => boolean },
  overview: vi.fn(),
}))

// Icons load over the network after the test ends; the repo mocks them in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@/pages/settings/hooks/useSettingsOriginBreadcrumbs', () => ({
  default: () => undefined,
}))
vi.mock('../useAgentsModule', () => ({ default: () => mocks.module }))
vi.mock('@/api/v6/agentLifecycle', () => ({
  getAgentsOverview: mocks.overview,
}))

import type { AgentOverviewItem } from '@/api/v6/agentLifecycle'
import { dismissKey, rememberGuideDismissed } from '../guide/guideModel'
import useAgentGuide from '../guide/useAgentGuide'
import AgentsListPage from './AgentsListPage'

const renderPage = () => renderWithProviders(<AgentsListPage />)

afterEach(cleanup)

const sample: AgentOverviewItem[] = [
  {
    name: 'Quote estimator',
    needsAttention: false,
    purpose: 'Drafts quotes.',
    reviewRate: 6,
    slug: 'q',
    status: 'live',
  },
  {
    name: 'Triage',
    needsAttention: true,
    purpose: 'Sorts requests.',
    slug: 't',
    status: 'live_changes_waiting',
  },
  {
    name: 'Old invoice reader',
    needsAttention: false,
    purpose: 'Retired.',
    slug: 'o',
    status: 'archived',
  },
]

describe('AgentsListPage', () => {
  beforeEach(() => {
    mocks.module = {
      isLoading: false,
      visible: true as boolean,
      can: () => true,
    }
    mocks.overview.mockReset()
    localStorage.clear()
    useAgentGuide.setState({ open: false, slug: null, step: 0 })
  })
  it('shows rows with plain status text', async () => {
    mocks.overview.mockResolvedValue(sample)
    renderPage()
    expect(await screen.findByText('Quote estimator')).toBeTruthy()
    expect(screen.getByText('Needs attention')).toBeTruthy()
    expect(screen.queryByText('Old invoice reader')).toBeNull()
  })
  it('shows the empty state', async () => {
    mocks.overview.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('No agents yet')).toBeTruthy()
  })
  it('shows a plain error with Try again', async () => {
    mocks.overview.mockRejectedValue(new Error('x'))
    renderPage()
    expect(
      await screen.findByText(/We could not load your agents/),
    ).toBeTruthy()
    expect(screen.getByText('Try again')).toBeTruthy()
  })
  it('explains when the module is off', () => {
    mocks.module = {
      isLoading: false,
      visible: false as boolean,
      can: () => false,
    }
    renderPage()
    expect(
      screen.getByText('Agents are not enabled for your account'),
    ).toBeTruthy()
  })
  it('marks view-only users', async () => {
    mocks.module = {
      isLoading: false,
      visible: true as boolean,
      can: () => false,
    }
    mocks.overview.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('View only')).toBeTruthy()
  })
  it('opens the guide for a first-time person on the empty list', async () => {
    mocks.overview.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('No agents yet')).toBeTruthy()
    await waitFor(() => expect(useAgentGuide.getState().open).toBe(true))
  })
  it('does not open the guide again after "Don\'t show again", but the button still does', async () => {
    rememberGuideDismissed(dismissKey(null, null), true)
    mocks.overview.mockResolvedValue([])
    renderPage()
    expect(
      await screen.findByText('Guide me through my first agent'),
    ).toBeTruthy()
    expect(useAgentGuide.getState().open).toBe(false)
    fireEvent.click(screen.getByText('Guide me through my first agent'))
    expect(useAgentGuide.getState().open).toBe(true)
  })
  it('never opens the guide for someone who cannot create agents', async () => {
    mocks.module = {
      isLoading: false,
      visible: true as boolean,
      can: () => false,
    }
    mocks.overview.mockResolvedValue([])
    renderPage()
    expect(await screen.findByText('View only')).toBeTruthy()
    expect(useAgentGuide.getState().open).toBe(false)
    expect(screen.queryByText('Guide me through my first agent')).toBeNull()
  })
})

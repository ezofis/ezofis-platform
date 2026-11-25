// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  pathname: '/agents',
}))

// Icons load over the network after the test ends; mock them so nothing leaks.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ location: { pathname: mocks.pathname } }),
}))

import authUserStore from '@/stores/authUserStore'
import AgentGuide from './AgentGuide'
import { dismissKey, isGuideDismissed } from './guideModel'
import useAgentGuide from './useAgentGuide'

const reset = () => useAgentGuide.setState({ open: false, slug: null, step: 0 })

describe('AgentGuide', () => {
  beforeEach(() => {
    mocks.navigate.mockReset()
    mocks.pathname = '/agents'
    localStorage.clear()
    reset()
  })
  afterEach(() => {
    cleanup()
    reset()
  })

  it('shows nothing until it is started', () => {
    renderWithProviders(<AgentGuide />)
    expect(screen.queryByTestId('agent-guide')).toBeNull()
  })

  it('sends the person to the templates first and cannot go on without an agent', () => {
    act(() => useAgentGuide.getState().start())
    renderWithProviders(<AgentGuide />)
    expect(screen.getByText('Step 1 of 5')).toBeTruthy()
    fireEvent.click(screen.getByText('Open the templates'))
    expect(mocks.navigate).toHaveBeenCalledWith({
      params: { mode: 'template' },
      to: '/agents/new/$mode',
    })
  })

  it('follows the agent made from the template and opens its real tabs', () => {
    act(() => useAgentGuide.getState().start())
    mocks.pathname = '/agents/purchase-triage/overview'
    renderWithProviders(<AgentGuide />)
    expect(useAgentGuide.getState().slug).toBe('purchase-triage')
    expect(screen.getByText('Tell it what to do')).toBeTruthy()
    fireEvent.click(screen.getByText('Open Instructions'))
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      params: { slug: 'purchase-triage', tab: 'instructions' },
      to: '/agents/$slug/$tab',
    })
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Next'))
    expect(screen.getByText('Check it and publish')).toBeTruthy()
    fireEvent.click(screen.getByText('Finish'))
    expect(screen.queryByTestId('agent-guide')).toBeNull()
  })

  it('marks the step page and remembers "Don\'t show again" for this person', () => {
    authUserStore.setState({
      session: {
        email: 'a@example.com',
        firstName: 'A',
        id: 'u1',
        tenantId: 't1',
      },
    } as never)
    act(() => useAgentGuide.getState().start('p'))
    useAgentGuide.getState().goTo(3)
    mocks.pathname = '/agents/p/try'
    renderWithProviders(<AgentGuide />)
    expect(screen.getByText('You are here')).toBeTruthy()
    fireEvent.click(screen.getByText("Don't show again"))
    expect(screen.queryByTestId('agent-guide')).toBeNull()
    expect(isGuideDismissed(dismissKey('t1', 'u1'))).toBe(true)
  })
})

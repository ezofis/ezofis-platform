// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  install: vi.fn(),
  module: {
    isLoading: false,
    visible: true,
    can: (_: string) => true,
  } as { isLoading: boolean; visible: boolean; can: (a: string) => boolean },
  navigate: vi.fn(),
  templates: vi.fn(),
  viewOnly: false,
}))

// Icons load over the network after the test ends; the repo mocks them in tests.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    className,
  }: {
    children: unknown
    className?: string
  }) => (
    <a className={className} href='#'>
      {children as never}
    </a>
  ),
  useNavigate: () => mocks.navigate,
}))
vi.mock('@/pages/settings/hooks/useSettingsTopbar', () => ({
  default: () => undefined,
}))
vi.mock('@/features/sandbox/useIsViewOnly', () => ({
  default: () => mocks.viewOnly,
}))
vi.mock('../useAgentsModule', () => ({ default: () => mocks.module }))
vi.mock('@/api/v6/agentLifecycle', () => ({
  checkAgentImport: vi.fn(),
  createAgent: mocks.create,
  importAgent: vi.fn(),
  installAgentTemplate: mocks.install,
  lifecycleErrorText: (_: unknown, fallback: string) => fallback,
  suggestedSlugOf: () => null,
  getAgentTemplates: mocks.templates,
}))

import useAgentGuide from '../guide/useAgentGuide'
import NewAgentPage from './NewAgentPage'

afterEach(cleanup)

describe('NewAgentPage', () => {
  beforeEach(() => {
    mocks.module = { isLoading: false, visible: true, can: () => true }
    mocks.viewOnly = false
    mocks.create.mockReset()
    mocks.install.mockReset()
    mocks.templates.mockReset()
    localStorage.clear()
    useAgentGuide.setState({ open: false, slug: null, step: 0 })
  })

  it('offers the three ways to start and the guide', () => {
    renderWithProviders(<NewAgentPage />)
    expect(screen.getAllByText('From a template').length).toBeGreaterThan(0)
    expect(screen.getByText('From blank')).toBeTruthy()
    expect(screen.getByText('Import a definition')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Guided first agent' }))
    expect(useAgentGuide.getState().open).toBe(true)
  })

  it('says so when the person may not create agents', () => {
    mocks.module = { isLoading: false, visible: true, can: () => false }
    renderWithProviders(<NewAgentPage />)
    expect(screen.getByText('You cannot create agents')).toBeTruthy()
    expect(screen.queryByText('From blank')).toBeNull()
  })

  it('creates a blank chat agent with the kind the person chose', async () => {
    mocks.create.mockResolvedValue({ slug: 'helper' })
    renderWithProviders(<NewAgentPage mode='blank' />)
    fireEvent.change(screen.getByPlaceholderText(/Supplier onboarding check/), {
      target: { value: 'Helper' },
    })
    fireEvent.click(screen.getByText('Chat agent (fills a form)'))
    expect(screen.queryByText('What does it receive?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create draft' }))
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith({
        accepts: 'form',
        kind: 'chat',
        name: 'Helper',
        purpose: '',
      }),
    )
  })

  it('disables creating while view only', () => {
    mocks.viewOnly = true
    renderWithProviders(<NewAgentPage mode='blank' />)
    fireEvent.change(screen.getByPlaceholderText(/Supplier onboarding check/), {
      target: { value: 'Helper' },
    })
    const button = screen.getByRole('button', { name: 'Create draft' })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('installs a template under the name the person typed', async () => {
    mocks.templates.mockResolvedValue([
      {
        accepts: ['text', 'documents'],
        description: 'Checks invoices.',
        givesBack: ['Decision'],
        id: 'invoice',
        name: 'Invoice check',
        tag: 'Finance',
      },
    ])
    mocks.install.mockResolvedValue({ slug: 'my-invoice' })
    renderWithProviders(<NewAgentPage mode='template' />)
    expect(await screen.findByText('Invoice check')).toBeTruthy()
    expect(screen.getByText('Form details')).toBeTruthy()
    expect(screen.getByText('Documents')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Use this template' }))
    fireEvent.change(screen.getByDisplayValue('Invoice check'), {
      target: { value: 'My invoice check' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create copy' }))
    await waitFor(() =>
      expect(mocks.install).toHaveBeenCalledWith(
        'invoice',
        'My invoice check',
        undefined,
      ),
    )
  })
})

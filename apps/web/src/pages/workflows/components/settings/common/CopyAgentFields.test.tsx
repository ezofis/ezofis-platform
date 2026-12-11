// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import CopyAgentFields from './CopyAgentFields'

vi.mock('@/api/v6/agentLifecycle', () => ({
  getAgentsOverview: vi
    .fn()
    .mockResolvedValue([{ name: 'Other agent', slug: 'other' }]),
}))
vi.mock('@/api/v6/agentOutputFields', () => ({
  fetchOutputFields: vi.fn().mockResolvedValue({ etag: '1', fields: [] }),
}))

describe('Copy from another agent', () => {
  afterEach(cleanup)

  it('opens the choice of agent only when asked, and closes again', () => {
    renderWithProviders(<CopyAgentFields slug='toy' onCopy={vi.fn()} />)
    expect(screen.queryByTestId('copy-agent-fields-panel')).toBeNull()
    fireEvent.click(screen.getByTestId('copy-agent-fields'))
    expect(screen.getByTestId('copy-agent-fields-panel')).toBeTruthy()
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByTestId('copy-agent-fields-panel')).toBeNull()
  })
})

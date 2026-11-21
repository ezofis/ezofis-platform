// @vitest-environment jsdom
import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentLegacyResult from './AgentLegacyResult'

describe('AgentLegacyResult', () => {
  it('renders the old markdown reply with a previous-version note', () => {
    renderWithProviders(
      <AgentLegacyResult
        nodeName='FTL Quote'
        reply={'### Sales Estimate\n\nBody text\n\n- line one\n- line two'}
      />,
    )
    expect(screen.getByTestId('agent-legacy-result')).toBeTruthy()
    expect(screen.getByTestId('agent-legacy-markdown')).toBeTruthy()
    // markdown rendered: heading and list items are real elements, not raw "###" / "-"
    expect(screen.getByRole('heading', { name: 'Sales Estimate' })).toBeTruthy()
    expect(screen.getByText('line one')).toBeTruthy()
    expect(screen.getByText('line two')).toBeTruthy()
    // the view-only note names the node
    expect(screen.getByText(/previous agent version/i)).toBeTruthy()
  })
})

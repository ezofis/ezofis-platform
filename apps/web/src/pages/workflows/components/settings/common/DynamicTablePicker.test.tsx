// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import NewAgentTable from './NewAgentTable'

vi.mock('@/api/v6/dataTables', () => ({
  listDataTables: vi.fn().mockResolvedValue([]),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

describe('New table: Dynamic', () => {
  afterEach(cleanup)

  it('replaces the typed table with a choice from Settings', async () => {
    renderWithProviders(
      <NewAgentTable
        dynamic={{ linked: [], onAdd: vi.fn() }}
        slug='toy'
        onCancel={vi.fn()}
        onCreated={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByTestId('new-table-dynamic'))
    await waitFor(() =>
      expect(screen.getByTestId('dynamic-table-picker')).toBeTruthy(),
    )
    expect(screen.queryByTestId('new-table-name')).toBeNull()
    expect(screen.queryByTestId('new-table-file')).toBeNull()
  })

  it('is not offered where the agent cannot link tables', () => {
    renderWithProviders(
      <NewAgentTable slug='toy' onCancel={vi.fn()} onCreated={vi.fn()} />,
    )
    expect(screen.queryByTestId('new-table-dynamic')).toBeNull()
  })
})

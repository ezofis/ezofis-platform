// @vitest-environment jsdom
//
// Staff console > Tenants and models > Agent Builder setup, with the API mocked: install lists installed/skipped/issues, the import sends
// the chosen files and options and lists the result per file.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentBuilderSetupCard from './AgentBuilderSetupCard'
import { importSummaryLines } from './helpers'

const api = vi.hoisted(() => ({
  importAgentBuilderFtl: vi.fn(),
  installAgentBuilderStarters: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
// The real Icon loads icon data on a timer that can fire after jsdom is torn down; these tests do not look at icons.
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

beforeEach(() => {
  api.installAgentBuilderStarters.mockResolvedValue({
    installed: [
      { slug: 'document-preparation', state: 'published', version: 1 },
      {
        issues: ['unknown rule id QUAL-1'],
        slug: 'ftl-qualify',
        state: 'draft',
        version: 1,
      },
    ],
    skipped: [{ reason: 'up_to_date', slug: 'other', version: 3 }],
  })
  api.importAgentBuilderFtl.mockResolvedValue({
    issues: [],
    published: true,
    resources: {
      'ftl-price-book': { ok: true, revision: 2, rows_kept: 74, warnings: 0 },
      'ftl-rulebook': { error: 'bad sheet', ok: false },
    },
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentBuilderSetupCard', () => {
  it('installs for the chosen customer and lists installed, skipped and issues', async () => {
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Install starter agents' }),
    )
    await waitFor(() =>
      expect(api.installAgentBuilderStarters).toHaveBeenCalledWith('tenant-1'),
    )
    const list = await screen.findByLabelText('Install result')
    expect(list.textContent).toContain(
      'Installed document-preparation v1 (published)',
    )
    expect(list.textContent).toContain('Installed ftl-qualify v1 (draft)')
    expect(list.textContent).toContain('Issue: unknown rule id QUAL-1')
    expect(list.textContent).toContain('Skipped other v3')
  })

  it('cannot import before a file is chosen, then sends the files and options', async () => {
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    const button = screen.getByRole('button', { name: 'Import files' })
    expect((button as HTMLButtonElement).disabled).toBe(true)

    const file = new File(['x'], 'price.xlsx')
    fireEvent.change(
      screen.getByLabelText('Price book (ftl-price-book-2026-09.xlsx)'),
      { target: { files: [file] } },
    )
    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Import files',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Import files' }))

    await waitFor(() =>
      expect(api.importAgentBuilderFtl).toHaveBeenCalledTimes(1),
    )
    const [id, form] = api.importAgentBuilderFtl.mock.calls[0] as [
      string,
      FormData,
    ]
    expect(id).toBe('tenant-1')
    expect((form.get('price_book') as File).name).toBe('price.xlsx')
    expect(form.get('rulebook')).toBeNull()
    expect(form.get('embedder')).toBe('configured')
    expect(form.get('publish')).toBe('true')
    const result = await screen.findByLabelText('Import result')
    expect(result.textContent).toContain(
      'ftl-price-book: ok, revision 2, 74 rows',
    )
    expect(result.textContent).toContain('ftl-rulebook: failed. bad sheet')
  })
})

describe('importSummaryLines', () => {
  it('lists each file then the issues, never anything else', () => {
    const lines = importSummaryLines({
      issues: [
        'not published: only some files were uploaded; upload all three to publish',
      ],
      published: false,
      resources: {
        'ftl-overrides': { ok: true, revision: 1, rows_kept: 2, warnings: 3 },
      },
    })
    expect(lines).toEqual([
      'ftl-overrides: ok, revision 1, 2 rows, 3 warnings',
      'Issue: not published: only some files were uploaded; upload all three to publish',
    ])
  })
})

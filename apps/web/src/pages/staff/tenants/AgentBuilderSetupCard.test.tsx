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
  installAgentBundle: vi.fn(),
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

describe('FTL Quote agent install', () => {
  const bundle = (apply: boolean) => ({
    agent: {
      action: apply ? 'published' : 'would_create',
      published_version: apply ? 1 : null,
      slug: 'ftl-quote',
      state: 'missing',
    },
    apply,
    bundle: 'ftl-quote',
    checklist: {
      published_version: apply ? 1 : null,
      rule_books: {},
      tables: {},
    },
    issues: [],
    label: 'FTL Quote agent',
    number_series: [
      apply
        ? {
            action: 'created',
            format: '{name}-{n:000000}',
            name: 'EST',
            start_at: 261084,
            state: 'exists',
          }
        : {
            format: '{name}-{n:000000}',
            highest_found: 261083,
            name: 'EST',
            start_at: 261084,
            state: 'missing',
          },
    ],
    resources: [
      {
        action: apply ? 'created' : 'would_create',
        kind: 'table',
        name: 'ftl-price-book',
        ok: true,
        rows_active: apply ? 104 : undefined,
        rows_in_bundle: 104,
        state: 'missing',
      },
      {
        action: 'kept',
        kind: 'table',
        name: 'ftl-freight',
        rows_active: 75,
        rows_in_bundle: 75,
        state: 'tenant_edited',
      },
    ],
    summary: {},
    warnings: ['Some data was uploaded by the customer: kept.'],
  })

  it('checks first (a dry run), shows what would happen, and installs only after the check', async () => {
    api.installAgentBundle.mockImplementation(
      async (_t: string, _b: string, body: { apply: boolean }) =>
        bundle(body.apply),
    )
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    const install = screen.getByRole('button', {
      name: 'Install Quote agent',
    }) as HTMLButtonElement
    expect(install.disabled).toBe(true) // nothing to install before a check

    fireEvent.click(screen.getByRole('button', { name: 'Check Quote install' }))
    await waitFor(() =>
      expect(api.installAgentBundle).toHaveBeenCalledWith(
        'tenant-1',
        'ftl-quote',
        {
          apply: false,
          highestNumbers: undefined,
          overwriteTenantEdits: false,
        },
      ),
    )
    const result = await screen.findByLabelText('Quote install result')
    expect(result.textContent).toContain('Check only, nothing was changed')
    expect(result.textContent).toContain('Agent ftl-quote: would be created')
    expect(result.textContent).toContain(
      'ftl-price-book: would be created, 104 rows',
    )
    expect(result.textContent).toContain(
      'ftl-freight: kept as the customer has it, 75 rows',
    )
    expect(result.textContent).toContain(
      'Number series EST: would be created ({name}-{n:000000}), starts at 261084 after 261083',
    )
    expect(result.textContent).toContain(
      'Warning: Some data was uploaded by the customer: kept.',
    )

    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Install Quote agent',
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Install Quote agent' }))
    await waitFor(() =>
      expect(api.installAgentBundle).toHaveBeenLastCalledWith(
        'tenant-1',
        'ftl-quote',
        { apply: true, highestNumbers: undefined, overwriteTenantEdits: false },
      ),
    )
    await waitFor(() =>
      expect(
        screen.getByLabelText('Quote install result').textContent,
      ).toContain('Done'),
    )
    const done = screen.getByLabelText('Quote install result').textContent ?? ''
    expect(done).toContain(
      'Agent ftl-quote: installed and published, published version 1',
    )
    expect(done).toContain('Number series EST: created, starts at 261084')
    expect(done).toContain('The Quote agent is published (version 1).')
  })

  it("sends the operator's highest EST number and the replace option", async () => {
    api.installAgentBundle.mockResolvedValue(bundle(false))
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    fireEvent.change(
      screen.getByLabelText('Highest EST number already issued'),
      { target: { value: '261083' } },
    )
    fireEvent.click(
      screen.getByLabelText('Replace changes made by the customer'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Check Quote install' }))
    await waitFor(() =>
      expect(api.installAgentBundle).toHaveBeenCalledWith(
        'tenant-1',
        'ftl-quote',
        {
          apply: false,
          highestNumbers: { EST: 261083 },
          overwriteTenantEdits: true,
        },
      ),
    )
  })

  it('says when an existing series has the older format and was left alone', async () => {
    const r = bundle(false)
    r.number_series = [
      {
        action: 'none',
        actual_format: '{name}-{n:0000}',
        format: '{name}-{n:000000}',
        last_number: 12,
        name: 'EST',
        note: 'The series already exists with the format {name}-{n:0000}.',
        start_at: 1,
        state: 'exists',
      } as never,
    ]
    api.installAgentBundle.mockResolvedValue(r)
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    fireEvent.click(screen.getByRole('button', { name: 'Check Quote install' }))
    const result = await screen.findByLabelText('Quote install result')
    expect(result.textContent).toContain(
      'Number series EST: already there ({name}-{n:0000}, last number 12), not changed',
    )
    expect(result.textContent).toContain(
      'already exists with the format {name}-{n:0000}',
    )
  })
})

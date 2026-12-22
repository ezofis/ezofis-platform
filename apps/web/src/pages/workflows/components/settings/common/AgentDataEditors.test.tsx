// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RulesModel, TableModel } from '@/api/v6/agentData'
import { AgentConflictError } from '@/api/v6/agentDraft'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const api = vi.hoisted(() => ({
  createRules: vi.fn(),
  createTable: vi.fn(),
  deleteRules: vi.fn(),
  diff: vi.fn(),
  history: vi.fn(),
  overview: vi.fn(),
  publish: vi.fn(),
  rollback: vi.fn(),
  saveRules: vi.fn(),
  saveTable: vi.fn(),
  searchRows: vi.fn(),
  variantPreview: vi.fn(),
  variantRowPreview: vi.fn(),
  variantTest: vi.fn(),
  getRules: vi.fn(),
  getTable: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentData')>()),
  agentDataApi: api,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

import AgentKnowledgeEditor from './AgentKnowledgeEditor'
import AgentTableEditor from './AgentTableEditor'
import AgentTablesEditor from './AgentTablesEditor'

const table = (over: Partial<TableModel> = {}): TableModel => ({
  alias_columns: [],
  columns: [
    { name: 'Code', type: 'text' },
    { name: 'Price', type: 'money' },
  ],
  etag: 'r1',
  has_draft: false,
  key_columns: ['Code'],
  name: 'prices',
  revision: 1,
  row_count: 1,
  rows: [{ Code: 'A1', Price: 10.5 }],
  uses: { declared: true, pinned_revision: null },
  ...over,
})

const overview = (over: object = {}) => ({
  documents: [],
  rule_sets: [],
  save: { evaluation_gate: false, mode: 'live' },
  tables: [
    { declared: true, has_draft: false, name: 'prices', revisions: 1, rows: 1 },
  ],
  templates: [
    {
      description: 'Rules for options',
      id: 'variant_rules',
      title: 'Option rules',
    },
  ],
  ...over,
})

beforeEach(() => {
  Object.values(api).forEach((m) => m.mockReset())
})
afterEach(cleanup)

const mountTable = (props: object = {}) =>
  renderWithProviders(
    <AgentTableEditor
      name='prices'
      slug='toy'
      onChanged={() => {}}
      onClose={() => {}}
      {...props}
    />,
  )

describe('table editor', () => {
  it('shows no error when an older load fails after a newer one succeeded', async () => {
    // A newer identical request cancels the older one (the screen asks twice in development), and that failure arrives late.
    api.getTable
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('cancelled')), 80),
          ),
      )
      .mockResolvedValue(table())
    const editor = (name: string) => (
      <AgentTableEditor
        name={name}
        slug='toy'
        onChanged={() => {}}
        onClose={() => {}}
      />
    )
    const view = renderWithProviders(editor('prices'))
    view.rerender(editor('prices-2'))
    expect(await screen.findByTestId('cell-0-Code')).toBeTruthy()
    // the first request fails now: the table must stay
    await new Promise((r) => setTimeout(r, 160))
    expect(screen.queryByText('This table could not be loaded.')).toBeNull()
    expect(screen.getByTestId('cell-0-Code')).toBeTruthy()
  })

  it('downloads the table on screen as a CSV file named after it', async () => {
    api.getTable.mockResolvedValue(table())
    const blobs: Blob[] = []
    const names: string[] = []
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'),
        revokeObjectURL: () => {},
      }),
    )
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        names.push(this.download)
      })
    renderWithProviders(
      <AgentTableEditor
        name='prices'
        slug='toy'
        onChanged={() => {}}
        onClose={() => {}}
      />,
    )
    await screen.findByTestId('cell-0-Code')
    fireEvent.click(screen.getByTestId('data-download'))
    expect(names).toEqual(['prices.csv'])
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(blobs[0])
    })
    expect(text).toContain('"Code","Price"')
    expect(text).toContain('"A1","10.5"')
    click.mockRestore()
    vi.unstubAllGlobals()
  })

  it('edits a cell and saves with the ETag that was read, then shows the new revision', async () => {
    api.getTable.mockResolvedValue(table())
    api.saveTable.mockResolvedValue({
      etag: 'r2',
      live: true,
      outcome: 'published',
      revision: 2,
      table: table({
        etag: 'r2',
        revision: 2,
        rows: [{ Code: 'A1', Price: 12 }],
      }),
    })
    mountTable()
    const price = await screen.findByTestId('cell-0-Price')
    expect((price as HTMLInputElement).value).toBe('10.5')
    expect(
      (screen.getByTestId('data-save') as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.change(price, { target: { value: '12' } })
    fireEvent.click(screen.getByTestId('data-save'))
    await waitFor(() => expect(api.saveTable).toHaveBeenCalled())
    const [slug, name, etag, body] = api.saveTable.mock.calls[0]
    expect([slug, name, etag]).toEqual(['toy', 'prices', 'r1'])
    expect(body.rows[0]).toEqual({ Code: 'A1', Price: '12' })
    expect((await screen.findByTestId('data-saved')).textContent).toContain(
      'revision 2',
    )
  })

  it('ticks several rows and deletes them together', async () => {
    api.getTable.mockResolvedValue(table())
    mountTable()
    await screen.findByTestId('cell-0-Code')
    fireEvent.click(screen.getByTestId('grid-add-row'))
    fireEvent.click(screen.getByLabelText('Select all rows'))
    fireEvent.click(screen.getByTestId('rows-delete'))
    expect(screen.queryByTestId('grid-row-0')).toBeNull()
  })

  it('adds, duplicates and deletes rows, and pastes several cells from a sheet', async () => {
    api.getTable.mockResolvedValue(table())
    mountTable()
    await screen.findByTestId('cell-0-Code')
    fireEvent.click(screen.getByLabelText('Duplicate row 1'))
    expect((screen.getByTestId('cell-1-Code') as HTMLInputElement).value).toBe(
      'A1 copy',
    )
    fireEvent.click(screen.getByTestId('grid-add-row'))
    expect(screen.getByTestId('grid-row-2')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Delete row 3'))
    expect(screen.queryByTestId('grid-row-2')).toBeNull()
    fireEvent.paste(screen.getByTestId('cell-1-Code'), {
      clipboardData: { getData: () => 'B2\t7.25\nC3\t8' },
    })
    expect((screen.getByTestId('cell-1-Code') as HTMLInputElement).value).toBe(
      'B2',
    )
    expect((screen.getByTestId('cell-2-Price') as HTMLInputElement).value).toBe(
      '8',
    )
  })

  it('shows key and number problems on the cells before anything is sent', async () => {
    api.getTable.mockResolvedValue(table())
    mountTable()
    fireEvent.change(await screen.findByTestId('cell-0-Price'), {
      target: { value: 'abc' },
    })
    expect(
      (await screen.findByTestId('data-local-issues')).textContent,
    ).toContain("'abc' is not a number")
    fireEvent.click(screen.getByTestId('data-save'))
    expect(api.saveTable).not.toHaveBeenCalled()
    expect((await screen.findByTestId('data-issues')).textContent).toContain(
      'not a number',
    )
  })

  it('says when someone else saved first and nothing was written', async () => {
    api.getTable.mockResolvedValue(table())
    api.saveTable.mockRejectedValue(new AgentConflictError())
    mountTable()
    fireEvent.change(await screen.findByTestId('cell-0-Price'), {
      target: { value: '11' },
    })
    fireEvent.click(screen.getByTestId('data-save'))
    expect(await screen.findByTestId('data-conflict')).toBeTruthy()
  })

  it('lists the revisions and goes back to an older one with the current ETag', async () => {
    api.getTable.mockResolvedValue(table({ etag: 'r2', revision: 2 }))
    api.history.mockResolvedValue({
      etag: 'r2',
      name: 'prices',
      revisions: [
        {
          chunks: 1,
          kind: 'table',
          note: 'price change',
          revision: 2,
          rows: 2,
          saved_at: null,
          saved_by: 'ed@example.com',
          source: 'editor',
          state: 'live',
          warnings: 0,
        },
        {
          chunks: 1,
          file: 'book.csv',
          kind: 'table',
          revision: 1,
          rows: 1,
          saved_at: null,
          saved_by: null,
          source: 'upload',
          state: 'older',
          warnings: 0,
        },
      ],
    })
    api.rollback.mockResolvedValue({
      etag: 'r3',
      live: true,
      outcome: 'published',
      revision: 3,
    })
    mountTable()
    await screen.findByTestId('cell-0-Code')
    fireEvent.click(screen.getByTestId('data-history'))
    fireEvent.click(await screen.findByTestId('data-revision-1'))
    fireEvent.click(await screen.findByTestId('data-rollback'))
    fireEvent.click(await screen.findByText('Go back'))
    await waitFor(() =>
      expect(api.rollback).toHaveBeenCalledWith(
        'toy',
        'tables',
        'prices',
        1,
        'r2',
      ),
    )
  })
})

describe('tables section', () => {
  it('creates a table from cells pasted into it and opens it', async () => {
    api.overview.mockResolvedValue(overview({ tables: [] }))
    api.createTable.mockResolvedValue({
      etag: 'r1',
      live: true,
      outcome: 'published',
      revision: 1,
    })
    api.getTable.mockResolvedValue(table({ name: 'book' }))
    renderWithProviders(<AgentTablesEditor slug='toy' />)
    fireEvent.click(screen.getByText('Tables'))
    fireEvent.click(await screen.findByTestId('table-new'))
    fireEvent.change(screen.getByTestId('new-table-name'), {
      target: { value: 'price book' },
    })
    fireEvent.paste(screen.getByTestId('new-cell-0-0'), {
      clipboardData: { getData: () => 'Code\tPrice\n007\t5' },
    })
    fireEvent.click(screen.getByTestId('new-table-create'))
    await waitFor(() =>
      expect(api.createTable).toHaveBeenCalledWith('toy', {
        columns: [
          { name: 'Code', type: 'text' },
          { name: 'Price', type: 'money' },
        ],
        key_columns: ['Code'],
        name: 'price-book',
        rows: [{ Code: '007', Price: '5' }],
      }),
    )
    expect(
      await screen.findByTestId('agent-table-editor-price-book'),
    ).toBeTruthy()
  })

  it('lists a table the agent names but has no data for, and Add the data starts it with that name', async () => {
    api.overview.mockResolvedValue(
      overview({
        tables: [
          {
            declared: true,
            has_draft: false,
            missing: true,
            name: 'ftl-price-book',
            revisions: 0,
            rows: 0,
          },
        ],
      }),
    )
    renderWithProviders(<AgentTablesEditor slug='toy' />)
    fireEvent.click(screen.getByText('Tables'))
    expect(await screen.findByText('No data yet')).toBeTruthy()
    fireEvent.click(screen.getByText('ftl-price-book'))
    fireEvent.click(await screen.findByTestId('table-fill-ftl-price-book'))
    expect(
      (screen.getByTestId('new-table-name') as HTMLInputElement).value,
    ).toBe('ftl-price-book')
    // Its editor is never opened: there is nothing to load yet.
    expect(api.getTable).not.toHaveBeenCalled()
  })
})

describe('option rules (template table)', () => {
  const variant = () =>
    table({
      columns: ['key', 'variant', 'order', 'title', 'action'].map((name) => ({
        name,
        type: 'text' as const,
      })),
      key_columns: ['key'],
      name: 'variants',
      rows: [
        {
          action: 'add',
          key: 'V2-1',
          order: '1',
          title: 'Heavy',
          variant: '2',
        },
      ],
      summaries: ['Option 2, step 1 - Heavy: When always, add X.'],
      template: 'variant_rules',
    })

  it('shows each rule as one sentence and TEST says why a rule was skipped', async () => {
    api.getTable.mockResolvedValue(variant())
    api.variantTest.mockResolvedValue({
      added: [],
      applied: [],
      lines: [],
      reason: 'No heavy option.',
      removed: [],
      rule_ids: [],
      skipped_readable: [
        {
          key: 'V2-1',
          title: 'Heavy',
          why: 'required fact is not true: heavy',
        },
      ],
      status: 'no_valid_option',
      subtotal_delta: 0,
      unused_facts: [],
    })
    mountTable({ name: 'variants', otherTables: ['prices'] })
    expect((await screen.findByTestId('variant-rule-0')).textContent).toContain(
      'Option 2, step 1 - Heavy',
    )
    fireEvent.click(screen.getByText('▸ Test the rules'))
    fireEvent.change(screen.getByTestId('vt-lines'), {
      target: { value: '40-STD\tclutch\t2\t30' },
    })
    fireEvent.change(screen.getByTestId('vt-price'), {
      target: { value: 'prices' },
    })
    fireEvent.click(screen.getByTestId('vt-run'))
    expect((await screen.findByTestId('vt-skipped')).textContent).toContain(
      'required fact is not true: heavy',
    )
    expect(api.variantTest.mock.calls[0][1]).toMatchObject({
      price_table: 'prices',
      table: 'variants',
      variant: 2,
    })
  })

  it('adds a rule by form and refuses problems the server finds', async () => {
    api.getTable.mockResolvedValue(variant())
    api.variantPreview.mockResolvedValueOnce({
      form: {},
      ok: false,
      problems: ['add at least one product code'],
      row: {},
      summary: '',
    })
    api.variantPreview.mockResolvedValueOnce({
      form: {},
      ok: true,
      problems: [],
      row: {
        action: 'add',
        key: 'V3-1',
        order: '1',
        title: 'New',
        variant: '3',
      },
      summary: 'Option 3, step 1 - New: add Y.',
    })
    mountTable({ name: 'variants', otherTables: ['prices'] })
    fireEvent.click(await screen.findByTestId('variant-add'))
    fireEvent.change(screen.getByTestId('vf-key'), {
      target: { value: 'V3-1' },
    })
    fireEvent.click(screen.getByTestId('vf-apply'))
    expect((await screen.findByTestId('vf-problems')).textContent).toContain(
      'add at least one product code',
    )
    fireEvent.change(screen.getByTestId('vf-codes'), { target: { value: 'Y' } })
    fireEvent.click(screen.getByTestId('vf-apply'))
    expect((await screen.findByTestId('variant-rule-1')).textContent).toContain(
      'Option 3, step 1 - New',
    )
    expect(api.variantPreview.mock.calls[1][1].add_codes).toEqual(['Y'])
  })
})

describe('knowledge section', () => {
  it('lists rule sets and uploaded documents with their state, and edits a rule row', async () => {
    api.overview.mockResolvedValue(
      overview({
        documents: [
          {
            editable: true,
            kind: 'rulebook',
            live_revision: 1,
            name: 'rulebook',
            newest: { error: 'bad file', file: 'rules2.xlsx', state: 'failed' },
            revisions: 2,
          },
        ],
        rule_sets: [
          {
            declared: true,
            has_draft: false,
            name: 'rulebook',
            revisions: 2,
            rows: 1,
          },
        ],
      }),
    )
    const rules: RulesModel = {
      etag: 'r2',
      has_draft: false,
      name: 'rulebook',
      revision: 2,
      row_count: 1,
      rows: [
        {
          authority: '',
          category: 'Price',
          id: 'R1',
          severity: 'info',
          then: 'flag',
          when: 'differs',
        },
      ],
      uploaded: false,
      uses: { declared: true, pinned_revision: null },
    }
    api.getRules.mockResolvedValue(rules)
    api.saveRules.mockResolvedValue({
      etag: 'r3',
      live: true,
      outcome: 'published',
      revision: 3,
      rules: { ...rules, etag: 'r3', revision: 3 },
    })
    renderWithProviders(<AgentKnowledgeEditor slug='toy' />)
    fireEvent.click(screen.getByText('Knowledge'))
    expect(
      (await screen.findByTestId('agent-doc-rulebook')).textContent,
    ).toContain('last upload failed')
    fireEvent.click(screen.getByTestId('agent-rules-rulebook'))
    fireEvent.change(await screen.findByTestId('cell-0-severity'), {
      target: { value: 'block' },
    })
    fireEvent.click(screen.getByTestId('grid-add-row'))
    fireEvent.change(screen.getByTestId('cell-1-id'), {
      target: { value: 'r1' },
    })
    fireEvent.change(screen.getByTestId('cell-1-when'), {
      target: { value: 'x' },
    })
    expect(
      (await screen.findByTestId('data-local-issues')).textContent,
    ).toMatch(/already used by rule 1/)
    fireEvent.change(screen.getByTestId('cell-1-id'), {
      target: { value: 'R2' },
    })
    fireEvent.click(screen.getByTestId('data-save'))
    await waitFor(() => expect(api.saveRules).toHaveBeenCalled())
    const [, , etag, rows] = api.saveRules.mock.calls[0]
    expect(etag).toBe('r2')
    expect(
      rows.map((r: { id: string; severity: string }) => [r.id, r.severity]),
    ).toEqual([
      ['R1', 'block'],
      ['R2', 'info'],
    ])
  })

  const openTestRules = async (onChanged = vi.fn()) => {
    const listed = {
      declared: true,
      has_draft: true,
      name: 'test',
      revisions: 1,
      rows: 0,
    }
    api.overview
      .mockResolvedValueOnce(overview({ rule_sets: [listed] }))
      .mockResolvedValue(overview())
    api.getRules.mockResolvedValue({
      etag: 'r1',
      has_draft: true,
      name: 'test',
      revision: 1,
      row_count: 0,
      rows: [],
      uploaded: false,
      uses: { declared: true, pinned_revision: null },
    })
    renderWithProviders(
      <AgentKnowledgeEditor slug='toy' onChanged={onChanged} />,
    )
    fireEvent.click(screen.getByText('Knowledge'))
    fireEvent.click(await screen.findByTestId('agent-rules-test'))
    fireEvent.click(await screen.findByTestId('rules-remove'))
    await screen.findByText('Remove test?')
    return onChanged
  }

  it('removes a rule set only after confirming, then shows the list without it', async () => {
    api.deleteRules.mockResolvedValue({ removed: true })
    const onChanged = await openTestRules()
    expect(api.deleteRules).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('No rule sets yet.')).toBeTruthy()
    expect(api.deleteRules).toHaveBeenCalledWith('toy', 'test', 'r1')
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('keeps the rule set when the removal is cancelled', async () => {
    const onChanged = await openTestRules()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Remove test?')).toBeNull())
    expect(api.deleteRules).not.toHaveBeenCalled()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('keeps the rule set open and says so when someone else saved first', async () => {
    api.deleteRules.mockRejectedValue(new AgentConflictError())
    const onChanged = await openTestRules()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText(/someone else/i)).toBeTruthy()
    expect(screen.getByTestId('agent-rules-editor-test')).toBeTruthy()
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('a rule set the agent names but has no rules for opens New rule set with its name', async () => {
    api.overview.mockResolvedValue(
      overview({
        rule_sets: [
          {
            declared: true,
            has_draft: false,
            missing: true,
            name: 'ftl-rulebook',
            revisions: 0,
            rows: 0,
          },
        ],
      }),
    )
    renderWithProviders(<AgentKnowledgeEditor slug='toy' />)
    fireEvent.click(screen.getByText('Knowledge'))
    fireEvent.click(await screen.findByText('No rules yet · add them'))
    expect(
      (screen.getByLabelText('Rule set name') as HTMLInputElement).value,
    ).toBe('ftl-rulebook')
    expect(api.getRules).not.toHaveBeenCalled()
  })

  it('does not create a field table with a repeated field name', async () => {
    api.overview.mockResolvedValue(overview({ tables: [] }))
    renderWithProviders(
      <AgentTablesEditor
        slug='toy'
        fields={{
          groups: [''],
          taken: [],
          sheet: () => null,
          onCreate: vi.fn(),
        }}
      />,
    )
    fireEvent.click(screen.getByText('Tables'))
    fireEvent.click(await screen.findByTestId('table-new'))
    fireEvent.click(screen.getByTestId('new-table-field'))
    fireEvent.change(screen.getByTestId('new-table-name'), {
      target: { value: 'Details' },
    })
    for (const row of [0, 1])
      fireEvent.change(screen.getByTestId(`new-field-name-${row}`), {
        target: { value: 'total' },
      })
    expect(screen.getByTestId('new-table-problems').textContent).toMatch(
      /total is listed twice/,
    )
    expect(screen.getByTestId('new-table-create')).toHaveProperty(
      'disabled',
      true,
    )
  })

  it('creates a new field table without leaving the list', async () => {
    api.overview.mockResolvedValue(overview({ tables: [] }))
    const onCreate = vi.fn()
    renderWithProviders(
      <AgentTablesEditor
        slug='toy'
        fields={{
          groups: ['', 'rfq'],
          taken: ['rfq', 'summary'],
          sheet: (group) => <div data-testid={`sheet-${group}`} />,
          onCreate,
        }}
      />,
    )
    fireEvent.click(screen.getByText('Tables'))
    fireEvent.click(await screen.findByTestId('table-new'))
    fireEvent.click(screen.getByTestId('new-table-field'))
    fireEvent.change(screen.getByTestId('new-table-name'), {
      target: { value: 'Invoice details' },
    })
    // one grid, like a lookup table: typed, or pasted as a block
    fireEvent.change(screen.getByTestId('new-field-name-0'), {
      target: { value: 'Invoice number' },
    })
    fireEvent.paste(screen.getByTestId('new-field-name-1'), {
      clipboardData: {
        getData: () => 'Total\tMoney\tAmount due\nPaid\tYes or no\t',
      },
    })
    expect(screen.queryByText('Policy')).toBeNull()
    fireEvent.click(screen.getByTestId('new-table-create'))
    expect(onCreate).toHaveBeenCalledWith('invoice_details', [
      { description: '', name: 'invoice_number', type: 'string' },
      { description: 'Amount due', name: 'total', type: 'number' },
      { description: '', name: 'paid', type: 'boolean' },
    ])
    expect(screen.getByTestId('agent-fields-table-rfq')).toBeTruthy()
    expect(api.createTable).not.toHaveBeenCalledWith(
      'toy',
      expect.objectContaining({ name: 'invoice_details' }),
    )
  })
})

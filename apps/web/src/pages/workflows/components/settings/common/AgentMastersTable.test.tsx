// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { shortDescription } from '../../../utils/agentMasters'
import {
  type AgentNodeSettings,
  createAgentNode,
} from '../../../utils/agentNode'
import AgentMastersTable from './AgentMastersTable'

const { FORM, TABLE } = vi.hoisted(() => ({
  FORM: '85dc9cd7-63ef-4d19-a23e-b13159c87534',
  TABLE: '0b5e6a51-1f0e-4a52-9a43-7c2d1e9f0a11',
}))

vi.mock('@/api/v6/agentRecords', () => ({
  fetchAgentMasters: vi.fn().mockResolvedValue([
    {
      description:
        'The PO master. One entry per purchase order, with its lines. Search it by its PO number field.',
      form: 'PO Master',
      formId: null,
      name: 'po_master',
    },
  ]),
}))
vi.mock('@/api/v6/agentData', () => ({
  agentDataApi: {
    overview: vi.fn().mockResolvedValue({
      tables: [
        { name: 'table-4-matters', rows: 3 },
        { missing: true, name: 'not-filled-yet', rows: 0 },
        { name: 'empty', rows: 0 },
      ],
    }),
  },
}))
vi.mock('@/api/form/queries', () => ({
  getMasterFormsQueryOptions: () => ({
    queryKey: ['master-forms'],
    queryFn: () => [{ id: FORM, name: 'Old PO form' }],
  }),
}))
vi.mock('@/api/v6/dataTables', () => ({
  listDataTables: vi.fn().mockResolvedValue([
    {
      columnCount: 5,
      id: TABLE,
      name: 'PO table',
      rowCount: 12,
      sourceType: 'MANUAL',
    },
    {
      columnCount: 5,
      id: FORM,
      name: 'Time limits',
      rowCount: 2,
      sourceType: 'SLA',
    },
  ]),
}))
// The dropdown itself is covered elsewhere: here only what it is given and what picking does.
vi.mock('@/components/base/inputs/InputSelect', () => ({
  default: ({
    options,
    value,
    onChange,
  }: {
    options: { description?: string; id: string; name: string }[]
    value: { name: string } | null
    onChange: (o: unknown) => void
  }) => (
    <div>
      <span data-testid='value'>{value?.name ?? 'none'}</span>
      {options.map((o) => (
        <button key={o.id} onClick={() => onChange(o)}>
          {`${o.name} | ${o.description}`}
        </button>
      ))}
    </div>
  ),
}))

const show = async (recordSources?: Record<string, string>) => {
  let agent: AgentNodeSettings = {
    ...createAgentNode('ap-invoice'),
    recordSources,
  }
  renderWithProviders(
    <AgentMastersTable
      agent={agent}
      slug='ap-invoice'
      update={(patch) => {
        agent = patch(agent)
      }}
    />,
  )
  await screen.findByText(/PO table \|/)
  await screen.findByText(/table-4-matters \|/)
  return () => agent
}

describe('short line of a master description', () => {
  it('skips the "The PO master." opening sentence', () => {
    expect(
      shortDescription(
        'The GL master (chart of accounts). One row per GL account. Every line gets one.',
      ),
    ).toBe('One row per GL account.')
  })

  it('keeps a description of one sentence, and an empty one', () => {
    expect(shortDescription('Receipts of goods.')).toBe('Receipts of goods.')
    expect(shortDescription('')).toBe('')
  })
})

describe('masters of an agent step, as rows of the Tables list', () => {
  afterEach(cleanup)

  const offered = () =>
    screen
      .getAllByRole('button')
      .map((b) => b.textContent ?? '')
      .filter((text) => text.includes(' | '))

  it('shows one row per master with a short line, not a separate box', async () => {
    await show()
    const row = screen.getByTestId('agent-master-po_master')
    expect(row.textContent).toContain('PO master')
    expect(row.textContent).toContain(
      'One entry per purchase order, with its lines.',
    )
    expect(screen.queryByText('Master data')).toBeNull()
  })

  it("offers the agent's own tables first, then Settings tables: no SLA tables, no empty ones, no master forms", async () => {
    await show()
    expect(offered()).toEqual([
      "table-4-matters | This agent's table · 3 rows",
      'PO table | Table · 12 rows · Manual',
    ])
  })

  it("saves one of the agent's own tables as agent:<name>, and says when it is gone", async () => {
    const agent = await show()
    fireEvent.click(screen.getByText(/table-4-matters \|/))
    expect(agent().recordSources).toEqual({
      po_master: 'agent:table-4-matters',
    })
    cleanup()
    await show({ po_master: 'agent:table-4-matters' })
    expect(screen.getByTestId('value').textContent).toBe('table-4-matters')
    cleanup()
    await show({ po_master: 'agent:deleted-table' })
    expect(screen.getByTestId('value').textContent).toBe(
      'This table is no longer in this agent',
    )
  })

  it('keeps a master form the step already uses, by name', async () => {
    await show({ po_master: FORM.toUpperCase() })
    await screen.findByText(/Old PO form \|/)
    expect(offered()).toEqual([
      "table-4-matters | This agent's table · 3 rows",
      'PO table | Table · 12 rows · Manual',
      'Old PO form | Master form',
    ])
    expect(screen.getByTestId('value').textContent).toBe('Old PO form')
  })

  it('saves a chosen table as table:<id>', async () => {
    const agent = await show()
    fireEvent.click(screen.getByText(/PO table \|/))
    expect(agent().recordSources).toEqual({ po_master: `table:${TABLE}` })
  })

  it('shows the saved table by name, and says when it is gone', async () => {
    await show({ po_master: `table:${TABLE.toUpperCase()}` })
    expect(screen.getByTestId('value').textContent).toBe('PO table')
    cleanup()
    await show({ po_master: 'table:3c1f8e52-6a7b-4c9d-8e0f-1a2b3c4d5e6f' })
    expect(screen.getByTestId('value').textContent).toBe(
      'This table is no longer available',
    )
  })
})

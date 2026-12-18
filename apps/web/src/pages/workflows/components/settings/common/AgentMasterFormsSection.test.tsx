// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import {
  type AgentNodeSettings,
  createAgentNode,
} from '../../../utils/agentNode'
import AgentMasterFormsSection from './AgentMasterFormsSection'

const { FORM, TABLE } = vi.hoisted(() => ({
  FORM: '85dc9cd7-63ef-4d19-a23e-b13159c87534',
  TABLE: '0b5e6a51-1f0e-4a52-9a43-7c2d1e9f0a11',
}))

vi.mock('@/api/v6/agentRecords', () => ({
  fetchAgentMasters: vi
    .fn()
    .mockResolvedValue([
      { description: '', form: 'PO Master', formId: null, name: 'po_master' },
    ]),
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
    <AgentMasterFormsSection
      agent={agent}
      slug='ap-invoice'
      update={(patch) => {
        agent = patch(agent)
      }}
    />,
  )
  fireEvent.click(await screen.findByText('Master data'))
  await screen.findByText(/PO table \|/)
  return () => agent
}

describe('master data of an agent step', () => {
  afterEach(cleanup)

  it('offers tables and master forms, but not SLA tables', async () => {
    await show()
    const names = screen
      .getAllByRole('button')
      .map((b) => b.textContent ?? '')
      .filter((text) => text.includes(' | '))
    expect(names).toEqual([
      'PO table | Table · 12 rows · Manual',
      'Old PO form | Master form',
    ])
  })

  it('saves a chosen table as table:<id> and a chosen form as its id', async () => {
    const agent = await show()
    fireEvent.click(screen.getByText(/PO table \|/))
    expect(agent().recordSources).toEqual({ po_master: `table:${TABLE}` })
    fireEvent.click(screen.getByText(/Old PO form/))
    expect(agent().recordSources).toEqual({ po_master: FORM })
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

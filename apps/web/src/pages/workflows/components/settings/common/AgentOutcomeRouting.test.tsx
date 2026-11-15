// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flattenOutputSchema } from '@/api/v6/agentBuilder'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import type {
  AgentMappingEntry,
  AgentNodeSettings,
  FormControl,
} from '../../../utils/agentNode'
import { createAgentNode } from '../../../utils/agentNode'
import AgentMappingGrid from './AgentMappingGrid'
import { AgentOutcomeRoutingView } from './AgentOutcomeRouting'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(cleanup)

/** Text shown in each select button of a container, in order. */
const picks = (el: HTMLElement) =>
  Array.from(el.querySelectorAll('button[aria-haspopup="listbox"]')).map(
    (b) => b.textContent,
  )

const rules = [
  { id: 'r1', name: 'Qualify → Quote' },
  { id: 'r2', name: 'Review → Manual' },
]
const agent = (patch: Partial<AgentNodeSettings> = {}): AgentNodeSettings => ({
  ...createAgentNode('ftl-qualify'),
  ...patch,
})

describe('AgentOutcomeRoutingView', () => {
  it('shows one row per agent outcome with its chosen route', () => {
    renderWithProviders(
      <AgentOutcomeRoutingView
        agent={agent({ outcomes: { QUALIFY: 'r1' } })}
        outcomes={['QUALIFY', 'NEEDS_REVIEW']}
        rules={rules}
        onFailedRule={vi.fn()}
        onOutcomeRule={vi.fn()}
      />,
    )
    expect(screen.getByTestId('agent-outcome-QUALIFY')).toBeTruthy()
    expect(screen.getByTestId('agent-outcome-NEEDS_REVIEW')).toBeTruthy()
    expect(picks(screen.getByTestId('agent-outcome-QUALIFY'))[0]).toBe(
      'Qualify → Quote',
    )
    expect(picks(screen.getByTestId('agent-outcome-NEEDS_REVIEW'))[0]).toBe(
      'Select route...',
    )
  })

  it('keeps a saved outcome the agent no longer lists and marks a deleted route', () => {
    renderWithProviders(
      <AgentOutcomeRoutingView
        agent={agent({ outcomes: { OLD: 'gone' } })}
        outcomes={['QUALIFY']}
        rules={rules}
        onFailedRule={vi.fn()}
        onOutcomeRule={vi.fn()}
      />,
    )
    expect(picks(screen.getByTestId('agent-outcome-OLD'))[0]).toBe(
      'Missing route',
    )
  })

  it('warns when the step has no outgoing routes', () => {
    renderWithProviders(
      <AgentOutcomeRoutingView
        agent={agent()}
        outcomes={['QUALIFY']}
        rules={[]}
        onFailedRule={vi.fn()}
        onOutcomeRule={vi.fn()}
      />,
    )
    expect(screen.getByTestId('agent-no-routes')).toBeTruthy()
  })

  it('labels the failure route by policy', () => {
    renderWithProviders(
      <AgentOutcomeRoutingView
        agent={agent({ onFailed: { policy: 'route_to_review', ruleId: 'r2' } })}
        outcomes={[]}
        rules={rules}
        onFailedRule={vi.fn()}
        onOutcomeRule={vi.fn()}
      />,
    )
    expect(screen.getByText('Failure / review route')).toBeTruthy()
  })
})

describe('AgentMappingGrid', () => {
  const properties = [
    { kind: 'string' as const, label: 'Project type', path: 'project_type' },
    {
      columns: [{ label: 'Item', path: 'item' }],
      kind: 'array' as const,
      label: 'Matched items',
      path: 'matched_items',
    },
  ]
  const controls: FormControl[] = [
    { id: 'c1', label: 'Project', type: 'SHORT_TEXT' },
    {
      columns: [{ id: 'k1', label: 'Item', type: 'SHORT_TEXT' }],
      id: 't1',
      label: 'Items',
      table: true,
      type: 'TABLE',
    },
  ]
  const mapping: AgentMappingEntry[] = [
    { controlJsonId: 'c1', kind: 'field', path: 'project_type' },
    {
      columns: [{ columnJsonId: 'k1', path: 'item' }],
      controlJsonId: 't1',
      kind: 'table',
      path: 'matched_items',
    },
  ]

  it('shows an empty hint', () => {
    renderWithProviders(
      <AgentMappingGrid
        controls={controls}
        mapping={[]}
        properties={properties}
        onChange={vi.fn()}
      />,
    )
    expect(screen.getByTestId('mapping-empty')).toBeTruthy()
  })

  it('renders field rows and table column rows with their labels', () => {
    renderWithProviders(
      <AgentMappingGrid
        controls={controls}
        mapping={mapping}
        properties={properties}
        onChange={vi.fn()}
      />,
    )
    const field = screen.getByTestId('mapping-row-project_type')
    expect(picks(field)).toEqual(['Project type', 'Project'])
    const col = screen.getByTestId('mapping-col-item')
    expect(picks(col)).toEqual(['Item', 'Item'])
  })

  it('removes a row and adds a column', () => {
    const onChange = vi.fn()
    renderWithProviders(
      <AgentMappingGrid
        controls={controls}
        mapping={mapping}
        properties={properties}
        onChange={onChange}
      />,
    )
    fireEvent.click(screen.getAllByLabelText('Remove mapping')[0])
    expect(onChange).toHaveBeenLastCalledWith([mapping[1]])
    fireEvent.click(screen.getByText('+ Add column'))
    expect(onChange.mock.calls.at(-1)?.[0][1].columns).toEqual([
      { columnJsonId: 'k1', path: 'item' },
      { columnJsonId: '', path: '' },
    ])
  })

  it('shows an array-of-strings output (flags) mapped to a text control by its name, not as a missing control', () => {
    const listProperties = flattenOutputSchema({
      properties: { flags: { items: { type: 'string' }, type: 'array' } },
      type: 'object',
    })
    expect(listProperties[0].kind).toBe('string')
    renderWithProviders(
      <AgentMappingGrid
        controls={[{ id: 'f1', label: 'Flags', type: 'LONG_TEXT' }]}
        mapping={[{ controlJsonId: 'f1', kind: 'field', path: 'flags' }]}
        properties={listProperties}
        onChange={vi.fn()}
      />,
    )
    expect(picks(screen.getByTestId('mapping-row-flags'))[1]).toBe('Flags')
  })

  it('flags a mapped control that left the form', () => {
    renderWithProviders(
      <AgentMappingGrid
        controls={[]}
        mapping={[mapping[0]]}
        properties={properties}
        onChange={vi.fn()}
      />,
    )
    const field = screen.getByTestId('mapping-row-project_type')
    expect(picks(field)[1]).toBe('Missing control')
  })
})

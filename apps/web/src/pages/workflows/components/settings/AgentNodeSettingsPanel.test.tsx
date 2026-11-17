// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { createAgentNode } from '../../utils/agentNode'
import AgentNodeSettingsPanel from './AgentNodeSettingsPanel'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const update = vi.fn()
vi.mock('../agent/useAgentNode', () => ({
  default: () => ({
    agent: { ...createAgentNode('demo'), inputs: { nodeNote: 'node only' } },
    outgoing: [],
    summary: {
      properties: [],
      validators: [
        { id: 'price_ok', message: 'Price must match', severity: 'warn' },
      ],
    },
    update,
    versions: [],
  }),
}))
vi.mock('../../hooks/useAgentBuilder', () => ({
  usePublishedAgents: () => ({ data: [{ name: 'Demo', slug: 'demo' }] }),
}))
vi.mock('../../hooks/useAgentDraftEditor', () => ({
  default: () => ({
    content: {
      instructions: 'Be careful',
      rules: [],
      skills: [],
    },
    dirty: true,
    edit: vi.fn(),
    isError: false,
    isLoading: false,
    problems: [],
    reload: vi.fn(),
    rollbackTo: vi.fn(),
    save: { kind: 'idle' },
    saveNow: vi.fn(),
    server: {
      gated: false,
      improveAvailable: false,
      knowledge: [{ name: 'Guide.pdf' }],
      liveVersion: 1,
      tables: [{ name: 'limits', rows: 4 }],
      usedByWorkflows: 3,
    },
  }),
}))
vi.mock('@/api/v6/agentData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentData')>()),
  agentDataApi: {
    overview: () =>
      Promise.resolve({
        documents: [
          {
            editable: false,
            kind: 'document',
            name: 'Guide.pdf',
            newest: { state: 'live' },
            revisions: 1,
          },
        ],
        rule_sets: [],
        save: { evaluation_gate: false, mode: 'live' },
        tables: [
          {
            declared: true,
            has_draft: false,
            name: 'limits',
            revisions: 1,
            rows: 4,
          },
        ],
        templates: [],
      }),
  },
}))
vi.mock('../../stores/useWorkflowStore', () => ({
  default: (sel: (s: { form: string }) => unknown) => sel({ form: '' }),
}))
vi.mock('./common/AgentInputsMappingSection', () => ({
  default: () => <div data-testid='stub-mapping'>Data Integration stub</div>,
}))
vi.mock('./common/AgentTestRun', () => ({ default: () => <div /> }))
vi.mock('./common/ConnectionsRouting', () => ({
  default: ({ parts }: { parts?: Record<string, boolean> }) => (
    <div data-testid={`stub-conn-${JSON.stringify(parts)}`} />
  ),
}))

afterEach(cleanup)

describe('AgentNodeSettingsPanel layout', () => {
  it('lists the sections in the legacy order', () => {
    renderWithProviders(
      <AgentNodeSettingsPanel
        node={{ data: {}, id: 'n1', position: { x: 0, y: 0 } } as Node}
      />,
    )
    const html = document.body.innerHTML
    const order = [
      'Basic Setup',
      '>Instruction<',
      '>Skill<',
      '>Knowledge<',
      '>Tables<',
      '>Checks<',
      'stub-conn-{&quot;dataIntegration&quot;:false,&quot;requestPage&quot;:true',
      'Data Integration stub',
      'stub-conn-{&quot;dataIntegration&quot;:true',
      'Scoring &amp; Thresholds',
      'stub-conn-{&quot;dataIntegration&quot;:false,&quot;requestPage&quot;:false,&quot;routing&quot;:true',
    ]
    const at = order.map((o) => html.indexOf(o))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('shows the agent-wide warning with the save bar and keeps the node note on the node', () => {
    renderWithProviders(
      <AgentNodeSettingsPanel
        node={{ data: {}, id: 'n1', position: { x: 0, y: 0 } } as Node}
      />,
    )
    expect(screen.getByTestId('agent-used-by').textContent).toContain(
      'Used by 3 workflows',
    )
    expect(screen.getByTestId('agent-unsaved')).toBeTruthy()
    fireEvent.click(screen.getByText('Instruction'))
    const note = screen.getByLabelText(
      'Note for this node',
    ) as HTMLTextAreaElement
    expect(note.value).toBe('node only')
    fireEvent.change(note, { target: { value: 'changed' } })
    expect(update).toHaveBeenCalled()
  })

  it('shows what exists today in Knowledge, Tables and Checks', async () => {
    renderWithProviders(
      <AgentNodeSettingsPanel
        node={{ data: {}, id: 'n1', position: { x: 0, y: 0 } } as Node}
      />,
    )
    fireEvent.click(screen.getByText('Knowledge'))
    fireEvent.click(screen.getByText('Tables'))
    fireEvent.click(screen.getByText('Checks'))
    expect(await screen.findByTestId('agent-doc-Guide.pdf')).toBeTruthy()
    expect(
      (await screen.findByTestId('agent-table-limits')).textContent,
    ).toContain('4 rows')
    expect(screen.getByTestId('agent-validator-price_ok')).toBeTruthy()
  })
})

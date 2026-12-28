import { ReactFlowProvider } from '@xyflow/react'
// @vitest-environment jsdom
import type { Node } from '@xyflow/react'
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import installed from '@/api/v6/__fixtures__/installedAgentDraft.json'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import { createAgentNode } from '../../utils/agentNode'
import AgentNodeSettingsPanel from './AgentNodeSettingsPanel'

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
const published = vi.hoisted(() => ({
  data: [{ managed: false, name: 'Parts Quote', slug: 'parts-quote' }],
}))
vi.mock('@/api/axios', () => ({ axiosV6: http }))
vi.mock('../../../../api/axios', () => ({ axiosV6: http }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

const update = vi.fn()
vi.mock('../agent/useAgentStepFacts', () => ({
  default: () => ({ otherWorkflows: null, previousStep: '' }),
}))
vi.mock('../agent/useAgentNode', () => ({
  default: () => ({
    agent: {
      ...createAgentNode('parts-quote'),
      inputs: { nodeNote: 'node only' },
    },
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
  agentBuilderKeys: { versions: (s: string) => ['v', s] },
  usePublishedAgents: () => published,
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
  default: () => <div>Data Integration stub</div>,
}))
vi.mock('./common/run-panel/AgentRunPanel', () => ({ default: () => <div /> }))
vi.mock('./common/AgentMastersTable', () => ({ default: () => null }))
vi.mock('./common/ConnectionsRouting', () => ({
  default: ({ parts }: { parts?: Record<string, boolean> }) => (
    <div data-testid={`stub-conn-${JSON.stringify(parts)}`} />
  ),
}))

const node = { data: {}, id: 'n1', position: { x: 0, y: 0 } } as Node
const instructionBox = () =>
  screen
    .getByTestId('agent-instruction')
    .querySelector('textarea') as HTMLTextAreaElement
const mount = () => renderWithProviders(<AgentNodeSettingsPanel node={node} />)

// The agent has loaded once its instruction text is in the Instruction section (opens that section).
const loaded = async () => {
  fireEvent.click(screen.getByText('Instruction'))
  await waitFor(() =>
    expect(instructionBox().value).toContain('Never guess a price'),
  )
}

beforeEach(() => {
  http.get.mockImplementation((url: string) =>
    url.endsWith('/history')
      ? Promise.resolve({
          data: {
            versions: [{ id: 'a', live: true, number: 5, state: 'published' }],
          },
        })
      : Promise.resolve({ data: installed }),
  )
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  published.data = [
    { managed: false, name: 'Parts Quote', slug: 'parts-quote' },
  ]
})

describe('AgentNodeSettingsPanel with an agent released by EZOFIS', () => {
  it('loads its text so the tenant can edit it, like any other agent', async () => {
    published.data = [
      { managed: true, name: 'Parts Quote', slug: 'parts-quote' },
    ]
    mount()
    await loaded()
    expect(screen.queryByTestId('agent-managed')).toBeNull()
    expect(instructionBox().disabled).toBe(false)
    expect(document.body.innerHTML).toContain('>Skill<')
    expect(
      screen.queryByText(/EZOFIS provides and updates this agent/),
    ).toBeNull()
    const note = screen.getByLabelText(
      'Note for this node',
    ) as HTMLTextAreaElement
    expect(note.value).toBe('node only')
  })
})

describe('AgentNodeSettingsPanel layout', () => {
  it('lists the sections in the legacy order', async () => {
    mount()
    await loaded()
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
})

describe('AgentNodeSettingsPanel OCR setting', () => {
  it('shows OCR on for a node without the setting and turns it off on the node', async () => {
    mount()
    await loaded()
    expect(screen.getByText('Read images and scanned PDFs (OCR)')).toBeTruthy()
    const toggle = screen.getByLabelText(
      'Read images and scanned PDFs (OCR)',
    ) as HTMLInputElement
    expect(toggle.checked).toBe(true)
    fireEvent.click(toggle)
    const change = update.mock.calls.at(-1)?.[0] as (
      prev: ReturnType<typeof createAgentNode>,
    ) => ReturnType<typeof createAgentNode>
    const next = change(createAgentNode('parts-quote'))
    expect(next.inputs?.ocr).toBe('off')
    expect(next.inputs?.nodeNote).toBe('')
  })
})

describe('AgentNodeSettingsPanel with an installed agent (directory form: skills, rules, documents, tables)', () => {
  it('shows the real instruction text, with the node note kept on the node', async () => {
    mount()
    await loaded()
    const boxes = [instructionBox()]
    expect(boxes[0].value).toContain('Never guess a price; look it up.')
    const note = screen.getByLabelText(
      'Note for this node',
    ) as HTMLTextAreaElement
    expect(note.value).toBe('node only')
    fireEvent.change(note, { target: { value: 'changed' } })
    expect(update).toHaveBeenCalled()
  })

  it('shows all skills and rules, not "No skills yet"', async () => {
    mount()
    await loaded()
    fireEvent.click(screen.getByText('Skill'))
    expect(
      screen
        .getByTestId('agent-skill-list')
        .querySelectorAll(
          '[data-testid^="agent-skill-"]:not([data-testid$="import"])',
        ).length,
    ).toBe(11)
    expect(
      screen
        .getByTestId('agent-rule-list')
        .querySelectorAll(
          '[data-testid^="agent-rule-"]:not([data-testid$="import"]):not([data-testid$="import"])',
        ).length,
    ).toBe(6)
    expect(screen.queryByText(/No skills yet/)).toBeNull()
    expect(screen.queryByText(/No rules yet/)).toBeNull()
  })

  it('shows the documents and tables the agent has (editors, loaded from the data API)', async () => {
    mount()
    await loaded()
    fireEvent.click(screen.getByText('Knowledge'))
    fireEvent.click(screen.getByText('Tables'))
    expect(await screen.findByTestId('agent-doc-Guide.pdf')).toBeTruthy()
    expect(
      // the count sits beside the name button, in the same header row
      (await screen.findByTestId('agent-table-limits')).parentElement
        ?.textContent,
    ).toContain('4 rows')
  })

  it('names the workflows that will change before Save', async () => {
    mount()
    // Shown with Save once the agent itself is changed (the panel is clean otherwise).
    expect(screen.queryByTestId('agent-used-by')).toBeNull()
    await loaded()
    fireEvent.change(instructionBox(), { target: { value: 'New text' } })
    const banner = await screen.findByTestId('agent-used-by')
    expect(banner.textContent).toContain(
      'Used by 2 workflows (Order intake, Order intake (copy))',
    )
    expect(banner.textContent).toContain('pinned')
  })

  it('shows an error everywhere instead of an empty state when loading fails', async () => {
    http.get.mockRejectedValue({ response: { status: 500 } })
    mount()
    await screen.findByTestId('agent-load-error')
    fireEvent.click(screen.getByText('Instruction'))
    fireEvent.click(screen.getByText('Skill'))
    fireEvent.click(screen.getByText('Knowledge'))
    fireEvent.click(screen.getByText('Tables'))
    expect(screen.getAllByTestId('agent-section-error')).toHaveLength(4)
    expect(screen.queryByTestId('agent-instruction-size')).toBeNull()
    expect(screen.getAllByText(/could not be loaded/i).length).toBeGreaterThan(
      0,
    )
    expect(screen.queryByText(/No skills yet/)).toBeNull()
    expect(screen.queryByText(/has no documents yet/)).toBeNull()
    expect(screen.queryByText(/has no tables yet/)).toBeNull()
    expect(screen.queryByTestId('agent-save-bar')).toBeNull()
  })

  it('retries the load from the error box', async () => {
    http.get.mockRejectedValueOnce({ response: { status: 500 } })
    mount()
    await screen.findByTestId('agent-load-error')
    fireEvent.click(
      within(screen.getByTestId('agent-load-error')).getByText('Try again'),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('agent-load-error')).toBeNull(),
    )
  })

  it('saves an edited instruction with the ETag it read', async () => {
    http.put.mockResolvedValue({
      data: {
        etag: 'v6-aa',
        live: true,
        outcome: 'published',
        version: { number: 6 },
      },
    })
    mount()
    await loaded()
    fireEvent.change(instructionBox(), {
      target: { value: 'New text' },
    })
    fireEvent.click(screen.getByText('Save'))
    await waitFor(() =>
      expect(http.put).toHaveBeenCalledWith(
        '/agent-builder/agents/parts-quote/draft/sections/instructions',
        { etag: 'v5-0123456789abcdef', value: 'New text' },
      ),
    )
    expect((await screen.findByTestId('agent-save-status')).textContent).toBe(
      'Saved, live (v6)',
    )
  })

  it('shows the conflict message when someone else saved first', async () => {
    http.put.mockRejectedValue({
      response: { data: { error: 'stale_etag' }, status: 409 },
    })
    mount()
    await loaded()
    fireEvent.change(instructionBox(), {
      target: { value: 'New text' },
    })
    fireEvent.click(screen.getByText('Save'))
    expect(
      (await screen.findByTestId('agent-save-conflict')).textContent,
    ).toContain('Someone else changed this agent')
  })
})

describe('AgentNodeSettingsPanel: "Save step" and unsaved agent changes', () => {
  const chrome = () => ({
    icon: 'lucide:bot',
    onCancel: vi.fn(),
    onClose: vi.fn(),
    onRename: vi.fn(),
    onSave: vi.fn(),
    title: 'AP step',
  })
  const mountWith = (c: ReturnType<typeof chrome>) =>
    renderWithProviders(
      // The shell's cards read the canvas (React Flow), as on the real builder page.
      <ReactFlowProvider>
        <AgentNodeSettingsPanel chrome={c} node={node} />
      </ReactFlowProvider>,
    )
  const openInstructions = async () => {
    fireEvent.click(screen.getByRole('tab', { name: /^Agent/ }))
    const section = await screen.findByTestId('agent-instruction')
    await within(section).findByText(/Never guess a price/)
    fireEvent.click(within(section).getByRole('button', { name: 'Edit' }))
    await waitFor(() => expect(instructionBox()).toBeTruthy())
  }

  it('saves the step at once when the agent is unchanged', async () => {
    const c = chrome()
    mountWith(c)
    await openInstructions()
    fireEvent.click(screen.getByText('Save step'))
    expect(c.onSave).toHaveBeenCalledTimes(1)
  })

  it('greys out Save step while the agent has unsaved changes, and warns before closing', async () => {
    const c = chrome()
    mountWith(c)
    await openInstructions()
    fireEvent.change(instructionBox(), { target: { value: 'New text' } })

    expect(screen.getByTestId('save-blocked-reason').textContent).toBe(
      'Save the agent changes first (Agent tab).',
    )
    const save = screen.getByText('Save step').closest('button')!
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(c.onSave).not.toHaveBeenCalled()
    expect(http.put).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('Close settings'))
    expect(
      await screen.findByText('Your changes to the agent are not saved yet'),
    ).toBeTruthy()
    fireEvent.click(screen.getByText('Go back and save them'))
    expect(c.onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByLabelText('Close settings'))
    fireEvent.click(await screen.findByText('Continue without them'))
    expect(c.onClose).toHaveBeenCalledTimes(1)
  })
})

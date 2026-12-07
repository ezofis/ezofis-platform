// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolsData } from '@/api/v6/agentTools'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentToolsSection from './AgentToolsSection'

const api = vi.hoisted(() => ({
  get: vi.fn(),
  remove: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentTools')>()),
  agentToolsApi: api,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const data: ToolsData = {
  builtin: [
    {
      description: 'Finish the task.',
      enabled: true,
      implemented: true,
      kind: 'builtin',
      name: 'submit_output',
      required: false,
    },
  ],
  editor: {
    functions: [
      { example: 'double(x)', help: 'To a decimal number.', name: 'double' },
    ],
    limits: {},
    refused_words: [],
    rule_modes: ['first', 'all'],
    sandbox: 'sandbox',
    step_kinds: ['calc', 'lookup', 'rules'],
    tables: [
      {
        columns: ['category', 'limit'],
        key_columns: ['category'],
        name: 'limits',
      },
    ],
    value_types: ['string', 'number', 'integer', 'boolean'],
  },
  etag: 'v3-aa',
  formula: [
    {
      description: 'Check an amount against its category limit.',
      inputs: [
        { name: 'amount', required: true, type: 'number' },
        { name: 'category', required: true, type: 'string' },
      ],
      name: 'budget_check',
      required: true,
      result: [
        { expr: 'within ? "ok" : "over"', name: 'status', type: 'string' },
      ],
      steps: [
        { id: 'limit_row', key: 'category', kind: 'lookup', table: 'limits' },
        {
          expr: 'limit_row.found && amount <= double(limit_row.row.limit)',
          id: 'within',
          kind: 'calc',
        },
      ],
    },
  ],
  other_kinds: [
    {
      help: 'Call an approved web address.',
      kind: 'http',
      label: 'Web service',
      status: 'coming_soon',
    },
    {
      help: 'Ask another agent.',
      kind: 'agent',
      label: 'Another agent',
      status: 'coming_soon',
    },
  ],
}

async function open() {
  api.get.mockResolvedValue(data)
  renderWithProviders(<AgentToolsSection slug='toy' />)
  fireEvent.click(screen.getByText('Tools'))
  await screen.findByTestId('agent-formula-budget_check')
}

describe('AgentToolsSection', () => {
  it('lists formula tools, built-in tools, and the other kinds without a coming-soon label', async () => {
    await open()
    expect(
      screen.getByText('Takes amount, category; gives status.'),
    ).toBeTruthy()
    expect(screen.getByText('Required')).toBeTruthy()
    expect(screen.getByTestId('agent-builtin-submit_output')).toBeTruthy()
    expect(
      screen.getByTestId('agent-tool-kind-http').textContent,
    ).not.toContain('Coming soon')
    expect(
      screen.getByTestId('agent-tool-kind-agent').textContent,
    ).not.toContain('Coming soon')
  })

  it('tries a tool on sample inputs with typed values and shows the answer and the plain steps', async () => {
    await open()
    api.test.mockResolvedValue({
      error: null,
      explanation: [
        'Looked up travel in limits: found',
        'Worked out within = false',
      ],
      ok: true,
      ran: true,
      result: { status: 'over' },
      valid: true,
    })
    fireEvent.click(screen.getByText('budget_check'))
    await screen.findByTestId('formula-dialog')
    const tester = screen.getByTestId('formula-tester')
    const boxes = tester.querySelectorAll('input')
    fireEvent.change(boxes[0], { target: { value: '6000' } })
    fireEvent.change(boxes[1], { target: { value: 'travel' } })
    fireEvent.click(screen.getByTestId('formula-test-run'))
    expect(
      (await screen.findByTestId('formula-test-value-status')).textContent,
    ).toBe('over')
    expect(screen.getByText('Looked up travel in limits: found')).toBeTruthy()
    const [slug, tool, inputs] = api.test.mock.calls[0]
    expect(slug).toBe('toy')
    expect(tool.name).toBe('budget_check')
    expect(inputs).toEqual({ amount: 6000, category: 'travel' })
  })

  it('does not call the tester when a sample value is not a number', async () => {
    await open()
    fireEvent.click(screen.getByText('budget_check'))
    await screen.findByTestId('formula-dialog')
    const boxes = screen.getByTestId('formula-tester').querySelectorAll('input')
    fireEvent.change(boxes[0], { target: { value: 'lots' } })
    fireEvent.change(boxes[1], { target: { value: 'travel' } })
    fireEvent.click(screen.getByTestId('formula-test-run'))
    expect(await screen.findByText(/amount must be a number/)).toBeTruthy()
    expect(api.test).not.toHaveBeenCalled()
  })

  it('saves an edited tool with the ETag and the required flag, and says the version is live', async () => {
    await open()
    api.save.mockResolvedValue({
      etag: 'v4-bb',
      live: true,
      outcome: 'published',
    })
    fireEvent.click(screen.getByText('budget_check'))
    await screen.findByTestId('formula-dialog')
    fireEvent.change(screen.getByLabelText('What it does'), {
      target: { value: 'Check an amount against the spending limit.' },
    })
    fireEvent.click(screen.getByTestId('formula-save'))
    await waitFor(() => expect(api.save).toHaveBeenCalled())
    const [slug, original, etag, tool, required] = api.save.mock.calls[0]
    expect([slug, original, etag, required]).toEqual([
      'toy',
      'budget_check',
      'v3-aa',
      true,
    ])
    expect(tool.description).toBe('Check an amount against the spending limit.')
    expect(tool.steps).toHaveLength(2)
    expect(await screen.findByTestId('agent-tools-saved')).toBeTruthy()
  })

  it('stops a formula that reaches for files or the network before asking the server', async () => {
    await open()
    fireEvent.click(screen.getByText('budget_check'))
    await screen.findByTestId('formula-dialog')
    fireEvent.change(
      screen.getByTestId('formula-result-0-expr').querySelector('textarea')!,
      {
        target: { value: 'open("/etc/passwd")' },
      },
    )
    expect(screen.getByTestId('formula-sandbox-warning').textContent).toContain(
      'cannot read files',
    )
    fireEvent.click(screen.getByTestId('formula-save'))
    expect(
      (await screen.findByTestId('formula-problems')).textContent,
    ).toContain('"open" is not allowed')
    expect(api.save).not.toHaveBeenCalled()
  })

  it('shows the server issues when a save is refused', async () => {
    await open()
    const { ToolsValidationError } = await import('@/api/v6/agentTools')
    api.save.mockRejectedValue(
      new ToolsValidationError([
        {
          message: "undeclared reference to 'x'",
          path: 'custom_tools[budget_check].result[0].expr',
        },
      ]),
    )
    fireEvent.click(screen.getByText('budget_check'))
    await screen.findByTestId('formula-dialog')
    fireEvent.click(screen.getByTestId('formula-save'))
    expect((await screen.findByTestId('formula-issues')).textContent).toContain(
      "undeclared reference to 'x'",
    )
  })

  it('deletes a tool after confirming', async () => {
    await open()
    api.remove.mockResolvedValue({
      etag: 'v4-bb',
      live: true,
      outcome: 'published',
    })
    fireEvent.click(screen.getByLabelText('Delete tool'))
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() =>
      expect(api.remove).toHaveBeenCalledWith('toy', 'budget_check', 'v3-aa'),
    )
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChecksEditorData } from '@/api/v6/agentChecks'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import type { AgentNodeSettings } from '../../../utils/agentNode'
import AgentChecksEditor from './AgentChecksEditor'

const api = vi.hoisted(() => ({
  compile: vi.fn(),
  editor: vi.fn(),
  samples: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentChecks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentChecks')>()),
  agentChecksApi: api,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const CEL = 'quotes.all(q, q.lines.all(l, money(l.line_total) == 1))'
const data: ChecksEditorData = {
  checks: [
    {
      expect: CEL,
      id: 'Q1-LINE-TOTAL',
      message: 'line_total must be qty x unit_price.',
      plain: {
        kind: 'advanced',
        source: 'shipped',
        text: 'Each line total must equal quantity times unit price.',
      },
      severity: 'error',
    },
    {
      builder: {
        params: { field: 'output.ship_to' },
        template: 'text_not_empty',
        v: 1,
      },
      expect: 'has(output.ship_to)',
      id: 'SHIP-TO',
      name: 'Ship-to present',
      plain: {
        kind: 'builder',
        source: 'builder',
        text: 'Ship to must not be empty.',
      },
      severity: 'warn',
    },
  ],
  etag: 'v3-aa',
  fields: [
    {
      array: false,
      in_array: null,
      label: 'ship to',
      path: 'ship_to',
      relative: 'ship_to',
      type: 'string',
    },
  ],
  operators: [{ id: 'eq', label: 'is', needs_value: true }],
  tables: [],
  templates: [
    {
      id: 'text_not_empty',
      params: [{ name: 'field', type: 'field' }],
      sentence: '',
      title: 'Text is not empty',
    },
  ],
}
const agent = {
  agentSlug: 'toy',
  validatorOverrides: {},
} as unknown as AgentNodeSettings

function mount(update = vi.fn()) {
  api.editor.mockResolvedValue(data)
  api.samples.mockResolvedValue({ runs: [], test_cases: [] })
  api.compile.mockResolvedValue({
    issues: [],
    ok: true,
    summary: 'Ship to must not be empty.',
  })
  renderWithProviders(
    <AgentChecksEditor agent={agent} slug='toy' update={update} />,
  )
  return update
}

describe('AgentChecksEditor', () => {
  it('lists checks with severity and plain words, and shows no expression until a check is opened', async () => {
    mount()
    expect(
      await screen.findByText(
        'Each line total must equal quantity times unit price.',
      ),
    ).toBeTruthy()
    expect(screen.getByText('Ship-to present')).toBeTruthy()
    expect(screen.getAllByText('Advanced').length).toBeGreaterThan(0)
    expect(document.body.textContent).not.toContain('money(l.line_total)')
    fireEvent.click(screen.getByText('Q1-LINE-TOTAL'))
    const box = (await screen.findByDisplayValue(CEL)) as HTMLTextAreaElement
    expect(box.value).toBe(CEL)
  })

  it('keeps the per-node severity switch for a warning', async () => {
    const update = mount()
    await screen.findByText('Ship-to present')
    const row = screen.getByTestId('agent-validator-SHIP-TO')
    fireEvent.click(
      row.querySelector('input[type=checkbox]') as HTMLInputElement,
    )
    expect(update).toHaveBeenCalled()
    const next = update.mock.calls[0][0](agent)
    expect(next.validatorOverrides).toEqual({ 'SHIP-TO': 'error' })
  })

  it('adds a check, saves the list without the reading, and reports the result', async () => {
    mount()
    api.save.mockResolvedValue({
      etag: 'v4-bb',
      live: true,
      outcome: 'published',
    })
    await screen.findByText('Ship-to present')
    fireEvent.click(screen.getByText('Add a custom check'))
    const name = await screen.findByLabelText('Name')
    fireEvent.change(name, { target: { value: 'Freight set' } })
    fireEvent.change(screen.getByLabelText(/Expression/), {
      target: { value: 'freight in [0, 375]' },
    })
    fireEvent.click(await screen.findByText('Save checks'))
    await waitFor(() => expect(api.save).toHaveBeenCalled())
    const [slug, etag, checks] = api.save.mock.calls[0]
    expect(slug).toBe('toy')
    expect(etag).toBe('v3-aa')
    expect(checks).toHaveLength(3)
    expect(checks[2]).toMatchObject({
      expect: 'freight in [0, 375]',
      name: 'Freight set',
    })
  })

  it('tests a check on a pasted answer and shows the explanation', async () => {
    mount()
    api.test.mockResolvedValue({
      evidence: [
        {
          failing: true,
          values: [{ label: 'qty', value: 2 }],
          where: 'orders #1',
        },
      ],
      explanation: 'Failed: For every row of orders: a must equal b.',
      outcome: 'failed',
      passed: false,
      valid: true,
    })
    fireEvent.click(await screen.findByText('Ship-to present'))
    fireEvent.click(await screen.findByText('Choose something to test on'))
    fireEvent.click(await screen.findByText('Paste an answer (JSON)'))
    fireEvent.change(await screen.findByTestId('agent-check-paste'), {
      target: { value: '{"ship_to":""}' },
    })
    fireEvent.click(screen.getByText('Run test'))
    expect(
      await screen.findByText(/Failed: For every row of orders/),
    ).toBeTruthy()
    expect(screen.getByText(/orders #1/)).toBeTruthy()
    expect(api.test.mock.calls[0][1].output).toEqual({ ship_to: '' })
  })
})

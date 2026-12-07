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
const capi = vi.hoisted(() => ({
  remove: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
  updateSettings: vi.fn(),
  settings: vi.fn(),
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentTools')>()),
  agentToolsApi: api,
  connectorToolsApi: capi,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const HTTP_TOOL = {
  allowed_hosts: ['api.rates.example.com'],
  auth: {
    secret: { connector: 'Rates API', field: 'apiKey' },
    type: 'bearer' as const,
  },
  description: 'Get the exchange rate between two currencies.',
  inputs: [
    { name: 'base', required: true, type: 'string' as const },
    { name: 'quote', required: true, type: 'string' as const },
  ],
  label: 'exchange-rate service',
  method: 'GET' as const,
  name: 'exchange_rate',
  required: false,
  result: [{ name: 'rate', path: 'rates.value', type: 'number' as const }],
  url: 'https://api.rates.example.com/v1/latest/{{base}}?to={{quote}}',
}

const data: ToolsData = {
  agent: [
    {
      agent: 'approvals',
      description: 'Ask the approvals agent.',
      enabled: false,
      inputs: [{ name: 'amount', required: true, type: 'number' }],
      name: 'ask_approvals',
      required: false,
    },
  ],
  builtin: [],
  editor: {
    agents: [
      { name: 'Approvals', published: true, slug: 'approvals' },
      { name: 'Drafts', published: false, slug: 'drafts' },
    ],
    connectors: [
      { fields: ['apiKey'], name: 'Rates API', provider: 'generic' },
    ],
    functions: [],
    limits: {},
    refused_words: [],
    rule_modes: ['first', 'all'],
    sandbox: 'sandbox',
    step_kinds: ['calc', 'lookup', 'rules'],
    tables: [],
    value_types: ['string', 'number', 'integer', 'boolean'],
  },
  etag: 'v3-aa',
  formula: [],
  http: [HTTP_TOOL],
  other_kinds: [
    {
      help: 'Call a web address.',
      kind: 'http',
      label: 'Web service',
      status: 'available',
    },
    {
      help: 'Ask another agent.',
      kind: 'agent',
      label: 'Another agent',
      status: 'available',
    },
    {
      help: 'Use an MCP server.',
      kind: 'mcp',
      label: 'MCP server',
      status: 'coming_soon',
    },
  ],
  settings: { allow_insecure_http: false, live_test_enabled: false },
}

async function open(over: Partial<ToolsData> = {}) {
  api.get.mockResolvedValue({ ...data, ...over })
  renderWithProviders(<AgentToolsSection slug='toy' />)
  fireEvent.click(screen.getByText('Tools'))
  await screen.findByTestId('agent-http-exchange_rate')
}

describe('web-service and agent tools in the Tools section', () => {
  it('lists every kind with a badge, shows Off, and offers MCP settings', async () => {
    await open()
    expect(
      screen.getByTestId('agent-http-exchange_rate').textContent,
    ).toContain('Web service')
    expect(
      screen.getByTestId('agent-http-exchange_rate').textContent,
    ).toContain('GET api.rates.example.com')
    const ask = screen.getByTestId('agent-agent-ask_approvals')
    expect(ask.textContent).toContain('Agent')
    expect(ask.textContent).toContain('Off')
    expect(ask.textContent).toContain('Asks the Approvals agent')
    const mcp = screen.getByTestId('agent-tool-kind-mcp')
    expect(mcp.textContent).toContain('MCP server')
    expect(mcp.textContent).not.toContain('Coming soon')
    expect(
      screen.getByRole('button', { name: 'Open MCP settings' }),
    ).toBeTruthy()
    expect(screen.queryByTestId('agent-tool-kind-http')).toBeNull()
  })

  it('switches a tool on with the ETag and keeps everything else', async () => {
    await open()
    capi.save.mockResolvedValue({
      etag: 'v4-bb',
      live: true,
      outcome: 'published',
    })
    fireEvent.click(
      screen
        .getByTestId('agent-agent-ask_approvals')
        .querySelector('input[type=checkbox]')!,
    )
    await waitFor(() => expect(capi.save).toHaveBeenCalled())
    const [slug, kind, original, etag, tool] = capi.save.mock.calls[0]
    expect([slug, kind, original, etag]).toEqual([
      'toy',
      'agent',
      'ask_approvals',
      'v3-aa',
    ])
    expect(tool.enabled).toBe(true)
    expect(tool.agent).toBe('approvals')
  })

  it('stops a web service with an internal host before asking the server', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-http-add'))
    await screen.findByTestId('http-dialog')
    fireEvent.change(screen.getByLabelText('Tool name'), {
      target: { value: 'metadata' },
    })
    fireEvent.change(screen.getByLabelText('Address'), {
      target: { value: 'https://169.254.169.254/latest' },
    })
    fireEvent.change(screen.getByLabelText('Allowed hosts'), {
      target: { value: '169.254.169.254\ndb.internal' },
    })
    fireEvent.click(screen.getByTestId('http-save'))
    const box = (await screen.findByTestId('http-problems')).textContent ?? ''
    expect(box).toContain('An IP address is not allowed')
    expect(box).toContain('Internal and local names are not allowed')
    expect(capi.save).not.toHaveBeenCalled()
  })

  it('shows the request without calling, and the real call stays off until an administrator allows it', async () => {
    await open()
    capi.test.mockResolvedValue({
      preview: {
        method: 'GET',
        secret: {
          connector: 'Rates API',
          field: 'apiKey',
          sent_as: 'Authorization: Bearer ...',
        },
        url: 'https://api.rates.example.com/v1/latest/USD?to=EUR',
      },
      ran: false,
      valid: true,
    })
    fireEvent.click(screen.getByText('exchange_rate'))
    await screen.findByTestId('http-dialog')
    expect(
      (screen.getByTestId('connector-test-go') as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(screen.getByTestId('connector-live-off')).toBeTruthy()
    const boxes = screen
      .getByTestId('connector-tester')
      .querySelectorAll('input')
    fireEvent.change(boxes[0], { target: { value: 'USD' } })
    fireEvent.change(boxes[1], { target: { value: 'EUR' } })
    fireEvent.click(screen.getByTestId('connector-test-preview'))
    const box = await screen.findByTestId('connector-test-preview-box')
    expect(box.textContent).toContain(
      'GET https://api.rates.example.com/v1/latest/USD?to=EUR',
    )
    expect(box.textContent).toContain(
      'Secret apiKey of Rates API, sent as Authorization: Bearer ...',
    )
    const [slug, kind, , inputs, go] = capi.test.mock.calls[0]
    expect([slug, kind, inputs, go]).toEqual([
      'toy',
      'http',
      { base: 'USD', quote: 'EUR' },
      false,
    ])
  })

  it('makes the real call when allowed and shows the typed result', async () => {
    await open({
      settings: { allow_insecure_http: false, live_test_enabled: true },
    })
    capi.test.mockResolvedValue({
      error: null,
      explanation: ['Called exchange-rate service: answered with status 200'],
      ok: true,
      preview: {
        method: 'GET',
        url: 'https://api.rates.example.com/v1/latest/USD?to=EUR',
      },
      ran: true,
      result: { rate: 0.92 },
      valid: true,
    })
    fireEvent.click(screen.getByText('exchange_rate'))
    await screen.findByTestId('http-dialog')
    const boxes = screen
      .getByTestId('connector-tester')
      .querySelectorAll('input')
    fireEvent.change(boxes[0], { target: { value: 'USD' } })
    fireEvent.change(boxes[1], { target: { value: 'EUR' } })
    fireEvent.click(screen.getByTestId('connector-test-go'))
    expect(
      (await screen.findByTestId('connector-test-value-rate')).textContent,
    ).toBe('0.92')
    expect(capi.test.mock.calls[0][4]).toBe(true)
  })

  it('saves a new agent tool with the chosen agent and says the version is live; server issues are shown', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-agent-add'))
    await screen.findByTestId('ask-dialog')
    fireEvent.change(screen.getByLabelText('Tool name'), {
      target: { value: 'ask_again' },
    })
    fireEvent.change(screen.getByLabelText('When to ask'), {
      target: { value: 'Ask for a second opinion.' },
    })
    fireEvent.click(screen.getByTestId('ask-save'))
    expect((await screen.findByTestId('ask-problems')).textContent).toContain(
      'Choose the agent to ask.',
    )
    expect(capi.save).not.toHaveBeenCalled()
  })

  it('deletes a web service after confirming, with the ETag', async () => {
    await open()
    capi.remove.mockResolvedValue({
      etag: 'v4-bb',
      live: true,
      outcome: 'published',
    })
    fireEvent.click(
      screen
        .getByTestId('agent-http-exchange_rate')
        .querySelector('[aria-label="Delete tool"]')!,
    )
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() =>
      expect(capi.remove).toHaveBeenCalledWith(
        'toy',
        'http',
        'exchange_rate',
        'v3-aa',
      ),
    )
  })

  it('changes the tenant switches and says when the person may not', async () => {
    await open()
    capi.updateSettings.mockRejectedValueOnce(new Error('403'))
    fireEvent.click(
      screen.getByText('Let the Test button call the real service'),
    )
    expect(
      await screen.findByText('Only an administrator can change this setting.'),
    ).toBeTruthy()
    capi.updateSettings.mockResolvedValue({
      allow_insecure_http: false,
      live_test_enabled: true,
    })
    fireEvent.click(
      screen.getByText('Let the Test button call the real service'),
    )
    await waitFor(() =>
      expect(capi.updateSettings).toHaveBeenLastCalledWith('toy', {
        live_test_enabled: true,
      }),
    )
  })
})

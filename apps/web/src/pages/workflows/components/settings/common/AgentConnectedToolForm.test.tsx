// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolsData } from '@/api/v6/agentTools'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import {
  connectedToolName,
  newConnectedTool,
  recordRows,
} from '../../../utils/agentConnectedToolsModel'
import AgentToolsSection from './AgentToolsSection'

const { CONN, connected, OLD, signIn, toast, tools } = vi.hoisted(() => ({
  CONN: '0e0e0e0e-1111-2222-3333-444444444444',
  connected: { remove: vi.fn(), save: vi.fn(), test: vi.fn() },
  OLD: '1d1d1d1d-1111-2222-3333-444444444444',
  signIn: {
    authorize: vi.fn(),
    open: vi.fn(),
    send: vi.fn(),
  },
  toast: vi.fn(),
  tools: { get: vi.fn(), remove: vi.fn(), save: vi.fn(), test: vi.fn() },
}))
vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentTools')>()),
  agentToolsApi: tools,
  connectedToolsApi: connected,
}))
vi.mock('@/api/connector', () => ({
  default: { authorizeOAuth: signIn.authorize },
}))
vi.mock('@/lib/connectorOAuthReturn', () => ({
  cancelSignInTab: vi.fn(),
  openSignInTab: signIn.open,
  sendSignInTab: signIn.send,
  prepareSignInTab: () => ({ id: 's1', successRedirectUrl: '/auth' }),
  watchSignInTabResults: () => () => undefined,
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: toast }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))
// The dropdown itself is covered elsewhere: here only what it is given and what picking does.
vi.mock('@/components/base/inputs/InputSelect', () => ({
  default: ({
    label,
    options,
    placeholder,
    value,
    onChange,
  }: {
    label?: string
    options: { description?: string; id: string; name: string }[]
    placeholder?: string
    value: { name: string } | null
    onChange: (o: unknown) => void
  }) => (
    <div data-testid={`select-${label}`}>
      <span data-testid='value'>{value?.name ?? placeholder}</span>
      {options.map((o) => (
        <button key={o.id} type='button' onClick={() => onChange(o)}>
          {`${o.name} | ${o.description ?? ''}`}
        </button>
      ))}
    </div>
  ),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const SAVED = {
  action: 'find_purchase_order',
  connection_id: CONN,
  enabled: true,
  label: 'QuickBooks purchase orders',
  master: 'po_master',
  name: 'quickbooks_po_master',
  system: 'QUICKBOOKS',
}

const data = (over: Partial<ToolsData> = {}): ToolsData => ({
  agent: [],
  builtin: [],
  connected: [],
  editor: {
    connections: [
      {
        connected: false,
        id: OLD,
        name: 'Old QuickBooks',
        system: 'QUICKBOOKS',
      },
      {
        connected: true,
        id: CONN,
        name: 'QuickBooks sandbox',
        system: 'QUICKBOOKS',
      },
    ],
    functions: [],
    limits: {},
    masters: [
      { description: 'One entry per purchase order.', name: 'po_master' },
      { description: 'One entry per supplier.', name: 'vendor_master' },
    ],
    refused_words: [],
    rule_modes: [],
    sandbox: '',
    step_kinds: [],
    systems: [
      {
        actions: [
          {
            action: 'find_purchase_order',
            entity: 'purchase_order',
            key_fields: ['PO Number'],
            label: 'Find purchase order',
          },
        ],
        code: 'QUICKBOOKS',
        name: 'QuickBooks',
      },
    ],
    tables: [],
    value_types: [],
  },
  etag: 'v3-aa',
  formula: [],
  http: [],
  other_kinds: [],
  ...over,
})

const saved = { etag: 'v4-bb', live: true, outcome: 'published' as const }

async function open(d = data()) {
  tools.get.mockResolvedValue(d)
  renderWithProviders(<AgentToolsSection slug='ap-invoice' />)
  fireEvent.click(screen.getByText('Tools'))
  await screen.findByTestId('agent-connected-add')
}

describe('connected-system tools in the Tools section', () => {
  it('lists a saved tool with its system icon, kind and the connection it reads from', async () => {
    await open(data({ connected: [SAVED] }))
    const row = screen.getByTestId('agent-connected-quickbooks')
    expect(row.textContent).toContain('Connected system')
    expect(row.textContent).toContain('Find purchase order in QuickBooks')
    expect(row.textContent).toContain(
      'Reads PO master live from QuickBooks sandbox.',
    )
    expect(row.textContent).not.toContain('Required')
  })

  it('adds a tool: QuickBooks, the PO master and the signed-in connection are chosen; SAP is coming', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-connected-add'))
    const form = await screen.findByTestId('agent-connected-form')
    expect(
      screen
        .getByTestId('agent-connected-system-QUICKBOOKS')
        .getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      screen.getByTestId('agent-connected-coming-SAP').textContent,
    ).toContain('Coming soon')
    expect(form.textContent).toContain('QuickBooks sandbox | Signed in')
    connected.save.mockResolvedValue(saved)
    fireEvent.click(screen.getByTestId('agent-connected-save'))
    await waitFor(() => expect(connected.save).toHaveBeenCalled())
    expect(connected.save).toHaveBeenCalledWith(
      'ap-invoice',
      'quickbooks_po_master',
      'v3-aa',
      {
        action: 'find_purchase_order',
        connection_id: CONN,
        enabled: true,
        master: 'po_master',
        name: 'quickbooks_po_master',
        system: 'QUICKBOOKS',
      },
    )
    await waitFor(() =>
      expect(screen.queryByTestId('agent-connected-form')).toBeNull(),
    )
  })

  it('tests one PO number and shows what QuickBooks found', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-connected-add'))
    await screen.findByTestId('agent-connected-form')
    connected.test.mockResolvedValue({
      found: true,
      ok: true,
      ran: true,
      record: {
        'Currency': 'USD',
        'lines': 2,
        'PO Amount': 105,
        'PO Number': '1001',
        'Supplier': 'Hicks Hardware',
      },
      valid: true,
    })
    fireEvent.change(screen.getByPlaceholderText('For example 1001'), {
      target: { value: ' 1001 ' },
    })
    fireEvent.click(screen.getByTestId('agent-connected-test-po_master'))
    const out = await screen.findByTestId('agent-connected-result')
    expect(connected.test.mock.calls[0][2]).toBe('1001')
    expect(out.textContent).toContain('Found')
    expect(out.textContent).toContain('Hicks Hardware')
    expect(out.textContent).toContain('Lines2')
  })

  it.each([
    [{ found: false, ok: true, ran: true, valid: true }, 'Not found'],
    [
      {
        error: 'QuickBooks did not answer. Try again later.',
        ok: false,
        ran: true,
        valid: true,
      },
      'QuickBooks did not answer',
    ],
  ])(
    'says plainly when the PO is not there or QuickBooks does not answer',
    async (answer, says) => {
      await open()
      fireEvent.click(screen.getByTestId('agent-connected-add'))
      await screen.findByTestId('agent-connected-form')
      connected.test.mockResolvedValue(answer)
      fireEvent.change(screen.getByPlaceholderText('For example 1001'), {
        target: { value: '9999' },
      })
      fireEvent.click(screen.getByTestId('agent-connected-test-po_master'))
      expect(
        (await screen.findByTestId('agent-connected-result')).textContent,
      ).toContain(says)
    },
  )

  it('shows what the server refused and keeps the form open', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-connected-add'))
    await screen.findByTestId('agent-connected-form')
    const { ToolsValidationError } = await import('@/api/v6/agentTools')
    connected.save.mockRejectedValue(
      new ToolsValidationError([
        {
          message:
            'there is no QuickBooks connection with this id in this account',
          path: 'connector_tools[quickbooks_po_master].connection_id',
        },
      ]),
    )
    fireEvent.click(screen.getByTestId('agent-connected-save'))
    expect(
      (await screen.findByTestId('agent-connected-problems')).textContent,
    ).toContain('no QuickBooks connection')
    expect(screen.getByTestId('agent-connected-form')).toBeTruthy()
  })

  it('starts the QuickBooks sign-in in a new tab from the form', async () => {
    await open()
    fireEvent.click(screen.getByTestId('agent-connected-add'))
    await screen.findByTestId('agent-connected-form')
    const tab = {} as Window
    signIn.open.mockReturnValue(tab)
    signIn.authorize.mockResolvedValue({
      error: '',
      payload: 'https://example.com/sign-in',
    })
    signIn.send.mockReturnValue(true)
    fireEvent.click(screen.getByTestId('agent-connected-add-connection'))
    // The name is asked first (pre-filled with the system's name); Continue opens the sign-in tab.
    expect(signIn.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('agent-connected-continue-sign-in'))
    await waitFor(() =>
      expect(signIn.send).toHaveBeenCalledWith(
        tab,
        'https://example.com/sign-in',
      ),
    )
    expect(signIn.authorize).toHaveBeenCalledWith({
      name: 'QuickBooks',
      providerCode: 'QUICKBOOKS',
      successRedirectUrl: '/auth',
    })
  })

  it('ticks the vendor master too and saves one tool per master on the same connection', async () => {
    const d = data()
    d.editor.systems![0].actions[0].masters = ['po_master']
    d.editor.systems![0].actions.push({
      action: 'find_vendor',
      entity: 'vendor',
      key_fields: ['Vendor Name', 'Vendor Code'],
      label: 'Find vendor',
      masters: ['vendor_master'],
    })
    await open(d)
    fireEvent.click(screen.getByTestId('agent-connected-add'))
    const form = await screen.findByTestId('agent-connected-form')
    expect(form.textContent).toContain('Read from QuickBooks')
    expect(form.textContent).toContain(
      'Find vendor, by Vendor Name or Vendor Code',
    )
    fireEvent.click(screen.getByLabelText('Vendor master'))
    expect(
      screen.getByPlaceholderText('For example Hicks Hardware'),
    ).toBeTruthy()
    connected.save.mockResolvedValue(saved)
    fireEvent.click(screen.getByTestId('agent-connected-save'))
    await waitFor(() => expect(connected.save).toHaveBeenCalledTimes(2))
    expect(
      connected.save.mock.calls.map((c) => [c[1], c[2], c[3].action]),
    ).toEqual([
      ['quickbooks_po_master', 'v3-aa', 'find_purchase_order'],
      ['quickbooks_vendor_master', 'v4-bb', 'find_vendor'],
    ])
  })

  it('deletes a tool after the confirmation', async () => {
    await open(data({ connected: [SAVED] }))
    connected.remove.mockResolvedValue(saved)
    const row = screen.getByTestId('agent-connected-quickbooks')
    fireEvent.click(row.querySelector('button[aria-label="Delete tool"]')!)
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() =>
      expect(connected.remove).toHaveBeenCalledWith(
        'ap-invoice',
        'quickbooks_po_master',
        'v3-aa',
      ),
    )
  })

  it('shows one row for the system when it reads two masters, and deletes both', async () => {
    const vendor = {
      ...SAVED,
      action: 'find_vendor',
      master: 'vendor_master',
      name: 'quickbooks_vendor_master',
    }
    await open(data({ connected: [SAVED, vendor] }))
    const rows = screen.getAllByTestId(/^agent-connected-quickbooks/)
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('PO master, Vendor master')
    connected.remove.mockResolvedValue(saved)
    fireEvent.click(rows[0].querySelector('button[aria-label="Delete tool"]')!)
    fireEvent.click(await screen.findByText('Delete'))
    await waitFor(() => expect(connected.remove).toHaveBeenCalledTimes(2))
    expect(connected.remove.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['quickbooks_po_master', 'v3-aa'],
      ['quickbooks_vendor_master', 'v4-bb'],
    ])
  })

  it('has no button on an older server that sends no connected tools', async () => {
    tools.get.mockResolvedValue(data({ connected: undefined }))
    renderWithProviders(<AgentToolsSection slug='ap-invoice' />)
    fireEvent.click(screen.getByText('Tools'))
    await screen.findByText('Your tools')
    expect(screen.queryByTestId('agent-connected-add')).toBeNull()
  })
})

describe('connected-system tool helpers', () => {
  it('names a new tool after its system and master', () => {
    expect(connectedToolName('QUICKBOOKS', 'po_master')).toBe(
      'quickbooks_po_master',
    )
    expect(connectedToolName('SAP-S4', '9 lines')).toBe('sap_s4_9_lines')
  })

  it('prefers the PO master and a signed-in connection', () => {
    const d = data()
    expect(
      newConnectedTool(
        d.editor.systems!,
        ['vendor_master', 'po_master'],
        d.editor.connections!,
      ),
    ).toMatchObject({ connection_id: CONN, master: 'po_master' })
    expect(newConnectedTool([], [], []).connection_id).toBeUndefined()
  })

  it('shows the PO fields first, then the rest, without the line count', () => {
    expect(
      recordRows({
        'lines': 2,
        'Notes': 'x',
        'PO Number': '1001',
        'Supplier': 'A',
      }),
    ).toEqual([
      ['PO Number', '1001'],
      ['Supplier', 'A'],
      ['Notes', 'x'],
    ])
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import formApi from '@/api/form/form'
import {
  checkPoMasterEmpty,
  refreshSamplePoMasterDate,
} from './refreshSamplePoMaster'

vi.mock('@/api/form/form', () => ({
  default: {
    listAllForms: vi.fn(),
    saveFormEntry: vi.fn(),
    getFormDataById: vi.fn(),
    getFormEntries: vi.fn(),
  },
}))

const { agentTools } = vi.hoisted(() => ({
  agentTools: { get: vi.fn() },
}))
vi.mock('@/api/v6/agentTools', () => ({ agentToolsApi: agentTools }))

const api = formApi as unknown as Record<string, ReturnType<typeof vi.fn>>

const FORM_ID = 'f0000000-0000-0000-0000-000000000001'
const ENTRY_ID = 'e0000000-0000-0000-0000-000000000001'

const workflow = (poMaster: unknown, sourceType = 'internal') => ({
  workflowJson: {
    blocks: [
      {
        type: 'AP_AGENT',
        settings: { apAgent: { poMaster, poMasterSourceType: sourceType } },
      },
    ],
  },
})

const apInvoiceWorkflow = (poMasterId?: string) => ({
  workflowJson: {
    blocks: [
      {
        type: 'AGENT',
        settings: {
          agentNode: {
            agentSlug: 'ap-invoice',
            apResult: { enabled: true },
            recordSources: poMasterId ? { po_master: poMasterId } : {},
          },
        },
      },
    ],
  },
})

const entry = (over: Record<string, unknown> = {}) => ({
  'itemId': ENTRY_ID,
  'PO Amount': '5203.65',
  'PO Date': '2026-06-01',
  'PO Number': 'PO-60001',
  'Supplier': 'APEX INDUSTRIAL COMPONENTS LTD',
  ...over,
})

const setEntries = (entries: unknown[]) => {
  api.getFormEntries.mockResolvedValue({ data: { entries } })
}

const tables = vi.hoisted(() => ({
  listDataTableRows: vi.fn(),
  listDeletedDataTables: vi.fn(),
  updateDataTableRow: vi.fn(),
  getDataTable: vi.fn(() =>
    Promise.resolve({
      columns: [
        { key: 'po_number', label: 'PO Number' },
        { key: 'supplier', label: 'Supplier' },
        { key: 'po_date', label: 'PO Date' },
        { key: 'amount', label: 'PO Amount' },
        { key: 'lines', label: 'PO Line Item' },
      ],
      rowCount: 0,
    }),
  ),
}))
vi.mock('@/api/v6/dataTables', () => tables)

describe('refreshSamplePoMasterDate', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 10, 17, 10, 0, 0)) // 17 Nov 2026
    api.listAllForms.mockResolvedValue({
      data: { items: [{ id: FORM_ID, name: 'PO Master' }] },
    })
    api.getFormDataById.mockResolvedValue({
      data: { formJson: JSON.stringify({ panels: [] }) },
    })
    api.saveFormEntry.mockResolvedValue({ data: {}, error: '' })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('sets only the PO Date to invoice date - 30 days when PO, supplier and amount match', async () => {
    setEntries([entry()])
    const ok = await refreshSamplePoMasterDate(
      workflow({ id: FORM_ID, name: 'PO Master' }),
      'inv-1.pdf',
    )
    expect(ok).toBe(true)
    expect(api.saveFormEntry).toHaveBeenCalledTimes(1)
    expect(api.saveFormEntry).toHaveBeenCalledWith(FORM_ID, ENTRY_ID, {
      fields: { 'PO Date': '2026-10-16' },
    })
  })

  it('uses the PO master chosen on an AP Invoice agent step', async () => {
    const OTHER = 'f0000000-0000-0000-0000-000000000002'
    api.listAllForms.mockResolvedValue({
      data: {
        items: [
          { id: FORM_ID, name: 'PO Master' },
          { id: OTHER, name: 'Vendor POs' },
        ],
      },
    })
    setEntries([entry()])
    expect(
      await refreshSamplePoMasterDate(apInvoiceWorkflow(OTHER), 'inv-1.pdf'),
    ).toBe(true)
    expect(api.saveFormEntry).toHaveBeenCalledWith(OTHER, ENTRY_ID, {
      fields: { 'PO Date': '2026-10-16' },
    })
  })

  it('sets the date of the one matching row when the PO master is a table, and leaves forms alone', async () => {
    setEntries([entry()])
    const values = {
      amount: '5203.65',
      lines: [{ line: '1' }],
      po_date: '2026-06-01',
      po_number: 'PO-60001',
      supplier: 'APEX INDUSTRIAL COMPONENTS LTD',
    }
    tables.listDataTableRows.mockResolvedValue({
      items: [
        { id: 'r-1', values },
        { id: 'r-2', values: { ...values, po_number: 'PO-600011' } },
      ],
    })
    const run = () =>
      refreshSamplePoMasterDate(apInvoiceWorkflow('table:t-1'), 'inv-1.pdf')
    expect(await run()).toBe(true)
    expect(tables.updateDataTableRow).toHaveBeenCalledWith('t-1', 'r-1', {
      ...values,
      po_date: '2026-10-16',
    })
    expect(api.saveFormEntry).not.toHaveBeenCalled()

    // Two rows for the same PO: nothing is changed.
    tables.updateDataTableRow.mockClear()
    tables.listDataTableRows.mockResolvedValue({
      items: [
        { id: 'r-1', values },
        { id: 'r-2', values },
      ],
    })
    expect(await run()).toBe(false)
    expect(tables.updateDataTableRow).not.toHaveBeenCalled()
  })

  it('tells whether the PO table is empty', async () => {
    expect(await checkPoMasterEmpty(apInvoiceWorkflow('table:t-1'))).toEqual({
      isEmpty: true,
      tableId: 't-1',
    })
  })

  it('falls back to the "PO Master" form when the AP Invoice step has none chosen', async () => {
    setEntries([entry()])
    expect(
      await refreshSamplePoMasterDate(apInvoiceWorkflow(), 'inv-1.pdf'),
    ).toBe(true)
    expect(api.saveFormEntry).toHaveBeenCalledWith(FORM_ID, ENTRY_ID, {
      fields: { 'PO Date': '2026-10-16' },
    })
  })

  it('moves the date with the click day (18 Nov -> 17 Oct)', async () => {
    vi.setSystemTime(new Date(2026, 10, 18, 10, 0, 0))
    setEntries([entry()])
    await refreshSamplePoMasterDate(
      workflow({ name: 'PO Master' }),
      'inv-1.pdf',
    )
    expect(api.saveFormEntry).toHaveBeenCalledWith(FORM_ID, ENTRY_ID, {
      fields: { 'PO Date': '2026-10-17' },
    })
  })

  it('skips when neither the supplier nor the amount match', async () => {
    setEntries([
      entry({ 'PO Amount': '999.00', 'Supplier': 'Some Real Customer Ltd' }),
    ])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-1.pdf',
      ),
    ).toBe(false)
    expect(api.saveFormEntry).not.toHaveBeenCalled()
  })

  it('updates when PO number + supplier match (amount differs)', async () => {
    setEntries([entry({ 'PO Amount': '999.00' })])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-1.pdf',
      ),
    ).toBe(true)
  })

  it('updates when PO number + amount match (supplier differs on purpose)', async () => {
    setEntries([
      entry({
        'PO Amount': '1582.00',
        'PO Number': 'PO-30001',
        'Supplier': 'Some Other Name Ltd',
      }),
    ])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-6.pdf',
      ),
    ).toBe(true)
  })

  it('skips when only the PO number matches', async () => {
    const { Supplier: _drop, ...noSupplier } = entry({ 'PO Amount': '1.00' })
    setEntries([noSupplier])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-1.pdf',
      ),
    ).toBe(false)
    expect(api.saveFormEntry).not.toHaveBeenCalled()
  })

  it('falls back to the "PO Master" form when the workflow has no AP settings', async () => {
    setEntries([entry()])
    expect(await refreshSamplePoMasterDate({ id: 'wf' }, 'inv-1.pdf')).toBe(
      true,
    )
    expect(api.saveFormEntry).toHaveBeenCalledWith(FORM_ID, ENTRY_ID, {
      fields: { 'PO Date': '2026-10-16' },
    })
  })

  it('skips when more than one entry matches', async () => {
    setEntries([
      entry(),
      entry({ itemId: 'e0000000-0000-0000-0000-000000000002' }),
    ])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-1.pdf',
      ),
    ).toBe(false)
    expect(api.saveFormEntry).not.toHaveBeenCalled()
  })

  it('never touches real uploads or unknown files', async () => {
    setEntries([entry()])
    for (const name of ['my-invoice.pdf', 'inv-11.pdf', 'INV-1.PDF']) {
      expect(
        await refreshSamplePoMasterDate(workflow({ name: 'PO Master' }), name),
      ).toBe(false)
    }
    expect(api.listAllForms).not.toHaveBeenCalled()
    expect(api.saveFormEntry).not.toHaveBeenCalled()
  })

  it('updates the handwritten inv-4 PO (PO-1045) by PO number + supplier', async () => {
    setEntries([
      entry(),
      {
        'itemId': 'e0000000-0000-0000-0000-000000001045',
        'PO Date': '2026-01-01',
        'PO Number': 'PO-1045',
        'Supplier': 'Quantum Office Essentials',
      },
    ])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-4.pdf',
      ),
    ).toBe(true)
    expect(api.saveFormEntry).toHaveBeenCalledWith(
      FORM_ID,
      'e0000000-0000-0000-0000-000000001045',
      { fields: { 'PO Date': '2026-10-16' } },
    )
  })

  it('does nothing when the PO source is QuickBooks or SAP', async () => {
    setEntries([entry()])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }, 'sap'),
        'inv-1.pdf',
      ),
    ).toBe(false)
    expect(api.saveFormEntry).not.toHaveBeenCalled()
  })

  it('does not throw when the API fails', async () => {
    api.getFormEntries.mockRejectedValue(new Error('network'))
    await expect(
      refreshSamplePoMasterDate(workflow({ name: 'PO Master' }), 'inv-1.pdf'),
    ).resolves.toBe(false)
  })

  it('works when the entry stores values by field id', async () => {
    api.getFormDataById.mockResolvedValue({
      data: {
        formJson: JSON.stringify({
          panels: [
            {
              fields: [
                { id: 'f1', label: 'PO Number' },
                { id: 'f2', label: 'Supplier Name' },
                { id: 'f3', label: 'PO Amount' },
                { id: 'f4', label: 'PO Date' },
              ],
            },
          ],
        }),
      },
    })
    setEntries([
      {
        f1: 'PO-60001',
        f2: 'Apex Industrial Components Ltd',
        f3: '5,203.65',
        f4: '2026-06-01',
        itemId: ENTRY_ID,
      },
    ])
    expect(
      await refreshSamplePoMasterDate(
        workflow({ name: 'PO Master' }),
        'inv-1.pdf',
      ),
    ).toBe(true)
    expect(api.saveFormEntry).toHaveBeenCalledWith(FORM_ID, ENTRY_ID, {
      fields: { f4: '2026-10-16' },
    })
  })
})

describe('checkPoMasterEmpty with nothing linked', () => {
  beforeEach(() => {
    api.listAllForms.mockResolvedValue({ data: [] })
    agentTools.get.mockResolvedValue({ connected: [] })
  })

  const qbTool = (over: Record<string, unknown> = {}) => ({
    action: 'find_purchase_order',
    connection_id: 'c-1',
    enabled: true,
    master: 'po_master',
    name: 'quickbooks_po_master',
    system: 'QUICKBOOKS',
    ...over,
  })

  it('does not block when the agent reads its PO master from QuickBooks (a tool with a connection)', async () => {
    agentTools.get.mockResolvedValue({ connected: [qbTool()] })
    expect(await checkPoMasterEmpty(apInvoiceWorkflow())).toBeNull()
    expect(agentTools.get).toHaveBeenCalledWith('ap-invoice')
  })

  it.each([
    ['switched off', { enabled: false }],
    ['without a connection', { connection_id: null }],
    ['for another master', { master: 'vendor_master' }],
  ])(
    'still reports nothing linked for a QuickBooks tool %s',
    async (_, over) => {
      agentTools.get.mockResolvedValue({ connected: [qbTool(over)] })
      expect(await checkPoMasterEmpty(apInvoiceWorkflow())).toEqual({
        isEmpty: true,
        isMissing: true,
      })
    },
  )

  it('falls back to the usual check when the agent tools cannot be read', async () => {
    agentTools.get.mockRejectedValue(new Error('Network Error'))
    expect(await checkPoMasterEmpty(apInvoiceWorkflow())).toEqual({
      isEmpty: true,
      isMissing: true,
    })
  })

  it('reports an AP Invoice step with no PO source as missing', async () => {
    expect(await checkPoMasterEmpty(apInvoiceWorkflow())).toEqual({
      isEmpty: true,
      isMissing: true,
    })
  })

  it('does not report QuickBooks or a chosen form that is not found', async () => {
    expect(
      await checkPoMasterEmpty(apInvoiceWorkflow('connector:c-1')),
    ).toBeNull()
    expect(await checkPoMasterEmpty(apInvoiceWorkflow(FORM_ID))).toBeNull()
  })

  it('never blocks when the forms cannot be read', async () => {
    api.listAllForms.mockResolvedValue({ data: null, error: 'Network Error' })
    expect(await checkPoMasterEmpty(apInvoiceWorkflow())).toBeNull()
  })
})

describe('checkPoMasterEmpty with a deleted table still linked', () => {
  it('starts over, as if nothing were linked', async () => {
    tables.getDataTable.mockRejectedValueOnce(new Error('not found'))
    tables.listDeletedDataTables.mockResolvedValueOnce([{ id: 't-1' }])
    expect(await checkPoMasterEmpty(apInvoiceWorkflow('table:t-1'))).toEqual({
      isEmpty: true,
      isMissing: true,
    })
  })

  it('does not block when the table only failed to load', async () => {
    tables.getDataTable.mockRejectedValueOnce(new Error('network'))
    tables.listDeletedDataTables.mockResolvedValueOnce([])
    expect(await checkPoMasterEmpty(apInvoiceWorkflow('table:t-1'))).toBeNull()
  })
})

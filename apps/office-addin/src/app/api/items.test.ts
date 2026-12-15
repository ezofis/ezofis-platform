import {
  fileKind,
  formatDate,
  hasMorePages,
  itemFieldValue,
  itemQueryBody,
  itemSummary,
  mergeNewestFirst,
  runLimited,
  type RepositoryItem,
} from './items'

describe('itemQueryBody', () => {
  it('sends only what is set', () => {
    expect(itemQueryBody({ search: '  ', filters: { Supplier: [] } })).toEqual({
      search: undefined,
      filters: undefined,
      dateFrom: undefined,
      dateTo: undefined,
      page: 1,
      pageSize: 25,
    })
  })

  it('sends search, filters and dates', () => {
    expect(
      itemQueryBody({ search: ' velotics ', filters: { Supplier: ['Velotics Inc.'] }, dateFrom: '2026-12-01', page: 2 }),
    ).toMatchObject({ search: 'velotics', filters: { Supplier: ['Velotics Inc.'] }, dateFrom: '2026-12-01', page: 2 })
  })
})

describe('fileKind', () => {
  it('picks the icon type from the file name', () => {
    expect(fileKind('Invoice.PDF')).toBe('pdf')
    expect(fileKind('RE_rate_card.msg')).toBe('mail')
    expect(fileKind('notes.eml')).toBe('mail')
    expect(fileKind('Contract.docx')).toBe('doc')
    expect(fileKind(null)).toBe('doc')
  })
})

const item = (over: Partial<RepositoryItem> = {}): RepositoryItem => ({
  id: 'i1',
  fileName: 'Invoice_5105663929.pdf',
  fileVersion: 1,
  documentType: 'Invoice',
  supplier: 'Velotics Inc.',
  status: 'Approved',
  documentDate: '2026-12-02T00:00:00',
  hasFilePath: true,
  fields: null,
  ...over,
})

describe('items helpers', () => {
  it('formats API dates as dd-MM-yyyy', () => {
    expect(formatDate('2026-12-02T00:00:00')).toBe('02-12-2026')
    expect(formatDate('not a date')).toBe('')
  })

  it('builds the result summary and skips empty parts', () => {
    expect(itemSummary(item())).toBe('Invoice · Velotics Inc. · 02-12-2026')
    expect(itemSummary(item({ supplier: null, documentDate: null }))).toBe('Invoice')
  })

  it('reads like the guide: Type · Supplier (or the folder) · PO · date', () => {
    expect(itemSummary(item({ fields: { poNumber: 'PO-71422' } }))).toBe('Invoice · Velotics Inc. · PO-71422 · 02-12-2026')
    expect(itemSummary(item({ supplier: null, fields: { PurchaseOrderNo: 'PO-1' } }), 'Accounts Payable')).toBe('Invoice · Accounts Payable · PO-1 · 02-12-2026')
    expect(itemSummary(item({ fields: { poAmount: 5, pONumber: '' } }))).toBe('Invoice · Velotics Inc. · 02-12-2026')
  })

  it('knows when another page exists', () => {
    expect(hasMorePages({ items: [], page: 1, pageSize: 25, totalCount: 26 })).toBe(true)
    expect(hasMorePages({ items: [], page: 2, pageSize: 25, totalCount: 50 })).toBe(false)
    // Total not counted: a full page means there may be more.
    expect(hasMorePages({ items: Array(25).fill(item()), page: 1, pageSize: 25, totalCount: -1 })).toBe(true)
    expect(hasMorePages({ items: [item()], page: 1, pageSize: 25, totalCount: -1 })).toBe(false)
  })
})

describe('search across repositories', () => {
  const row = (over: Partial<RepositoryItem> & { repositoryId?: string } = {}) => ({
    ...item(over),
    repositoryId: over.repositoryId ?? 'r1',
    repositoryName: 'AP',
  })

  it('reads a field from the row or its repository fields (camelCase column)', () => {
    const r = item({ fields: { poNumber: 'PO-71422' } })
    expect(itemFieldValue(r, { name: 'PO number', sqlColumnName: 'PoNumber' })).toBe('PO-71422')
    expect(itemFieldValue(r, { name: 'Supplier', sqlColumnName: 'Supplier' })).toBe('Velotics Inc.')
  })

  it('merges results from several repositories newest first', () => {
    const merged = mergeNewestFirst([
      [row({ id: 'a', documentDate: '2026-10-01' })],
      [row({ id: 'b', documentDate: '2026-12-01', repositoryId: 'r2' }), row({ id: 'c', documentDate: null })],
    ])
    expect(merged.map((m) => m.id)).toEqual(['b', 'a', 'c'])
  })

  it('runs at most N tasks at once and keeps the order, failures included', async () => {
    let running = 0
    let peak = 0
    const task = (v: number, fail = false) => async () => {
      running++
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, 5))
      running--
      if (fail) throw new Error('x')
      return v
    }
    const out = await runLimited([task(1), task(2, true), task(3), task(4), task(5)], 2)
    expect(peak).toBeLessThanOrEqual(2)
    expect(out.map((r) => (r.status === 'fulfilled' ? r.value : 'err'))).toEqual([1, 'err', 3, 4, 5])
  })
})

describe('downloadItemFile', () => {
  it('asks for the file as a download, as bytes', async () => {
    const { api } = await import('./client')
    const { downloadItemFile } = await import('./items')
    const bytes = new ArrayBuffer(4)
    const get = vi.spyOn(api, 'get').mockResolvedValue({ data: bytes })
    await expect(downloadItemFile('r1', 'i1')).resolves.toBe(bytes)
    expect(get).toHaveBeenCalledWith('/repositories/r1/items/i1/file', expect.objectContaining({ params: { disposition: 'attachment' }, responseType: 'arraybuffer' }))
    get.mockRestore()
  })
})

describe('getItemSections (V6\'s document details)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('keeps EZOFIS\'s sections, titles, labels and order; drops the tables section, empty values and empty sections', async () => {
    const { api } = await import('./client')
    const { getItemSections } = await import('./items')
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        DetailsRow: [
          { sectionKey: 'documentInfo', title: 'Document Info', fields: [{ key: 'A', label: 'File Name', value: 'x.pdf' }, { key: 'B', label: 'Empty', value: '' }, { key: 'C', label: 'Null', value: null }] },
          { sectionKey: 'tables', title: 'Tables', fields: [{ key: 'T', label: 'Lines', value: '[{"a":1}]' }] },
          { sectionKey: 'aiAnalysis', title: 'AI Analysis', fields: [] },
          { sectionKey: 'systemInfo', title: 'System Info', fields: [{ key: 'Id', label: 'Document ID', value: 'abc' }] },
        ],
      },
    })
    const sections = await getItemSections('r1', 'i1')
    expect(sections).toEqual([
      { key: 'documentInfo', title: 'Document Info', rows: [{ label: 'File Name', value: 'x.pdf' }] },
      { key: 'systemInfo', title: 'System Info', rows: [{ label: 'Document ID', value: 'abc' }] },
    ])
    expect(api.get).toHaveBeenCalledWith('/repositories/r1/items/i1/workspace')
  })

  it('uses ready-made infoCards when EZOFIS sends them', async () => {
    const { api } = await import('./client')
    const { getItemSections } = await import('./items')
    vi.spyOn(api, 'get').mockResolvedValue({ data: { infoCards: [{ id: 'c1', title: 'Card', rows: [{ label: 'L', value: 'V' }] }] } })
    expect(await getItemSections('r1', 'i1')).toEqual([{ key: 'c1', title: 'Card', rows: [{ label: 'L', value: 'V' }] }])
  })
})

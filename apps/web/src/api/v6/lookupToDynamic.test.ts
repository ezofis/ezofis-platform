import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDataTable,
  deleteDataTable,
  importUploadedFile,
} from './dataTables'
import { copyLookupToDynamic, lookupCsv } from './lookupToDynamic'

vi.mock('./dataTables', () => ({
  createDataTable: vi.fn().mockResolvedValue({ id: 't1' }),
  deleteDataTable: vi.fn().mockResolvedValue(undefined),
  importUploadedFile: vi.fn().mockResolvedValue({ imported: 1, skipped: 0 }),
}))

const lookup = {
  columns: [
    { name: 'Code', type: 'text' as const },
    { name: 'Price', type: 'money' as const },
  ],
  rows: [{ Code: 'A "1", b', Price: 12.5 }],
}

describe('copyLookupToDynamic', () => {
  beforeEach(() => vi.clearAllMocks())

  it('keeps the column names and types and quotes every value', async () => {
    const link = vi.fn().mockResolvedValue(undefined)
    await copyLookupToDynamic('Prices', lookup, link)
    expect(vi.mocked(createDataTable).mock.calls[0][0].columns).toMatchObject([
      { key: 'Code', type: 'TEXT' },
      { key: 'Price', type: 'CURRENCY' },
    ])
    expect(lookupCsv(lookup)).toBe('"Code","Price"\r\n"A ""1"", b","12.5"')
    expect(link).toHaveBeenCalledWith({ id: 't1', name: 'Prices' })
  })

  it('removes the new table when it cannot be linked', async () => {
    const link = vi.fn().mockRejectedValue(new Error('not allowed'))
    await expect(copyLookupToDynamic('Prices', lookup, link)).rejects.toThrow()
    expect(deleteDataTable).toHaveBeenCalledWith('t1')
  })

  it('waits for a slow import, and keeps nothing when it does not finish', async () => {
    vi.mocked(importUploadedFile).mockResolvedValueOnce({
      imported: 0,
      mode: 'REPLACE',
      running: true,
      skipped: 0,
    })
    const link = vi.fn()
    await expect(copyLookupToDynamic('Prices', lookup, link)).rejects.toThrow()
    expect(vi.mocked(importUploadedFile).mock.calls[0][2]).toBeTypeOf(
      'function',
    )
    expect(link).not.toHaveBeenCalled()
    expect(deleteDataTable).toHaveBeenCalledWith('t1')
  })
})

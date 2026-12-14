import type { FoundItem } from '../app/api/items'
import { openInNewDocument } from './word'

const download = vi.fn()
const open = vi.fn()
vi.mock('../app/api/items', () => ({ downloadItemFile: (...a: unknown[]) => download(...a) }))
vi.mock('../app/office/document', async (orig) => ({
  ...(await orig<typeof import('../app/office/document')>()),
  openAsNewDocument: (...a: unknown[]) => open(...a),
}))

const item = (fileName: string) => ({ id: 'i1', repositoryId: 'r1', repositoryName: 'Legal', fileName }) as unknown as FoundItem

describe('Open in new Office file (Word)', () => {
  const action = openInNewDocument('t1')

  it('is offered for Word documents only', () => {
    expect(action.available(item('Agreement.docx'))).toBe(true)
    expect(action.available(item('Invoice.pdf'))).toBe(false)
    expect(action.unavailableHint).toMatch(/Open in EZOFIS/)
  })

  it('downloads the file and opens it in Word, remembering where it came from', async () => {
    download.mockResolvedValue(new TextEncoder().encode('docx bytes').buffer)
    open.mockResolvedValue(undefined)
    await expect(action.run(item('Agreement.docx'))).resolves.toBe('Opening Agreement.docx in a new Word window')
    expect(download).toHaveBeenCalledWith('r1', 'i1')
    expect(open).toHaveBeenCalledWith(btoa('docx bytes'), { tenantId: 't1', repositoryId: 'r1', itemId: 'i1' })
  })

  it('passes errors on (Find shows them in the toast)', async () => {
    download.mockRejectedValue(new Error('You do not have permission to download this file.'))
    await expect(action.run(item('Agreement.docx'))).rejects.toThrow('permission')
  })
})

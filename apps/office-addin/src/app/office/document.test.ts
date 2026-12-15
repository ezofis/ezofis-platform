import { isWordFile, linkFromText, linkToText, toBase64 } from './document'

describe('Word document helpers', () => {
  it('knows which EZOFIS files Word can open', () => {
    expect(['a.docx', 'B.DOCX', 'c.dotx', 'd.docm', 'e.dotm'].every(isWordFile)).toBe(true)
    expect(['a.pdf', 'a.doc', 'a.xlsx', 'a.docx.pdf', '', null, undefined].some(isWordFile)).toBe(false)
  })

  it('turns bytes into base64, also for files larger than one chunk', () => {
    expect(toBase64(new TextEncoder().encode('EZOFIS'))).toBe(btoa('EZOFIS'))
    const big = new Uint8Array(100_000).map((_, i) => i % 251)
    const back = Uint8Array.from(atob(toBase64(big.buffer)), (c) => c.charCodeAt(0))
    expect(back).toEqual(big)
  })

  it('stores and reads the EZOFIS link, ignoring anything that is not ours', () => {
    const link = { tenantId: 't1', repositoryId: 'r1', itemId: 'i1' }
    expect(linkFromText(linkToText(link))).toEqual(link)
    expect(linkFromText('{"tenantId":"t1"}')).toBeNull()
    expect(linkFromText(JSON.stringify({ v: 1, ...link, itemId: '' }))).toBeNull()
    expect(linkFromText('not json')).toBeNull()
    expect(linkFromText(null)).toBeNull()
  })

  it('fits in a Word custom property (255 characters), whatever the file name', () => {
    const guid = '11111111-2222-3333-4444-555555555555'
    const text = linkToText({ tenantId: guid, repositoryId: guid, itemId: guid, fileName: 'x'.repeat(300) } as never)
    expect(text.length).toBeLessThanOrEqual(255)
    expect(text).not.toContain('xxx')
  })
})

describe('the open Word document', () => {
  afterEach(() => {
    delete (globalThis as { Office?: unknown }).Office
  })

  it('names the file from its address or its first line, always as a Word file', async () => {
    const { documentFileName } = await import('./document')
    expect(documentFileName('https://contoso.sharepoint.com/sites/x/Shared%20Documents/Supplier%20Agreement.docx?web=1')).toBe('Supplier Agreement.docx')
    expect(documentFileName('C:\\Users\\priya\\Documents\\Board minutes.docm')).toBe('Board minutes.docm')
    expect(documentFileName('D:/old/Letter.doc')).toBe('Letter.docx')
    expect(documentFileName('', '  Supplier  Agreement: Northwind  ')).toBe('Supplier Agreement Northwind.docx')
    expect(documentFileName(null)).toBe('Untitled document.docx')
  })

  function fakeOffice(slices: (number[] | 'fail')[]) {
    const closeAsync = vi.fn((cb?: () => void) => cb?.())
    const file = {
      sliceCount: slices.length,
      closeAsync,
      getSliceAsync: (i: number, cb: (r: unknown) => void) =>
        cb(slices[i] === 'fail' ? { status: 'failed', error: { message: 'slice failed' } } : { status: 'succeeded', value: { data: slices[i] } }),
    }
    ;(globalThis as { Office?: unknown }).Office = {
      FileType: { Compressed: 'compressed' },
      AsyncResultStatus: { Succeeded: 'succeeded' },
      context: { document: { getFileAsync: (_t: string, _o: unknown, cb: (r: unknown) => void) => cb({ status: 'succeeded', value: file }) } },
    }
    return closeAsync
  }

  it('reads the .docx slice by slice and closes the file', async () => {
    const { documentBytes } = await import('./document')
    const close = fakeOffice([[1, 2], [3], [4, 5]])
    expect([...(await documentBytes())]).toEqual([1, 2, 3, 4, 5])
    expect(close).toHaveBeenCalledOnce()
  })

  it('closes the file also when a slice cannot be read', async () => {
    const { documentBytes } = await import('./document')
    const close = fakeOffice([[1], 'fail'])
    await expect(documentBytes()).rejects.toThrow("Word couldn't read this document just now")
    expect(close).toHaveBeenCalledOnce()
  })
})

describe('searching the document', () => {
  it('searches for a short start of the text, without Word special characters', async () => {
    const { searchableStart } = await import('./document')
    expect(searchableStart('  Price ^p  rises  ')).toBe('Price p rises')
    const long = 'word '.repeat(60)
    expect(searchableStart(long).length).toBeLessThanOrEqual(120)
    expect(searchableStart(long).endsWith('word')).toBe(true)
  })
})

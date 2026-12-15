import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { Session } from '../app/auth/session'
import { setHost } from '../app/host'
import { SaveScreen } from '../app/screens/SaveScreen'
import word from './word'

// The top and the bottom button both read Upload: tests press the footer one.
const uploadButton = () => screen.getAllByText('Upload').at(-1)!

const session: Session = { accessToken: 'a.b.c', expiresAt: Date.now() + 3_600_000, tenantId: 't1', tenantName: 'Test Org', email: 'priya@example.com', userId: 'u1' }

const fields = [
  { id: 'f1', name: 'Department', sqlColumnName: 'department', dataType: 'SHORT_TEXT', level: 1, isMandatory: false, includeInFolderStructure: true, optionsJson: null, orderId: 1, isReadOnly: false },
  { id: 'f2', name: 'Supplier', sqlColumnName: 'supplier', dataType: 'SHORT_TEXT', level: 1, isMandatory: true, includeInFolderStructure: false, optionsJson: null, orderId: 2, isReadOnly: false },
]

const m = vi.hoisted(() => ({
  link: null as null | { tenantId: string; repositoryId: string; itemId: string },
  upload: vi.fn(),
  writeLink: vi.fn(),
  query: vi.fn(),
  ocr: vi.fn(),
}))

vi.mock('../app/office/document', async (orig) => ({
  ...(await orig<typeof import('../app/office/document')>()),
  documentText: () => Promise.resolve('Supplier Agreement\nBetween Contoso and Northwind'),
  documentBytes: () => Promise.resolve(new Uint8Array([80, 75, 3, 4])),
  documentUrl: () => 'https://contoso.sharepoint.com/Supplier%20Agreement.docx',
  readLink: () => Promise.resolve(m.link),
  writeLink: (l: unknown) => m.writeLink(l),
}))
vi.mock('../app/api/repositories', async (orig) => ({
  ...(await orig<typeof import('../app/api/repositories')>()),
  listRepositories: () => Promise.resolve([{ id: 'r1', name: 'Legal', description: null, fileCount: 3 }]),
  getRepository: () => Promise.resolve({ id: 'r1', name: 'Legal', fields }),
  getBrowseStructure: () => Promise.resolve({ folderFields: [{ level: 1, name: 'Department', sqlColumnName: 'department' }], pathId: 'p', order: ['department'] }),
}))
vi.mock('../app/api/items', async (orig) => ({
  ...(await orig<typeof import('../app/api/items')>()),
  getItemDetail: () => Promise.resolve({ fileName: 'Northwind Agreement.docx', version: 2, fields: { department: 'Legal', supplier: 'Northwind Logistics', modified_by_name: 'Sam Lee' } }),
  getItemStatus: () => Promise.resolve('Verifier'),
  getItemVersions: () => Promise.resolve([]),
  getItemSections: () => Promise.resolve([{ key: 'k', title: 'Panel', rows: [{ label: 'Supplier', value: 'Northwind Logistics' }] }]),
  queryItems: (...a: unknown[]) => m.query(...a),
}))
vi.mock('../app/api/save', async (orig) => ({
  ...(await orig<typeof import('../app/api/save')>()),
  suggestRepository: () => Promise.resolve({ repositoryId: 'r1', repositoryName: 'Legal' }),
  readFieldsFromFile: (...a: unknown[]) => m.ocr(...a),
  uploadToRepository: (...a: unknown[]) => m.upload(...a),
}))

vi.mock('../app/screens/FolderSheet', () => ({
  FolderSheet: ({ onSelect }: { onSelect: (c: unknown) => void }) => (
    <div role="dialog" aria-label="Choose a folder">
      <button onClick={() => onSelect({ repositoryId: 'r1', repositoryName: 'Legal', structure: null, path: [] })}>Pick Legal</button>
    </div>
  ),
}))

function open() {
  const onToast = vi.fn()
  render(<SaveScreen source={word.save} active session={session} onToast={onToast} onLeave={() => {}} onWorkflow={() => {}} />)
  return onToast
}

describe('Word Save', () => {
  beforeEach(() => {
    setHost('word')
    Element.prototype.scrollIntoView = vi.fn() // not in jsdom
    window.localStorage.clear()
    m.link = null
    m.upload.mockReset().mockResolvedValue({ itemId: 'new1', fileName: '', fileVersion: 1 })
    m.writeLink.mockReset().mockResolvedValue(true)
    m.query.mockReset().mockResolvedValue({ items: [{ fileName: 'Supplier Agreement.docx' }], page: 1, pageSize: 100, totalCount: 1 })
    m.ocr.mockReset().mockResolvedValue({ Department: 'Legal', Supplier: 'Northwind Logistics Inc.' })
  })
  afterEach(() => {
    cleanup()
    setHost('outlook')
  })

  it('opens on Choose folder; the chosen folder\'s fields are extracted from the document; saves under a free name and remembers it', async () => {
    open()
    expect(await screen.findByRole('dialog', { name: 'Choose a folder' })).toBeTruthy()
    expect(m.ocr).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Pick Legal'))
    expect(await screen.findByDisplayValue('Northwind Logistics Inc.')).toBeTruthy()
    expect(m.ocr.mock.calls[0][2]).toBe('Supplier Agreement.docx')
    expect(screen.queryByLabelText('Save as')).toBeNull() // not from EZOFIS: nothing to make a version of
    fireEvent.click(uploadButton())
    expect(await screen.findByRole('heading', { name: 'Archive Success' })).toBeTruthy()
    expect(m.query).toHaveBeenCalledWith('r1', expect.objectContaining({ filters: { Department: ['Legal'] } }))
    const [repo, blob, name, values] = m.upload.mock.calls[0]
    expect([repo, name, values]).toEqual(['r1', 'Supplier Agreement (2).docx', { Department: 'Legal', Supplier: 'Northwind Logistics Inc.' }])
    expect((blob as Blob).type).toMatch(/wordprocessingml/)
    expect(m.writeLink).toHaveBeenCalledWith({ tenantId: 't1', repositoryId: 'r1', itemId: 'new1' })
  })

  it('offers a new version of the EZOFIS document it came from: same name and folder, stored values first', async () => {
    m.link = { tenantId: 't1', repositoryId: 'r1', itemId: 'i1' }
    m.upload.mockResolvedValue({ itemId: 'i1', fileName: 'Northwind Agreement.docx', fileVersion: 3 })
    open()
    const saveAs = await screen.findByLabelText('Save as')
    expect(saveAs.textContent).toBe('New version (v3) of existing file')
    expect(screen.getByText(/at v2, saved last by Sam Lee/)).toBeTruthy()
    expect((screen.getByLabelText(/Supplier/, { selector: 'input:not([type=checkbox])' }) as HTMLInputElement).value).toBe('Northwind Logistics') // stored, not the AI's
    expect((screen.getByLabelText(/Department/) as HTMLInputElement).disabled).toBe(true) // folder field locked
    fireEvent.click(uploadButton())
    expect(await screen.findByRole('heading', { name: 'Archive Success' })).toBeTruthy()
    expect(m.upload.mock.calls[0][2]).toBe('Northwind Agreement.docx')
    expect(m.query).not.toHaveBeenCalled()
    expect(m.ocr).not.toHaveBeenCalled() // a new version keeps its stored values: nothing to extract
  })

  it('ignores a link from another organisation', async () => {
    m.link = { tenantId: 'other', repositoryId: 'r1', itemId: 'i1' }
    open()
    fireEvent.click(await screen.findByText('Pick Legal'))
    await screen.findByDisplayValue('Northwind Logistics Inc.')
    expect(screen.queryByLabelText('Save as')).toBeNull()
  })

  it('stops and names the fields when required fields are empty (folder fields count as required)', async () => {
    m.ocr.mockResolvedValue({})
    const onToast = open()
    fireEvent.click(await screen.findByText('Pick Legal'))
    await screen.findByText('2 required fields need to be filled.')
    fireEvent.click(uploadButton())
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Please fill: Department, Supplier'))
    expect(m.upload).not.toHaveBeenCalled()
  })
})

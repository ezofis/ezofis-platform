import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { rememberSaved } from '../app/api/save'
import type { Session } from '../app/auth/session'
import { setHost } from '../app/host'
import type { CurrentMessage } from '../app/office/mailbox'
import { SaveScreen } from '../app/screens/SaveScreen'
import outlook from './outlook'

// The top and the bottom button both read Upload: tests press the footer one.
const uploadButton = () => screen.getAllByText('Upload').at(-1)!

const session: Session = { accessToken: 'a.b.c', expiresAt: Date.now() + 3_600_000, tenantId: 't1', tenantName: 'Test Org', email: 'priya@example.com', userId: 'u1' }

const fields = [
  { id: 'f1', name: 'Document Type', sqlColumnName: 'DocumentType', dataType: 'SHORT_TEXT', level: 1, isMandatory: true, includeInFolderStructure: true, optionsJson: null, orderId: 1, isReadOnly: false },
  { id: 'f2', name: 'Supplier', sqlColumnName: 'Supplier', dataType: 'SHORT_TEXT', level: 2, isMandatory: true, includeInFolderStructure: false, optionsJson: null, orderId: 2, isReadOnly: false },
]

const mailA: CurrentMessage = { subject: 'Invoice 51 – December', fromName: 'Velotics Accounts', fromEmail: 'ap@example.com', attachmentCount: 0, internetMessageId: '<a@example.com>' }
const mailB: CurrentMessage = { subject: 'Rate card 2026', fromName: 'Northwind', fromEmail: 'sales@example.com', attachmentCount: 0, internetMessageId: '<b@example.com>' }

const m = vi.hoisted(() => ({
  mail: null as CurrentMessage | null,
  onChange: null as null | (() => void),
  upload: vi.fn(),
  query: vi.fn(),
  attachments: [] as { id: string; name: string; size: number; contentType: string }[],
  failOn: '' as string,
  fields: [] as unknown[],
  repos: [] as unknown[],
  ocr: vi.fn(),
  versions: null as null | ((itemId: string) => unknown[]),
}))

vi.mock('../app/office/mailbox', async (orig) => ({
  ...(await orig<typeof import('../app/office/mailbox')>()),
  currentMessage: () => m.mail,
  onSelectedMessageChanged: (h: () => void) => {
    m.onChange = h
    return () => {}
  },
  listAttachments: () => m.attachments,
  attachmentBase64: (id: string) => (id === m.failOn ? Promise.reject(new Error('Outlook could not read it.')) : Promise.resolve(btoa(`%PDF ${id}`))),
  canSaveWholeEmail: () => true,
  emailBodyText: () => Promise.resolve('Please find the invoice attached.'),
  emailAsEmlBase64: () => Promise.resolve(btoa('From: ap@example.com\r\n\r\nbody')),
  receivedDate: () => new Date('2026-12-02T09:00:00Z'),
  showSavedBar: () => {},
}))
vi.mock('../app/api/repositories', async (orig) => ({
  ...(await orig<typeof import('../app/api/repositories')>()),
  listRepositories: () => Promise.resolve(m.repos),
  getRepository: () => Promise.resolve({ id: 'r1', name: 'Accounts Payable', fields: m.fields }),
  getBrowseStructure: () => Promise.resolve({ folderFields: [{ level: 1, name: 'Document Type', sqlColumnName: 'DocumentType' }], pathId: 'p', order: ['DocumentType'] }),
}))
vi.mock('../app/api/items', async (orig) => ({
  ...(await orig<typeof import('../app/api/items')>()),
  getItemStatus: () => Promise.resolve('Verifier'),
  // V6's Document Details: EZOFIS's own sections (odd titles on purpose: the add-in must not name or order them).
  getItemSections: () =>
    Promise.resolve([
      { key: 'documentInfo', title: 'Panel One', rows: [{ label: 'Doc Kind', value: 'Invoice' }, { label: 'Vendor', value: 'Velotics Inc.' }] },
      { key: 'systemInfo', title: 'Panel Two', rows: [{ label: 'Created By', value: 'priya@example.com' }, { label: 'Created On', value: '04-12-2026 10:00' }, { label: 'Document ID', value: 'i1' }] },
    ]),
  getItemVersions: (_repo: string, itemId: string) =>
    Promise.resolve(
      m.versions
        ? m.versions(itemId)
        : [
            { id: 'old', fileName: '2026-12-02 Invoice 51.eml', versionNumber: 1, createdAt: '2026-12-01T08:00:00Z', createdBy: 'sam@example.com' },
            { id: 'i1', fileName: '2026-12-02 Invoice 51.eml', versionNumber: 2, createdAt: '2026-12-04T10:00:00Z', createdBy: 'priya@example.com' },
          ],
    ),
  queryItems: (...a: unknown[]) => m.query(...a),
}))
vi.mock('../app/api/save', async (orig) => ({
  ...(await orig<typeof import('../app/api/save')>()),
  uploadToRepository: (...a: unknown[]) => m.upload(...a),
  readFieldsFromFile: (...a: unknown[]) => m.ocr(...a),
  linkRelated: () => Promise.resolve(),
}))

// The picker lists repositories only: choosing one returns the repository (no folder path, no structure).
vi.mock('../app/screens/FolderSheet', () => ({
  FolderSheet: ({ onSelect, onClose }: { onSelect: (c: unknown) => void; onClose: () => void }) => (
    <div role="dialog" aria-label="Choose a folder">
      <button onClick={() => onSelect({ repositoryId: 'r1', repositoryName: 'Accounts Payable', structure: null, path: [] })}>Pick Accounts Payable</button>
      <button onClick={onClose}>Close picker</button>
    </div>
  ),
}))

const leave = vi.fn()

function open() {
  const onToast = vi.fn()
  render(<SaveScreen source={outlook.save} active session={session} onToast={onToast} onLeave={leave} onWorkflow={() => {}} />)
  return onToast
}

function select(mail: CurrentMessage) {
  m.mail = mail
  act(() => m.onChange?.())
}

/** Archive's first step: choose a folder; its fields are then extracted. */
async function pickFolder() {
  fireEvent.click(await screen.findByText('Pick Accounts Payable'))
  await screen.findByLabelText(/Supplier/)
}

const pdfs = (n: number, big = false) =>
  Array.from({ length: n }, (_, i) => ({ id: `a${i + 1}`, name: `Invoice_${i + 1}_with_a_rather_long_name_for_the_pane.pdf`, size: big && i === 0 ? 40 * 1024 * 1024 : 120_000, contentType: 'application/pdf' }))

async function fillAndSave() {
  fireEvent.change(await screen.findByLabelText(/Document Type/), { target: { value: 'Invoice' } })
  fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
  fireEvent.click(uploadButton())
}

describe('Outlook Archive', () => {
  beforeEach(() => {
    setHost('outlook')
    Element.prototype.scrollIntoView = vi.fn() // not in jsdom
    window.localStorage.clear()
    m.mail = mailA
    m.upload.mockReset().mockResolvedValue({ itemId: 'i1', fileName: 'saved.eml', fileVersion: 1 })
    m.query.mockReset().mockResolvedValue({ items: [], page: 1, pageSize: 100, totalCount: 0 })
    m.attachments = []
    m.failOn = ''
    m.fields = fields
    m.repos = [{ id: 'r1', name: 'Accounts Payable', description: null, fileCount: 3 }]
    m.ocr.mockReset().mockResolvedValue({})
    leave.mockReset()
    m.versions = null
  })
  afterEach(cleanup)

  it('opens on Choose folder; once a folder is chosen it extracts the fields from the email and the ticked attachments', async () => {
    m.attachments = pdfs(2)
    m.ocr.mockImplementation((_r: string, _b: Blob, name: string) => Promise.resolve(name.endsWith('.eml') ? {} : { Supplier: 'Velotics Inc.' }))
    open()
    expect(await screen.findByRole('dialog', { name: 'Choose a folder' })).toBeTruthy()
    expect(m.ocr).not.toHaveBeenCalled() // nothing is read before a folder is chosen
    expect(screen.queryByText(/Fill with EZOFIS AI/)).toBeNull()
    fireEvent.click(screen.getByText('Pick Accounts Payable'))
    await waitFor(() => expect((screen.getByLabelText(/Supplier/) as HTMLInputElement).value).toBe('Velotics Inc.'))
    // Same as V6: every chosen file with the repository's fields; the email first.
    expect(m.ocr.mock.calls.map((c) => c[2])).toEqual(['2026-12-02 Invoice 51 – December.eml', 'Invoice_1_with_a_rather_long_name_for_the_pane.pdf', 'Invoice_2_with_a_rather_long_name_for_the_pane.pdf'])
    expect(m.ocr.mock.calls[0][0]).toBe('r1')
    expect(screen.getByRole('button', { name: /Accounts Payable/ })).toBeTruthy()
  })

  it('shows Extracting fields… while it runs', async () => {
    let finish: (v: Record<string, string>) => void = () => {}
    m.ocr.mockImplementation(() => new Promise((r) => (finish = r)))
    open()
    fireEvent.click(await screen.findByText('Pick Accounts Payable'))
    expect((await screen.findAllByText('Extracting fields…')).length).toBeGreaterThan(0)
    act(() => finish({ Supplier: 'Northwind' }))
    await waitFor(() => expect((screen.getByLabelText(/Supplier/) as HTMLInputElement).value).toBe('Northwind'))
  })

  it('with no repository in the organisation: says so naming it, shows no green "ready" banner and cannot upload', async () => {
    m.repos = []
    open()
    expect(await screen.findByText("You don't have access to any repositories in Test Org. Ask your EZOFIS administrator.")).toBeTruthy()
    expect(screen.queryByText(/All required fields are filled/)).toBeNull()
    for (const b of screen.getAllByText('Upload')) expect((b.closest('button') as HTMLButtonElement).disabled).toBe(true)
    expect(m.upload).not.toHaveBeenCalled()
  })

  it('closing the picker leaves a Choose folder button', async () => {
    open()
    await screen.findByRole('dialog', { name: 'Choose a folder' })
    expect(screen.getByText(/Choose the folder to archive this email in/)).toBeTruthy()
    expect(screen.getAllByText('Choose folder').length).toBeGreaterThan(0)
  })

  it('lists every problem in one toast when Upload is pressed too early', async () => {
    const onToast = open()
    await pickFolder()
    fireEvent.click(uploadButton())
    expect(onToast).toHaveBeenCalledWith('Please fill: Document Type, Supplier')
    expect(m.upload).not.toHaveBeenCalled()
  })

  it('keeps each email’s form for the session: no second extraction when going back', async () => {
    open()
    await pickFolder()
    fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
    const calls = m.ocr.mock.calls.length
    select(mailB)
    await screen.findByRole('dialog', { name: 'Choose a folder' }) // the other email starts with its folder
    select(mailA)
    await waitFor(() => expect((screen.getByLabelText(/Supplier/) as HTMLInputElement).value).toBe('Velotics Inc.'))
    expect(m.ocr.mock.calls.length).toBe(calls)
  })

  it('after saving: Archive Success, the full folder path under it, then V6\'s document details exactly as EZOFIS returns them, and the another-folder link', async () => {
    m.upload.mockResolvedValue({ itemId: 'i1', fileName: '2026-12-02 Invoice 51.eml', fileVersion: 2 })
    open()
    await pickFolder()
    fireEvent.change(screen.getByLabelText(/Document Type/), { target: { value: 'Invoice' } })
    fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics' } })
    fireEvent.click(uploadButton())
    const heading = await screen.findByRole('heading', { name: 'Archive Success' })
    // The saved folder path is right under the confirmation.
    expect(heading.parentElement?.querySelector('.docd-path')?.textContent).toBe('Accounts Payable › Invoice')
    // Sections, labels, order and values come from the API; the add-in names none of them.
    const first = await screen.findByRole('region', { name: 'Panel One' })
    const second = screen.getByRole('region', { name: 'Panel Two' })
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect([...first.querySelectorAll('.kv')].map((r) => r.textContent)).toEqual(['Doc KindInvoice', 'VendorVelotics Inc.'])
    expect([...second.querySelectorAll('.kv')].map((r) => r.textContent)).toEqual(['Created Bypriya@example.com', 'Created On04-12-2026 10:00', 'Document IDi1'])
    expect(screen.queryByText('Metadata')).toBeNull()
    expect(screen.queryByText('System information')).toBeNull()
    const history = screen.getByRole('region', { name: 'Version history' })
    expect(within(history).getByText('v2')).toBeTruthy()
    expect(within(history).getByText('v1')).toBeTruthy()
    // Open, Start workflow and Link to workflow stay; the link under them archives the email again in another repository.
    expect(screen.getByText('Open')).toBeTruthy()
    expect(screen.getByText('Start workflow')).toBeTruthy()
    expect(screen.getByText('Link to workflow')).toBeTruthy()
    expect(screen.getByText('Do you want to save this mail to another folder?')).toBeTruthy()
    // No box listing the saved files under the confirmation: the details and the version history say it.
    expect(screen.queryByRole('region', { name: 'Saved files' })).toBeNull()
    expect(screen.queryByText(/save this document to another folder/)).toBeNull()
    // The actions are pinned in the footer (outside the scrolling page), so they never sit below the fold.
    const footer = document.querySelector('.docd-foot')!
    expect(within(footer as HTMLElement).getByText('Open')).toBeTruthy()
    expect(within(footer as HTMLElement).getByText('Start workflow')).toBeTruthy()
    expect(within(footer as HTMLElement).getByText('Link to workflow')).toBeTruthy()
    expect(within(footer as HTMLElement).getByText('Do you want to save this mail to another folder?')).toBeTruthy()
    expect(document.querySelector('.docd')!.contains(footer)).toBe(false)
  })

  it('shows the version history of every uploaded file, each named, not only the first', async () => {
    m.attachments = pdfs(2)
    m.upload.mockImplementation((_r: string, _b: Blob, name: string) => Promise.resolve({ itemId: `id-${name}`, fileName: name, fileVersion: 1 }))
    m.versions = (itemId) => [{ id: itemId, fileName: itemId.replace('id-', ''), versionNumber: itemId.includes('Invoice_2') ? 3 : 1, createdAt: '2026-12-04T10:00:00Z', createdBy: 'priya@example.com' }]
    open()
    await pickFolder()
    await fillAndSave()
    const history = await screen.findByRole('region', { name: 'Version history' })
    // Three uploaded files: the email and both PDFs, each with its own history.
    await waitFor(() => expect(within(history).getAllByText('This one')).toHaveLength(3))
    expect(within(history).getByText('Velotics Inc..eml')).toBeTruthy()
    expect(within(history).getByText('Invoice_1_with_a_rather_long_name_for_the_pane.pdf')).toBeTruthy()
    expect(within(history).getByText('Invoice_2_with_a_rather_long_name_for_the_pane.pdf')).toBeTruthy()
    expect(within(history).getByText('v3')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Saved files' })).toBeNull()
  })

  it('an email saved before opens on Document details; "another folder" opens Choose folder for the same email, and saves a second copy', async () => {
    rememberSaved('t1', mailA.internetMessageId, {
      at: '2026-12-04T10:00:00Z',
      repositoryName: 'Accounts Payable',
      repositoryId: 'r1',
      items: [{ itemId: 'i1', name: '2026-12-02 Invoice 51.eml', isEmail: true }],
      folder: 'Accounts Payable › Invoice',
      type: 'Invoice',
    })
    m.upload.mockResolvedValue({ itemId: 'i2', fileName: 'copy.eml', fileVersion: 1 })
    open()
    expect(await screen.findByRole('heading', { name: 'Archive Success' })).toBeTruthy()
    expect(screen.getByText('Accounts Payable › Invoice')).toBeTruthy()
    expect(screen.queryByText(/Save this email again/)).toBeNull()
    fireEvent.click(screen.getByText('Do you want to save this mail to another folder?'))
    expect(await screen.findByRole('dialog', { name: 'Choose a folder' })).toBeTruthy()
    await pickFolder()
    expect(screen.getByText(/Already uploaded to Accounts Payable/)).toBeTruthy()
    await fillAndSave()
    await waitFor(() => expect(m.upload).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('heading', { name: 'Archive Success' })).toBeTruthy()
  })

  it('names the email from the repository\'s naming field (as an .eml) and each attachment by its own name, extension included', async () => {
    m.attachments = pdfs(2)
    // Supplier is the naming field here: it is outside the folder structure with a level above the folder levels.
    m.query.mockResolvedValue({ items: [{ id: 'x', fileName: 'Invoice_1_with_a_rather_long_name_for_the_pane.pdf' }], page: 1, pageSize: 100, totalCount: 1 })
    open()
    await pickFolder()
    fireEvent.change(screen.getByLabelText(/Document Type/), { target: { value: 'Invoice' } })
    fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics' } })
    fireEvent.click(uploadButton())
    await waitFor(() => expect(m.upload).toHaveBeenCalledTimes(3))
    expect(m.upload.mock.calls.map((c) => c[2])).toEqual(['Velotics.eml', 'Invoice_1_with_a_rather_long_name_for_the_pane.pdf', 'Invoice_2_with_a_rather_long_name_for_the_pane.pdf'])
    // Exactly those names, even though the folder has the first PDF: EZOFIS applies its Version Strategy, as for any upload.
    expect(m.query).not.toHaveBeenCalled()
  })

  it('does not rename to avoid a version: with no naming value the email is "<date> <subject>.eml" even if the folder has it (the repository\'s Version Strategy decides)', async () => {
    m.fields = [fields[0]!, { ...fields[1]!, isMandatory: false }]
    m.query.mockResolvedValue({ items: [{ id: 'x', fileName: '2026-12-02 Invoice 51 – December.eml' }], page: 1, pageSize: 100, totalCount: 1 })
    open()
    await pickFolder()
    fireEvent.change(screen.getByLabelText(/Document Type/), { target: { value: 'Invoice' } })
    fireEvent.click(uploadButton())
    await waitFor(() => expect(m.upload).toHaveBeenCalled())
    expect(m.upload.mock.calls[0][2]).toBe('2026-12-02 Invoice 51 – December.eml')
    expect(m.query).not.toHaveBeenCalled() // the add-in never looks for a free name
  })

  it.each([
    [0, 1, false],
    [1, 2, false],
    [5, 6, true],
  ])('%i attachments: lists the email and each file with its size; Select all / Clear once there are more than 3', async (n, rows, selectAll) => {
    m.attachments = pdfs(n)
    open()
    await pickFolder()
    expect(document.querySelectorAll('.items .item')).toHaveLength(Math.min(rows, 5))
    expect(screen.queryByText('Select all') !== null).toBe(selectAll)
    if (n) expect(document.querySelector('.items .item:nth-child(2) .sz')?.textContent).toBe('117 KB')
  })

  it('15+ attachments, one large: shown 5 at a time with pages (no scroll box), Clear and Select all work, each file is its own document', async () => {
    m.attachments = pdfs(16, true)
    open()
    await pickFolder()
    expect(document.querySelectorAll('.items .item')).toHaveLength(5)
    expect(screen.getByText('1–5 of 17')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Next page'))
    expect(screen.getByText('6–10 of 17')).toBeTruthy()
    expect(screen.getByText('17 of 17 selected')).toBeTruthy()
    // The 40 MB file is too large for OCR: not read, still saved.
    expect(m.ocr.mock.calls.some((c) => c[2] === 'Invoice_1_with_a_rather_long_name_for_the_pane.pdf')).toBe(false)
    fireEvent.click(screen.getByText('Clear'))
    expect(screen.getByText('0 of 17 selected')).toBeTruthy()
    fireEvent.click(screen.getByText('Select all'))
    await fillAndSave()
    await waitFor(() => expect(m.upload).toHaveBeenCalledTimes(17))
    expect(new Set(m.upload.mock.calls.map((c) => c[2])).size).toBe(17)
  })

  it('names a file that failed, and Retry uploads just that one', async () => {
    m.attachments = pdfs(3)
    m.upload.mockImplementation((_r: string, _b: Blob, name: string) => Promise.resolve({ itemId: `id-${name}`, fileName: name, fileVersion: 1 }))
    open()
    await pickFolder()
    m.failOn = 'a2'
    await fillAndSave()
    expect(await screen.findByText(/Invoice_2_with_a_rather_long_name_for_the_pane\.pdf: not uploaded/)).toBeTruthy()
    expect(m.upload).toHaveBeenCalledTimes(3)
    m.failOn = ''
    fireEvent.click(screen.getByText('Retry'))
    await waitFor(() => expect(m.upload).toHaveBeenCalledTimes(4))
    expect(m.upload.mock.calls[3][2]).toBe('Invoice_2_with_a_rather_long_name_for_the_pane.pdf')
    await waitFor(() => expect(screen.queryByText(/: not uploaded/)).toBeNull())
  })

  it('names the saved email from a Filename naming field, starting as "<date> <subject>"', async () => {
    m.fields = [...fields, { id: 'f3', name: 'Filename', sqlColumnName: 'Filename', dataType: 'SHORT_TEXT', level: 3, isMandatory: true, includeInFolderStructure: false, optionsJson: null, orderId: 3, isReadOnly: false }]
    open()
    await pickFolder()
    const name = screen.getByLabelText(/Filename/) as HTMLInputElement
    expect(name.value).toBe('2026-12-02 Invoice 51 – December')
    fireEvent.change(name, { target: { value: 'INV-51 Velotics' } })
    await fillAndSave()
    await waitFor(() => expect(m.upload).toHaveBeenCalled())
    expect(m.upload.mock.calls[0][2]).toBe('INV-51 Velotics.eml')
  })

  it('a file that cannot be read is named; the rest are still used', async () => {
    m.attachments = pdfs(2)
    m.ocr.mockImplementation((_r: string, _b: Blob, name: string) => (name.startsWith('Invoice_1') ? Promise.reject(new Error('OCR down')) : Promise.resolve({ Supplier: 'Velotics Inc.' })))
    open()
    await pickFolder()
    await waitFor(() => expect((screen.getByLabelText(/Supplier/) as HTMLInputElement).value).toBe('Velotics Inc.'))
    expect(screen.getByText(/Couldn't read the fields from Invoice_1_with_a_rather_long_name_for_the_pane\.pdf/)).toBeTruthy()
  })

  describe('drafts', () => {
    const storedDrafts = () => Object.keys(window.localStorage).filter((k) => k.startsWith('ezofis.outlook.draft.'))

    it('autosaves partial values (a required field left empty) and shows "Draft saved"', async () => {
      open()
      await pickFolder()
      fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
      expect(await screen.findByText('Draft saved', {}, { timeout: 2000 })).toBeTruthy()
      expect(storedDrafts()).toHaveLength(1)
      const draft = JSON.parse(window.localStorage.getItem(storedDrafts()[0]!)!)
      expect(draft.values).toMatchObject({ Supplier: 'Velotics Inc.', 'Document Type': '' })
      expect(m.upload).not.toHaveBeenCalled()
    })

    it('brings the draft back after the add-in is reopened: no folder picker, no second extraction', async () => {
      open()
      await pickFolder()
      fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
      await screen.findByText('Draft saved', {}, { timeout: 2000 })
      const calls = m.ocr.mock.calls.length
      cleanup()
      open()
      await waitFor(() => expect((screen.getByLabelText(/Supplier/) as HTMLInputElement).value).toBe('Velotics Inc.'))
      expect(screen.queryByRole('dialog', { name: 'Choose a folder' })).toBeNull()
      expect(m.ocr.mock.calls.length).toBe(calls)
      expect(screen.getByText('Your changes are kept as a draft')).toBeTruthy()
    })

    it('saves only on Upload, with the usual checks, and clears the draft once saved', async () => {
      open()
      await pickFolder()
      fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
      await screen.findByText('Draft saved', {}, { timeout: 2000 })
      fireEvent.click(uploadButton())
      expect(m.upload).not.toHaveBeenCalled() // Document Type is still empty
      fireEvent.change(screen.getByLabelText(/Document Type/), { target: { value: 'Invoice' } })
      fireEvent.click(uploadButton())
      await waitFor(() => expect(m.upload).toHaveBeenCalled())
      await waitFor(() => expect(storedDrafts()).toHaveLength(0))
    })

    it.each(['Cancel', 'Discard draft'])('%s does the same: leaves the archive flow and clears the draft, so Archive starts again at Choose folder', async (button) => {
      const onToast = open()
      await pickFolder()
      fireEvent.change(screen.getByLabelText(/Supplier/), { target: { value: 'Velotics Inc.' } })
      await screen.findByText('Draft saved', {}, { timeout: 2000 })
      expect(storedDrafts()).toHaveLength(1)
      fireEvent.click(screen.getByText(button))
      expect(leave).toHaveBeenCalledTimes(1)
      expect(storedDrafts()).toHaveLength(0)
      expect(onToast).toHaveBeenCalledWith('Draft discarded')
      // Coming back (the tab is opened again): nothing is kept, Choose folder first.
      cleanup()
      open()
      expect(await screen.findByRole('dialog', { name: 'Choose a folder' })).toBeTruthy()
      expect(screen.queryByText('Your changes are kept as a draft')).toBeNull()
    })

    it('Cancel with no changes just leaves', async () => {
      const onToast = open()
      await pickFolder()
      fireEvent.click(screen.getByText('Cancel'))
      expect(leave).toHaveBeenCalledTimes(1)
      expect(onToast).not.toHaveBeenCalled()
    })
  })
})

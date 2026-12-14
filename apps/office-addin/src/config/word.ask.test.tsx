import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { parseAiSummary } from '../app/api/summary'
import { AskScreen } from '../app/screens/AskScreen'
import word, { NOT_IN_DOCUMENT, SAVE_FIRST } from './word'

const TEXT = [
  'Supplier Agreement',
  'Between Contoso Ltd and Northwind Logistics Inc.',
  '14. Termination',
  'Either party may terminate this agreement by giving ninety (90) days written notice.',
].join('\r')

const m = vi.hoisted(() => ({
  link: null as null | { tenantId: string; repositoryId: string; itemId: string },
  insert: vi.fn(),
  select: vi.fn(),
  assistant: vi.fn(),
  summary: vi.fn(),
}))

vi.mock('../app/office/document', async (orig) => ({
  ...(await orig<typeof import('../app/office/document')>()),
  documentText: () => Promise.resolve(TEXT),
  documentUrl: () => 'https://contoso.sharepoint.com/Supplier%20Agreement.docx',
  readLink: () => Promise.resolve(m.link),
  insertIntoDocument: (t: string) => m.insert(t),
  selectInDocument: (t: string) => m.select(t),
}))
vi.mock('../app/api/assistant', async (orig) => ({
  ...(await orig<typeof import('../app/api/assistant')>()),
  askAssistant: (...a: unknown[]) => m.assistant(...a),
}))
vi.mock('../app/api/summary', async (orig) => ({
  ...(await orig<typeof import('../app/api/summary')>()),
  fetchAiSummary: (...a: unknown[]) => m.summary(...a),
}))

function open(question: { id: number; text: string } | null = null) {
  const onToast = vi.fn()
  const onSearch = vi.fn()
  const view = render(<AskScreen source={word.ask} active tenantId="t1" firstName="Priya" onToast={onToast} question={question} onSearch={onSearch} />)
  return { onToast, onSearch, view }
}

function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Ask EZOFIS AI'), { target: { value: text } })
  fireEvent.submit(screen.getByLabelText('Ask EZOFIS AI').closest('form')!)
}

describe('Word Ask AI', () => {
  beforeEach(() => {
    m.link = null
    m.insert.mockReset().mockResolvedValue(undefined)
    m.select.mockReset().mockResolvedValue(true)
    m.assistant.mockReset().mockResolvedValue({ paragraphs: ['3 invoices are waiting.'], bullets: [], sources: [{ label: 'INV-2026-6001.pdf' }] })
    m.summary.mockReset().mockResolvedValue(parseAiSummary({ document_summary: 'A three-year supply agreement.', confidence_score: 91, key_facts_extracted: ['Supplier: <b>Northwind Logistics Inc.</b>', 'Term: 3 years'] }))
  })
  afterEach(cleanup)

  it('answers from the document itself, highlights the passage and inserts the answer', async () => {
    const { onToast } = open()
    expect(await screen.findByText('Supplier Agreement.docx')).toBeTruthy()
    expect(screen.getByText('Hi Priya, how can I help?')).toBeTruthy()
    fireEvent.click(screen.getByText('What is the notice period?'))
    expect(await screen.findByText('Either party may terminate this agreement by giving ninety (90) days written notice.')).toBeTruthy()
    expect(m.assistant).not.toHaveBeenCalled() // no AI credits for this
    fireEvent.click(screen.getByText('Paragraph 4 · this document'))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Highlighted in the document'))
    expect(m.select).toHaveBeenCalledWith(expect.stringContaining('Either party may terminate'))
    fireEvent.click(screen.getByLabelText('Insert into document'))
    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Inserted into the document'))
    expect(m.insert.mock.calls[0][0]).toContain('From this document:\nEither party may terminate')
  })

  it('says so when the document does not answer the question', async () => {
    open()
    ask('Who is the data protection officer?')
    expect(await screen.findByText(NOT_IN_DOCUMENT)).toBeTruthy()
  })

  it('summarises only a document saved to EZOFIS, from the saved copy', async () => {
    open()
    fireEvent.click(await screen.findByText('Summarise this document'))
    expect(await screen.findByText(SAVE_FIRST)).toBeTruthy()
    expect(m.summary).not.toHaveBeenCalled()

    cleanup()
    m.link = { tenantId: 't1', repositoryId: 'r1', itemId: 'i1' }
    open()
    fireEvent.click(await screen.findByText('Summarise this document'))
    // V6's AI Summary result: header with the confidence, Document Summary, Key Facts Extracted.
    expect(await screen.findByText('Key Facts Extracted')).toBeTruthy()
    expect(screen.getByText('A three-year supply agreement.')).toBeTruthy()
    expect(screen.getByText('Northwind Logistics Inc.').tagName).toBe('B')
    expect(screen.getByLabelText('Confidence 91%')).toBeTruthy()
    expect(m.summary).toHaveBeenCalledWith('r1', 'i1')
  })

  it('does not use a link from another organisation', async () => {
    m.link = { tenantId: 'other', repositoryId: 'r1', itemId: 'i1' }
    open()
    fireEvent.click(await screen.findByText('Summarise this document'))
    expect(await screen.findByText(SAVE_FIRST)).toBeTruthy()
  })

  it('answers "Ask AI about it" from Find across all files', async () => {
    open({ id: 1, text: 'Summarise Northwind rate card.pdf' })
    expect(await screen.findByText('3 invoices are waiting.')).toBeTruthy()
    expect(m.assistant.mock.calls[0][0]).toBe('Summarise Northwind rate card.pdf')
    expect(screen.getByText('Searching every file you can access')).toBeTruthy()
    expect(screen.queryByText('All my EZOFIS files')).toBeNull()
  })
})

import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { rememberSaved } from '../app/api/save'
import { parseAiSummary } from '../app/api/summary'
import { setHost } from '../app/host'
import { AskScreen } from '../app/screens/AskScreen'
import outlook, { SELECT_EMAIL } from './outlook'

const m = vi.hoisted(() => ({ assistant: vi.fn(), summary: vi.fn(), mail: null as null | Record<string, unknown> }))
vi.mock('../app/office/mailbox', async (orig) => ({
  ...(await orig<typeof import('../app/office/mailbox')>()),
  currentMessage: () => m.mail,
  emailBodyText: () => Promise.resolve('Hello,\n\nThe amount due is USD 408.60.\n\nThanks'),
  onSelectedMessageChanged: () => () => {},
}))
vi.mock('../app/api/summary', async (orig) => ({
  ...(await orig<typeof import('../app/api/summary')>()),
  fetchAiSummary: (...a: unknown[]) => m.summary(...a),
}))
vi.mock('../app/api/assistant', async (orig) => ({
  ...(await orig<typeof import('../app/api/assistant')>()),
  askAssistant: (...a: unknown[]) => m.assistant(...a),
}))

function open(onOpenSave = () => {}, question: { id: number; text: string } | null = null) {
  render(<AskScreen source={outlook.ask} active tenantId="t1" firstName="Priya" onToast={() => {}} question={question} onSearch={() => {}} onOpenSave={onOpenSave} />)
}

describe('Ask AI with no email selected', () => {
  beforeEach(() => {
    setHost('outlook')
    m.assistant.mockReset().mockResolvedValue({ paragraphs: ['3 invoices are waiting.'], bullets: [], sources: [] })
    m.mail = null
    window.localStorage.clear()
  })
  afterEach(cleanup)

  it('has no This email / All my EZOFIS files switch: it opens on the email, and says to select one', async () => {
    open()
    expect(screen.queryByText('All my EZOFIS files')).toBeNull()
    expect(screen.queryByText('This email')).toBeNull()
    expect(screen.getAllByText(SELECT_EMAIL.replace(/\.$/, ''), { exact: false }).length).toBeGreaterThan(0)
    expect((screen.getByText('What is the amount?') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByPlaceholderText(/Ask about this email/), { target: { value: 'What is the amount?' } })
    fireEvent.click(screen.getByLabelText('Send'))
    expect(await screen.findAllByText(SELECT_EMAIL)).toBeTruthy()
    expect(m.assistant).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Insert into reply')).toBeNull()
  })

  it('"Ask AI about it" from Find still searches every file', async () => {
    open(() => {}, { id: 1, text: 'Summarise Northwind rate card.pdf' })
    expect(await screen.findByText('3 invoices are waiting.')).toBeTruthy()
    expect(m.assistant.mock.calls[0][0]).toBe('Summarise Northwind rate card.pdf')
  })
})

describe('Ask AI: the first question about an email', () => {
  const mail = { subject: 'Invoice 51', fromName: 'Velotics', fromEmail: 'ap@example.com', attachmentCount: 0, internetMessageId: '<a@example.com>' }
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
    m.mail = mail
    m.assistant.mockReset().mockResolvedValue({ paragraphs: ['3 invoices are waiting.'], bullets: [], sources: [] })
  })
  afterEach(cleanup)

  it('unsaved email, a suggested question: says it isn\'t in EZOFIS yet, with Save Document; the next question is answered', async () => {
    const onOpenSave = vi.fn()
    open(onOpenSave)
    fireEvent.click(screen.getByText('What is the amount?'))
    expect(await screen.findByText("This email hasn't been saved to EZOFIS yet.")).toBeTruthy()
    fireEvent.click(screen.getByText('Save Document'))
    expect(onOpenSave).toHaveBeenCalled()
    fireEvent.change(screen.getByPlaceholderText(/Ask about this email/), { target: { value: 'What is the amount?' } })
    fireEvent.click(screen.getByLabelText('Send'))
    expect(await screen.findByText(/USD 408\.60/)).toBeTruthy()
  })

  it('an answer is just the reply: no icon beside it', async () => {
    rememberSaved('t1', mail.internetMessageId, { at: '2026-12-04T10:00:00Z', repositoryName: 'Accounts Payable', repositoryId: 'r1', items: [{ itemId: 'i1', name: 'a.eml', isEmail: true }] })
    open()
    fireEvent.change(screen.getByPlaceholderText(/Ask about this email/), { target: { value: 'What is the amount?' } })
    fireEvent.click(screen.getByLabelText('Send'))
    expect(await screen.findByText(/USD 408\.60/)).toBeTruthy()
    expect(document.querySelector('.ma .av')).toBeNull()
    expect(document.querySelector('.ma')).not.toBeNull()
  })

  it('saved email: answers the first question normally', async () => {
    rememberSaved('t1', mail.internetMessageId, { at: '2026-12-04T10:00:00Z', repositoryName: 'Accounts Payable', repositoryId: 'r1', items: [{ itemId: 'i1', name: 'a.eml', isEmail: true }] })
    open()
    fireEvent.change(screen.getByPlaceholderText(/Ask about this email/), { target: { value: 'What is the amount?' } })
    fireEvent.click(screen.getByLabelText('Send'))
    expect(await screen.findByText(/USD 408\.60/)).toBeTruthy()
    expect(screen.queryByText("This email hasn't been saved to EZOFIS yet.")).toBeNull()
  })

  it('a question from Find (all files) is never checked', async () => {
    open(() => {}, { id: 1, text: 'Show documents added this week' })
    expect(await screen.findByText('3 invoices are waiting.')).toBeTruthy()
    expect(screen.queryByText("This email hasn't been saved to EZOFIS yet.")).toBeNull()
  })
})

describe('Ask AI: summaries of an uploaded email (V6\'s AI Summary result)', () => {
  const mail = { subject: 'Q2 review', fromName: 'Priya', fromEmail: 'priya@example.com', attachmentCount: 1, internetMessageId: '<q2@example.com>' }
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
    m.mail = mail
    m.summary.mockReset().mockImplementation((_repo: string, item: string) =>
      Promise.resolve(parseAiSummary({ document_summary: `Summary of ${item}.`, confidence_score: 95, key_facts_extracted: ['Revenue growth <b>18%</b>'] })),
    )
    rememberSaved('t1', mail.internetMessageId, {
      at: '2026-12-04T10:00:00Z',
      repositoryName: 'Accounts Payable',
      repositoryId: 'r1',
      items: [
        { itemId: 'eml1', name: 'Q2 review.eml', isEmail: true },
        { itemId: 'pdf1', name: 'Report.pdf', isEmail: false },
        { itemId: 'pdf2', name: 'Figures.pdf', isEmail: false },
      ],
    })
  })
  afterEach(cleanup)

  it('Summarise this email: one AI Summary result for the saved .eml, with the header, Document Summary and Key Facts', async () => {
    open()
    fireEvent.click(screen.getByText('Summarise this email'))
    expect(await screen.findByText('Key Facts Extracted')).toBeTruthy()
    expect(screen.getByText('Summary of eml1.')).toBeTruthy()
    expect(screen.getByLabelText('Confidence 95%')).toBeTruthy()
    expect(screen.getByLabelText('AI Summary: Q2 review.eml')).toBeTruthy()
    expect(m.summary).toHaveBeenCalledTimes(1)
    expect(m.summary).toHaveBeenCalledWith('r1', 'eml1')
  })

  it('Summarise the attachments: one result per attachment, each named', async () => {
    open()
    fireEvent.click(screen.getByText('Summarise the attachments'))
    expect(await screen.findAllByText('Key Facts Extracted')).toHaveLength(2)
    expect(screen.getByLabelText('AI Summary: Report.pdf')).toBeTruthy()
    expect(screen.getByLabelText('AI Summary: Figures.pdf')).toBeTruthy()
    expect(m.summary.mock.calls.map((c) => c[1]).sort()).toEqual(['pdf1', 'pdf2'])
  })

  it('a summary EZOFIS could not make says so, as V6 does', async () => {
    m.summary.mockResolvedValue(parseAiSummary(''))
    open()
    fireEvent.click(screen.getByText('Summarise this email'))
    expect(await screen.findByText('No document summary available.')).toBeTruthy()
    expect(screen.getByText('No key facts extracted.')).toBeTruthy()
  })
})

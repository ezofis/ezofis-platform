import { answerText, parseAssistantAnswer, summaryAnswer } from './assistant'
import { parseAiSummary } from './summary'

describe('parseAssistantAnswer', () => {
  it('reads paragraphs, bullets and sources from chatbot_result', () => {
    const answer = parseAssistantAnswer({
      conversation: [
        { role: 'user', content: 'invoices waiting' },
        { role: 'assistant', content: 'ignored when blocks have text' },
      ],
      text: {
        blocks: [
          { type: 'paragraph', text: '3 invoices are waiting at the Verifier step.' },
          { type: 'bullets', items: [{ label: 'Supplier', value: 'APC-T001' }, { label: 'Amount', value: 5203.65 }] },
          { type: 'cards', items: [] },
        ],
      },
      hits: [
        { ifileName: 'INV-2026-6001_v6.pdf' },
        { entity_name: 'Accounts Payable' },
        { ifileName: 'INV-2026-6001_v6.pdf' },
      ],
    })
    expect(answer.paragraphs).toEqual(['3 invoices are waiting at the Verifier step.'])
    expect(answer.bullets).toEqual(['Supplier: APC-T001', 'Amount: 5203.65'])
    expect(answer.sources.map((s) => s.label)).toEqual(['INV-2026-6001_v6.pdf', 'Accounts Payable'])
  })

  it("falls back to the assistant's reply when there are no text blocks", () => {
    const answer = parseAssistantAnswer({ conversation: [{ role: 'assistant', content: 'No matching documents.' }] })
    expect(answer.paragraphs).toEqual(['No matching documents.'])
  })

  it('handles an empty answer', () => {
    expect(parseAssistantAnswer(null)).toEqual({ paragraphs: [], bullets: [], sources: [] })
  })

  it('turns an answer into plain text for a reply', () => {
    expect(answerText({ paragraphs: ['Two items:'], bullets: ['A', 'B'], sources: [] })).toBe('Two items:\n• A\n• B')
  })
})

describe('summaryAnswer', () => {
  it('shows the summaries, and keeps plain text for Copy and Insert (tags removed, facts listed)', () => {
    const data = parseAiSummary(JSON.stringify({ document_summary: 'Invoice from <b>Velotics</b>.', key_facts_extracted: ['Amount: <b>USD 408.60</b>', 'Due 16-01-2027'] }))
    const answer = summaryAnswer([{ title: 'Invoice.pdf', data }], [{ label: 'Invoice.pdf' }])
    expect(answer.summaries).toHaveLength(1)
    expect(answerText(answer)).toBe('Invoice from Velotics.\n\nAmount: USD 408.60\nDue 16-01-2027')
    // Several summaries: each is named.
    const two = summaryAnswer([{ title: 'A.pdf', data }, { title: 'B.pdf', data }])
    expect(two.paragraphs.filter((p) => p.endsWith(':'))).toEqual(['A.pdf:', 'B.pdf:'])
  })
})

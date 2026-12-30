import { describe, expect, it } from 'vitest'
import { readableSnippet } from './globalSearchApi'

describe('readableSnippet', () => {
  it('turns a raw form match into name and value text', () => {
    expect(
      readableSnippet('form_data: {"Invoice No":"INV-1","Due":"10:30"}'),
    ).toBe('Invoice No: INV-1, Due: 10:30')
  })

  it('drops field ids from a cut-off form match', () => {
    expect(
      readableSnippet(
        '{"RXwLGHILLrreMmRqlk9mj":"PO-50001","kvcYuknkDumkTenjvrVLj":"INV-1","2MH_BMDFEVKsU0uAQjoI1":"Partiall...',
        'form_data',
      ),
    ).toBe('PO-50001, INV-1, Partiall...')
  })

  it('words an agent status', () => {
    expect(
      readableSnippet('AI Agent: PARTIALLY_MATCHED (0.98). Invoice INV-1'),
    ).toBe('AI Agent: Partially matched. Invoice INV-1')
  })

  it('words internal keys', () => {
    expect(readableSnippet('reference_number: REQ-1')).toBe(
      'Reference number: REQ-1',
    )
    expect(readableSnippet('comments: ok, request_no: 2')).toBe(
      'Comments: ok, Request no: 2',
    )
  })

  it('leaves ordinary text alone', () => {
    expect(readableSnippet('Invoice {draft} "A"')).toBe('Invoice {draft} "A"')
  })
})

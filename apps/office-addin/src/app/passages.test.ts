import { findPassages, quote, stem, words } from './passages'

const contract = [
  'Supplier Agreement',
  'This agreement is made between Contoso Ltd and Northwind Logistics Inc.',
  '13. Payment',
  'Invoices are paid within 45 days of receiving a valid invoice that matches the purchase order.',
  '14. Termination',
  'Either party may terminate this agreement by giving ninety (90) days written notice.',
  'The agreement expires on 31 December 2028 unless renewed in writing.',
].join('\r')

describe('finding the passages that answer a question', () => {
  it('reduces words to a common stem and drops filler words', () => {
    expect(stem('terminates')).toBe(stem('termination'))
    expect(stem('terminate')).toBe('termin')
    expect(words('What is the notice period?')).toEqual(['notic', 'period'])
  })

  it('finds the clause, not its heading', () => {
    expect(findPassages(contract, 'What is the notice period?')).toEqual([
      { number: 6, text: 'Either party may terminate this agreement by giving ninety (90) days written notice.' },
    ])
  })

  it('matches words that mean the same thing', () => {
    expect(findPassages(contract, 'What are the payment terms?').map((p) => p.number)).toEqual([4])
    expect(findPassages(contract, 'When does it expire?').map((p) => p.number)).toEqual([7])
  })

  it('finds nothing when no paragraph shares a word with the question', () => {
    expect(findPassages(contract, 'Who is the data protection officer?')).toEqual([])
    expect(findPassages(contract, 'what is it?')).toEqual([])
  })

  it('shortens long paragraphs at a word', () => {
    expect(quote('one two three four', 9)).toBe('one two…')
    expect(quote('short')).toBe('short')
  })
})

describe('passages of an email (Outlook "This email")', () => {
  const email = [
    'Hello Priya,',
    'Please find attached invoice 5105663929 for PO-71422 covering the December delivery.',
    'The total comes to USD 408.60 including tax.',
    'Payment is due by 16-01-2027 to the account on the invoice.',
    'Kind regards,',
    'Velotics Accounts',
  ].join('\n')

  it('answers "What is the amount?" with the line about the total', () => {
    expect(findPassages(email, 'What is the amount?').map((p) => p.number)).toEqual([3])
  })

  it('answers "When is it due?" with the payment line', () => {
    expect(findPassages(email, 'When is it due?').map((p) => p.text)).toEqual(['Payment is due by 16-01-2027 to the account on the invoice.'])
  })
})

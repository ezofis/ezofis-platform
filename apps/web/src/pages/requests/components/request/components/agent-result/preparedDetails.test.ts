import { describe, expect, it } from 'vitest'
import { preparedDetails } from './preparedDetails'

describe('preparedDetails', () => {
  it('lists the fields of any group, plain values and name/value lists', () => {
    const details = preparedDetails({
      documents: [{ name: 'a.pdf' }],
      invoice: { note: '', po_number: 'PO-1', total: 12 },
      other_details: [{ name: 'Site code', value: 'S9' }],
      status: 'prepared',
      urgent: false,
    })
    expect(details.map((d) => [d.label, d.value])).toEqual([
      ['Po Number', 'PO-1'],
      ['Total', 12],
      ['Site code', 'S9'],
      ['Urgent', false],
    ])
  })
})

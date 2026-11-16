import { describe, expect, it } from 'vitest'
import { quoteRunToLegacyResult } from './quoteRunAdapter'

const line = (
  n: number,
  code: string,
  qty: number,
  price: number,
  extra = {},
) => ({
  code,
  description: `${code} description`,
  line_no: n,
  line_total: qty * price,
  qty,
  rule_ids: ['BUNDLE-001'],
  trace: { source_quote: `${code} requested` },
  unit_price: price,
  ...extra,
})

const output = {
  car_door_decision: 'default_adaptor',
  estimate_number: 'EST-261084',
  estimator_alignment: {
    aligned: false,
    items: [
      {
        category: 'clutch',
        item: 'Clutch',
        reason: 'family unknown',
        result: 'held',
        rule_ids: ['RT-004'],
      },
    ],
  },
  hold_items: [
    {
      item: 'Freight',
      level: 'REVIEW',
      needed: 'approval',
      reason: 'addresses disagree',
      rule_ids: ['RT-015', 'RT-016'],
    },
  ],
  price_basis: 'inFlow snapshot 2026-10-16',
  quotes: [
    {
      discount: 0,
      freight: 0,
      hst: 1088.76,
      lines: [
        line(1, 'OP', 1, 4955.28, {
          needs_engineering_review: true,
          review_note: 'door hand as written',
        }),
        line(2, 'CL', 1, 1161.94),
      ],
      order_number: 'EST-261084',
      remarks: 'Quotation based on 84 Lorne',
      status: 'generated',
      subtotal: 8375.04,
      total: 9463.8,
      variant: 1,
    },
    {
      discount: 0,
      freight: 0,
      hst: 1288.41,
      lines: [
        line(1, 'OP', 1, 4955.28),
        line(2, 'CL', 1, 1161.94),
        line(3, 'DT', 1, 698.5),
      ],
      status: 'generated',
      subtotal: 9910.0,
      total: 11196.41,
      variant: 2,
    },
    { reason: 'No valid third option', status: 'no_valid_option', variant: 3 },
  ],
  release_status: 'REVIEW',
  rulebook_version: 'v1.1',
  warnings: [{ message: 'freight addresses disagree', rule: 'RT-015' }],
}

describe('quoteRunToLegacyResult', () => {
  const r = quoteRunToLegacyResult(output)

  it('writes the line items, totals and remarks under the form headings of each quote', () => {
    expect(r['Line Item']).toEqual([
      {
        '#': 1,
        'Description': 'OP description',
        'Discount': 0,
        'Needs Engineering Review': 'door hand as written',
        'Price': 4955.28,
        'Product': 'OP',
        'Qty': 1,
        'Subtotal': 4955.28,
      },
      {
        '#': 2,
        'Description': 'CL description',
        'Discount': 0,
        'Price': 1161.94,
        'Product': 'CL',
        'Qty': 1,
        'Subtotal': 1161.94,
      },
    ])
    expect(r.Subtotal).toBe(8375.04)
    expect(r.HST).toBe(1088.76)
    expect(r.Total).toBe(9463.8)
    expect(r.Remarks).toBe('Quotation based on 84 Lorne')
    expect(r['Order Number']).toBe('EST-261084')
    expect((r['quote_2 Line Item'] as unknown[]).length).toBe(3)
    expect(r['quote_2 Total']).toBe(11196.41)
  })

  it('a quote that was not generated becomes its empty-panel status and reason, with no lines', () => {
    expect(r.quote_3).toEqual({
      Reason: 'No valid third option',
      Status: 'no valid option',
    })
    expect(r['quote_3 Line Item']).toBeUndefined()
  })

  it('compares Quote 2 with Quote 1: the total change and the lines added', () => {
    const compare = (r.compare as Record<string, Record<string, unknown>>)
      .quote_2
    expect(compare['Total vs Quote 1']).toBe('+$1,732.61')
    expect(compare['Lines added']).toEqual([
      { Description: 'DT description', Price: 698.5, Product: 'DT', Qty: 1 },
    ])
    expect((r.compare as object) && 'quote_3' in (r.compare as object)).toBe(
      false,
    )
  })

  it('draws held items, release status, reasons and alignment as readable rows and lists', () => {
    expect(r['Held Items']).toEqual([
      {
        Item: 'Freight',
        Level: 'REVIEW',
        Needed: 'approval',
        Reason: 'addresses disagree',
        Rules: 'RT-015, RT-016',
      },
    ])
    expect(r['Release Status']).toBe('REVIEW')
    expect(r['Rulebook Version']).toBe('v1.1')
    expect(r['Car Door Decision']).toBe('default adaptor')
    expect(r['Release Reasons']).toEqual(['freight addresses disagree'])
    expect(r['Estimator Alignment']).toEqual([
      'Some items are not aligned with the estimator scope',
      'Clutch: held (family unknown)',
    ])
  })

  it("uses the agent's own assumptions and release reasons when it gives them, and traces each line", () => {
    const own = quoteRunToLegacyResult({
      ...output,
      assumptions: ['operator qty 1'],
      release_reasons: ['custom clutch'],
    })
    expect(own.Assumptions).toEqual(['operator qty 1'])
    expect(own['Release Reasons']).toEqual(['custom clutch'])
    expect(r['Line Traceability']).toEqual([
      { Line: 1, Product: 'OP', Rules: 'BUNDLE-001', Why: 'OP requested' },
      { Line: 2, Product: 'CL', Rules: 'BUNDLE-001', Why: 'CL requested' },
    ])
  })

  it('never produces a value the screen would show as raw JSON: only text, numbers, string lists and flat rows (compare is read as text and tables)', () => {
    const flat = (v: unknown): boolean =>
      v === null || ['string', 'number', 'boolean'].includes(typeof v)
    for (const [key, value] of Object.entries(r)) {
      if (key === 'compare' || (key.startsWith('quote_') && !key.includes(' ')))
        continue
      if (Array.isArray(value)) {
        for (const item of value)
          expect(flat(item) || Object.values(item as object).every(flat)).toBe(
            true,
          )
      } else expect(flat(value)).toBe(true)
    }
  })

  it('survives an empty or odd output', () => {
    expect(quoteRunToLegacyResult(undefined)).toEqual({})
    expect(quoteRunToLegacyResult(null)).toEqual({})
    expect(
      quoteRunToLegacyResult({ hold_items: 3, quotes: 'x', warnings: 'x' }),
    ).toEqual({})
  })
})

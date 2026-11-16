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
        'Needs Engineering Review': true,
        'Note': 'door hand as written',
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

// The shape of the 82 Lorne run of the quote agent (contract fields added by the parity work).
const lorneLine = (
  n: number,
  code: string,
  price: number,
  extra: Record<string, unknown> = {},
) => ({
  category: 'other',
  code,
  description: `${code} description`,
  discount: 0,
  line_no: n,
  line_total: price,
  qty: 1,
  rule_ids: ['BUNDLE-001'],
  trace: {
    quantity_source: `1 taken from the door schedule (${code})`,
    source_quote: `${code} requested`,
    why: `RFQ scope calls for ${code}`,
  },
  unit_price: price,
  ...extra,
})

const lorne = {
  assumptions: [
    'operator qty 1, door family 1S, hand L',
    'clutch priced as the GAL variant, please confirm the OEM',
  ],
  compare: [
    {
      added: [
        {
          code: 'SGV2_GOV',
          description: 'Governor',
          qty: 1,
          unit_price: 1732.61,
        },
      ],
      changed: [{ from: 'none', to: 'recommended governor', what: 'Governor' }],
      removed: [],
      summary: 'Quote 2 adds the recommended governor',
      total_delta: 1732.61,
      variant: 2,
    },
  ],
  hold_items: [
    {
      item: 'Car doors default adaptor priced',
      level: 'REVIEW',
      needed: 'confirm OEM',
      reason: 'DOOR-006',
      rule_ids: ['DOOR-006', 'DOOR-008'],
    },
    {
      item: 'Freight',
      level: 'REVIEW',
      needed: 'estimator approval',
      reason: 'shipping and project address disagree',
      rule_ids: ['RT-015'],
    },
  ],
  quotes: [
    {
      discount: 0,
      freight: 0,
      hst: 1088.76,
      lines: [
        lorneLine(1, 'SGV2_DOOR_OP_1S42_L', 4955.28, {
          needs_engineering_review: true,
          note: 'door hand as written on the form',
        }),
        lorneLine(2, 'SGV2(1S)_PANEL_ADAPTOR_GAL42_LH', 264.32, {
          needs_engineering_review: true,
          note: 'DEFAULT adaptor per FTL',
        }),
        lorneLine(3, 'SGV2_CLUTCH_G.M.D._L', 1161.94, {
          needs_engineering_review: true,
          note: 'confirm OTIS/WEST/GAL family',
        }),
        lorneLine(4, 'SGV2_DOOR_TOOLS', 698.5, {
          needs_engineering_review: true,
          note: 'chargeable programming tool',
        }),
        lorneLine(5, 'SGV2_CAR_DOOR_RESTRICTOR', 0),
        lorneLine(6, 'FS_VISIONPLUS_3D_CAR_DOOR_DET', 1295),
      ],
      remarks: 'Quotation based on 84 Lorne St - Sudbury',
      status: 'generated',
      subtotal: 8375.04,
      total: 9463.8,
      variant: 1,
    },
    {
      discount: 0,
      freight: 0,
      hst: 1437.4,
      lines: [lorneLine(1, 'SGV2_DOOR_OP_1S42_L', 4955.28)],
      status: 'generated',
      subtotal: 9807.65,
      total: 11196.41,
      variant: 2,
    },
    { reason: 'No valid third option', status: 'no_valid_option', variant: 3 },
  ],
  release_reasons: [
    'car doors default adaptor priced (DOOR-006)',
    'freight: shipping and project address disagree',
  ],
  release_status: 'REVIEW',
}

describe('quoteRunToLegacyResult on the 82 Lorne run', () => {
  const r = quoteRunToLegacyResult(lorne)
  const rows = r['Line Item'] as Array<Record<string, unknown>>

  it('has the six lines with their prices and the Quote 1 totals', () => {
    expect(rows.map((x) => x.Price)).toEqual([
      4955.28, 264.32, 1161.94, 698.5, 0, 1295,
    ])
    expect(rows.reduce((a, x) => a + (x.Subtotal as number), 0)).toBeCloseTo(
      8375.04,
      2,
    )
    expect([r.Subtotal, r.HST, r.Total]).toEqual([8375.04, 1088.76, 9463.8])
  })

  it("flags the four lines that need engineering review, with the agent's note, and not the others", () => {
    expect(rows.map((x) => x['Needs Engineering Review'])).toEqual([
      true,
      true,
      true,
      true,
      undefined,
      undefined,
    ])
    expect(rows.map((x) => x.Note)).toEqual([
      'door hand as written on the form',
      'DEFAULT adaptor per FTL',
      'confirm OTIS/WEST/GAL family',
      'chargeable programming tool',
      undefined,
      undefined,
    ])
  })

  it('reads Line Traceability from trace.why and trace.quantity_source', () => {
    const trace = r['Line Traceability'] as Array<Record<string, unknown>>
    expect(trace).toHaveLength(6)
    expect(trace[0]).toMatchObject({
      'Line': 1,
      'Quantity Source': '1 taken from the door schedule (SGV2_DOOR_OP_1S42_L)',
      'Why': 'RFQ scope calls for SGV2_DOOR_OP_1S42_L',
    })
  })

  it("uses the agent's assumptions, release reasons and compare as they are", () => {
    expect(r.Assumptions).toEqual(lorne.assumptions)
    expect(r['Release Reasons']).toEqual(lorne.release_reasons)
    expect(
      (r.compare as Record<string, Record<string, unknown>>).quote_2,
    ).toEqual({
      'Lines added': [
        {
          Description: 'Governor',
          Price: 1732.61,
          Product: 'SGV2_GOV',
          Qty: 1,
        },
      ],
      'Summary': 'Quote 2 adds the recommended governor',
      'Total vs Quote 1': '+$1,732.61',
      'What changed': [
        { From: 'none', To: 'recommended governor', What: 'Governor' },
      ],
    })
    expect(r.quote_3).toEqual({
      Reason: 'No valid third option',
      Status: 'no valid option',
    })
    expect(r['Held Items']).toHaveLength(2)
  })

  it('an older run (no compare, no release_reasons, no trace.why) still gets the earlier fallbacks', () => {
    const old = quoteRunToLegacyResult({
      quotes: lorne.quotes.map((q) => ({
        ...q,
        lines: q.lines?.map((l) => ({
          ...l,
          trace: { source_quote: 'asked for' },
        })),
      })),
      warnings: [{ message: 'freight addresses disagree', rule: 'RT-015' }],
    })
    expect(
      (old['Line Traceability'] as Array<Record<string, unknown>>)[0].Why,
    ).toBe('asked for')
    expect(old['Release Reasons']).toEqual(['freight addresses disagree'])
    expect(
      (old.compare as Record<string, Record<string, unknown>>).quote_2[
        'Total vs Quote 1'
      ],
    ).toBeDefined()
  })
})

describe('header block', () => {
  it('writes the output header under the headings of the form fields it fills', () => {
    const r = quoteRunToLegacyResult({
      header: {
        billing_address: '1 Main St, Toronto',
        company_name: 'Acme Elevators',
        contact: 'Julie House',
        date: '2026-11-16',
        email: 'julie@example.com',
        invoice_type: 'Quote',
        phone: '555-0100',
        shipping_address: '84 Lorne St, Sudbury',
      },
    })
    expect(r).toMatchObject({
      'Billing Address': '1 Main St, Toronto',
      'Company Name': 'Acme Elevators',
      'Contact': 'Julie House',
      'Date': '2026-11-16',
      'Email': 'julie@example.com',
      'Invoice Type': 'Quote',
      'Phone Number': '555-0100',
      'Shipping Address': '84 Lorne St, Sudbury',
    })
  })
  it('leaves out header values the agent left empty', () => {
    expect(
      quoteRunToLegacyResult({ header: { company_name: ' ', email: '' } }),
    ).toEqual({})
  })
})

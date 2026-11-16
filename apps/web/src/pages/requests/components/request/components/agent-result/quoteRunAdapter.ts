import { diffQuoteLineItems } from '../generic-overview/quoteVariants'

type Line = {
  category?: string
  code?: string
  description?: string
  discount?: number
  line_no?: number
  line_total?: number
  needs_engineering_review?: boolean
  /** The note of the review flag (contract field `note`). */
  note?: string
  qty?: number
  /** Older runs: before trace.quantity_source / the note existed. */
  qty_source?: string
  review_note?: string
  rule_ids?: string[]
  trace?: {
    doc_id?: string
    page?: null | number
    quantity_source?: string
    source_quote?: string
    why?: string
  }
  unit_price?: number
  why?: string
}
type Out = Record<string, unknown>

type Quote = {
  discount?: number
  freight?: number
  hst?: number
  lines?: Line[]
  order_number?: string
  reason?: string
  remarks?: string
  rule_ids?: string[]
  status?: string
  subtotal?: number
  total?: number
  variant?: number
}

/**
 * The quote screen (the legacy Quote components) reads a flat "result" dictionary keyed by the form's own headings ("Line Item",
 * "quote_2 Line Item", "Subtotal", "quote_2 HST", "Remarks", ...). This turns the run output of a quote agent into that dictionary, so the
 * screen draws what the form does not hold (held items, assumptions, release reasons, traceability, compare, release status) and has a
 * fallback for what the form does hold. Only strings, numbers, string lists and lists of flat rows come out: the screen must never get an
 * object it would show as JSON.
 *
 * Input: the output of the quote agent contract (`contracts/agent-builder/quote/output.schema.json`). Every key is optional.
 */
type Row = Record<string, boolean | number | string>

const PREFIX: Record<number, string> = { 1: '', 2: 'quote_2 ', 3: 'quote_3 ' }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((v) => text(v)).filter((v) => v.length > 0)
    : []
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const lineRow = (line: Line): Row => {
  const row: Row = {
    '#': line.line_no ?? '',
    'Description': text(line.description),
    'Discount': line.discount ?? 0,
    'Price': line.unit_price ?? 0,
    'Product': text(line.code),
    'Qty': line.qty ?? 0,
    'Subtotal': line.line_total ?? (line.qty ?? 0) * (line.unit_price ?? 0),
  }
  const note = text(line.note) || text(line.review_note)
  if (line.needs_engineering_review === true)
    row['Needs Engineering Review'] = true
  // The screen shows the note under the line (red while the flag is not approved).
  if (note) row.Note = note
  return row
}

/** One row per line: why it is there and where its quantity comes from (what the agent recorded; nothing is invented). */
const traceRow = (line: Line): null | Row => {
  const why =
    text(line.trace?.why) || text(line.why) || text(line.trace?.source_quote)
  const qtySource = text(line.trace?.quantity_source) || text(line.qty_source)
  const rules = list(line.rule_ids).join(', ')
  if (!why && !qtySource && !rules) return null
  const row: Row = { Line: line.line_no ?? '', Product: text(line.code) }
  if (why) row.Why = why
  if (qtySource) row['Quantity Source'] = qtySource
  if (rules) row.Rules = rules
  return row
}

const money = (value: number) =>
  `${value < 0 ? '-' : '+'}$${Math.abs(value).toLocaleString('en-CA', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`

/** What changed in Quote 2 / 3 against Quote 1, as short facts and flat tables (the screen draws an object as text and its arrays as tables). */
const compareFor = (
  base: Quote | undefined,
  other: Quote,
): null | Record<string, unknown> => {
  if (!base || other.status !== 'generated') return null
  const diff = diffQuoteLineItems(
    (base.lines ?? []).map(lineRow),
    (other.lines ?? []).map(lineRow),
  )
  const delta = (num(other.total) ?? 0) - (num(base.total) ?? 0)
  const out: Record<string, unknown> = {
    'Total vs Quote 1': Math.abs(delta) < 0.005 ? 'no change' : money(delta),
  }
  const rows = (
    items: Array<{
      description: string
      price: number
      product: string
      qty: number
    }>,
  ) =>
    items.map((i) => ({
      Description: i.description,
      Price: i.price,
      Product: i.product,
      Qty: i.qty,
    }))
  if (diff.added.length) out['Lines added'] = rows(diff.added)
  if (diff.removed.length) out['Lines removed'] = rows(diff.removed)
  if (diff.priceChanged.length)
    out['Price changed'] = diff.priceChanged.map((i) => ({
      'Price before': i.beforePrice,
      'Price now': i.price,
      'Product': i.product,
    }))
  if (diff.qtyChanged.length)
    out['Quantity changed'] = diff.qtyChanged.map((i) => ({
      'Product': i.product,
      'Qty before': i.beforeQty,
      'Qty now': i.qty,
    }))
  return out
}

type CompareEntry = {
  added?: Array<Record<string, unknown>>
  changed?: Array<Record<string, unknown>>
  removed?: Array<Record<string, unknown>>
  summary?: string
  total_delta?: number
  variant?: number
}

/** The agent's own comparison of Quote 2 / 3 with Quote 1 (contract field `compare`), as short facts and flat tables. */
const compareFromAgent = (entry: CompareEntry): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  const delta = num(entry.total_delta)
  if (delta !== undefined)
    out['Total vs Quote 1'] =
      Math.abs(delta) < 0.005 ? 'no change' : money(delta)
  if (text(entry.summary)) out.Summary = text(entry.summary)
  const rows = (items: Array<Record<string, unknown>> | undefined) =>
    (items ?? []).map((i) => ({
      Description: text(i.description),
      Price: num(i.unit_price) ?? 0,
      Product: text(i.code),
      Qty: num(i.qty) ?? 0,
    }))
  if (entry.added?.length) out['Lines added'] = rows(entry.added)
  if (entry.removed?.length) out['Lines removed'] = rows(entry.removed)
  if (entry.changed?.length)
    out['What changed'] = entry.changed.map((c) => ({
      From: text(c.from),
      To: text(c.to),
      What: text(c.what),
    }))
  return out
}

/** Output `header` key -> the heading of the form control it fills (the mapper's header fields). */
export const HEADER_KEYS: Array<[string, string]> = [
  ['company_name', 'Company Name'],
  ['invoice_type', 'Invoice Type'],
  ['billing_address', 'Billing Address'],
  ['email', 'Email'],
  ['shipping_address', 'Shipping Address'],
  ['contact', 'Contact'],
  ['phone', 'Phone Number'],
  ['date', 'Date'],
  ['payment_terms', 'Payment Terms'],
]

/** Headings of the header block in the order the legacy screen shows them (Project type comes from the Qualify step, so only the form has it). */
export const HEADER_HEADINGS = [
  'Project type',
  'Company Name',
  'Invoice Type',
  'Billing Address',
  'Email',
  'Shipping Address',
  'Contact',
  'Phone Number',
  'Date',
]

export const quoteRunToLegacyResult = (output: unknown): Out => {
  const o = (output && typeof output === 'object' ? output : {}) as Record<
    string,
    unknown
  >
  const quotes = (Array.isArray(o.quotes) ? o.quotes : []) as Quote[]
  const byVariant = new Map<number, Quote>(
    quotes.map((q, i) => [q.variant ?? i + 1, q]),
  )
  const result: Out = {}
  const agentCompare = new Map<number, CompareEntry>(
    (Array.isArray(o.compare) ? (o.compare as CompareEntry[]) : [])
      .filter((c) => c && typeof c.variant === 'number')
      .map((c) => [c.variant as number, c]),
  )
  for (const [variant, entry] of agentCompare) {
    const compare = compareFromAgent(entry)
    if (Object.keys(compare).length)
      result.compare = {
        ...(result.compare as object),
        [`quote_${variant}`]: compare,
      }
  }

  for (const [variant, quote] of byVariant) {
    const p = PREFIX[variant]
    if (p === undefined) continue
    const generated = quote.status === undefined || quote.status === 'generated'
    if (generated) {
      result[`${p}Line Item`] = (quote.lines ?? []).map(lineRow)
      for (const [key, value] of [
        ['Subtotal', quote.subtotal],
        ['Discount', quote.discount],
        ['Freight', quote.freight],
        ['HST', quote.hst],
        ['Total', quote.total],
      ] as const) {
        const n = num(value)
        if (n !== undefined) result[`${p}${key}`] = n
      }
      const remarks = text(quote.remarks)
      if (remarks) result[`${p}Remarks`] = remarks
      const trace = (quote.lines ?? [])
        .map(traceRow)
        .filter((r): r is Row => r !== null)
      if (trace.length) result[`${p}Line Traceability`] = trace
    } else if (variant === 2 || variant === 3) {
      // The screen's empty panel for a quote that was not generated: its status and the reason.
      result[`quote_${variant}`] = {
        Reason: text(quote.reason),
        Status: text(quote.status).replace(/_/g, ' '),
      }
    }
    if (variant !== 1 && !agentCompare.has(variant)) {
      // Older runs have no `compare`: derive it from the lines.
      const compare = compareFor(byVariant.get(1), quote)
      if (compare)
        result.compare = {
          ...(result.compare as object),
          [`quote_${variant}`]: compare,
        }
    }
    const order = text(quote.order_number)
    if (order)
      result[variant === 1 ? 'Order Number' : `Quote_${variant} Order Number`] =
        order
  }

  // The customer block of the form (the screen shows these as editable form fields above the quotes).
  const header = (
    o.header && typeof o.header === 'object' ? o.header : {}
  ) as Record<string, unknown>
  for (const [key, heading] of HEADER_KEYS)
    if (text(header[key])) result[heading] = text(header[key])

  if (!result['Order Number'] && text(o.estimate_number))
    result['Order Number'] = text(o.estimate_number)

  const scalars: Array<[string, unknown]> = [
    ['Release Status', o.release_status],
    ['Rulebook Version', o.rulebook_version],
    ['Price Basis', o.price_basis],
    ['Car Door Decision', text(o.car_door_decision).replace(/_/g, ' ')],
    ['Internal Notes', o.internal_notes],
  ]
  for (const [key, value] of scalars) if (text(value)) result[key] = text(value)

  const held = (Array.isArray(o.hold_items) ? o.hold_items : []) as Array<
    Record<string, unknown>
  >
  if (held.length)
    result['Held Items'] = held.map((h) => ({
      Item: text(h.item),
      Level: text(h.level),
      Needed: text(h.needed),
      Reason: text(h.reason),
      Rules: list(h.rule_ids).join(', '),
    }))

  const assumptions = list(o.assumptions)
  if (assumptions.length) result.Assumptions = assumptions

  // Why the quote cannot be released: the agent's own list when it gives one, else its warnings.
  const warnings = (Array.isArray(o.warnings) ? o.warnings : []) as Array<
    Record<string, unknown>
  >
  const reasons = list(o.release_reasons)
  const fromWarnings = warnings
    .map((w) => text(w.message))
    .filter((m) => m.length > 0)
  const release = reasons.length ? reasons : fromWarnings
  if (release.length) result['Release Reasons'] = release

  const alignment = o.estimator_alignment as
    undefined | { aligned?: boolean; items?: Array<Record<string, unknown>> }
  if (alignment && typeof alignment === 'object') {
    const lines = (alignment.items ?? []).map(
      (i) =>
        `${text(i.item)}: ${text(i.result)}${text(i.reason) ? ` (${text(i.reason)})` : ''}`,
    )
    if (typeof alignment.aligned === 'boolean')
      lines.unshift(
        alignment.aligned
          ? 'All items aligned with the estimator scope'
          : 'Some items are not aligned with the estimator scope',
      )
    if (lines.length) result['Estimator Alignment'] = lines
  }
  return result
}

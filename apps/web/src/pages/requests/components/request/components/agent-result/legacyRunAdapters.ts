/**
 * The legacy agent screens (QualifyAgentResultView) read a flat "result" dictionary keyed by readable headings ("Qualify", "Confidence",
 * "Matched Items", ...): scalars become header fields, long text becomes a highlighted card, string lists become flag chips and lists of
 * flat rows become tables. These adapters turn the run output of a generic Agent node into that dictionary. Only strings, numbers, string
 * lists and lists of flat rows come out: the screen must never get an object it would show as JSON. Nothing is invented: a key the run
 * does not have is left out.
 */

type Out = Record<string, unknown>
type Ref = { doc_id?: string; page?: null | number; quote?: string }
type Row = Record<string, number | string>

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
const rows = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.map(obj) : []
const text = (value: unknown) =>
  typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : ''
const list = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.map((v) => text(v)).filter((v) => v.length > 0)
    : []
const words = (value: unknown) => text(value).replace(/_/g, ' ')
const yesNo = (value: unknown) =>
  value === true ? 'Yes' : value === false ? 'No' : ''

/** "f1-email-att1 · page 6" */
const where = (ref: Ref | undefined) => {
  if (!ref) return ''
  const doc = text(ref.doc_id)
  const page = typeof ref.page === 'number' ? `page ${ref.page}` : ''
  return [doc, page].filter(Boolean).join(' · ')
}

/** Puts the non-empty cells of a row in order; a row with no text at all is dropped. */
const row = (cells: Array<[string, unknown]>): null | Row => {
  const out: Row = {}
  for (const [key, value] of cells) {
    const v = typeof value === 'number' ? value : text(value)
    if (v !== '') out[key] = v
  }
  return Object.keys(out).length ? out : null
}
const table = (items: Array<null | Row>) =>
  items.filter((r): r is Row => r !== null)

const put = (out: Out, key: string, value: unknown) => {
  if (Array.isArray(value)) {
    if (value.length) out[key] = value
    return
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out[key] = value
    return
  }
  const v = text(value)
  if (v) out[key] = v
}

/** Agent decisions ("qualify", "needs_review") as the screen's decision pill reads them. */
const decisionLabel = (value: unknown) => {
  const d = words(value).toLowerCase()
  if (d === 'qualify') return 'Qualify'
  if (d === 'disqualify') return 'Disqualify'
  if (d === 'needs review' || d === 'need review') return 'Needs Review'
  return words(value)
}

/** 0.87 -> 87 (the screen prints "87% Confidence"); a value already in percent stays. */
const percent = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.round(value <= 1 ? value * 100 : value)
}

/**
 * Qualify agent output (decision, confidence, project/customer, reasoning, flags, matched/excluded items, cited reasons) -> the legacy
 * qualifier_result. Header fields come first: the screen uses the first short value as its title.
 */
export const qualifyRunToLegacyResult = (output: unknown): Out => {
  const o = obj(output)
  const out: Out = {}
  put(out, 'Project', o.project_name)
  put(out, 'Customer Name', o.customer_name)
  put(out, 'Project Type', words(o.project_type))
  put(out, 'Deadline', o.deadline)
  put(out, 'Content Missing', yesNo(o.missing_content))
  put(out, 'Rules Applied', list(o.rule_ids).join(', '))
  put(out, 'Qualify', decisionLabel(o.decision))
  put(out, 'Confidence', percent(o.confidence))
  put(out, 'AI Insight', o.ai_insight)
  put(out, 'Reasoning', o.reasoning)
  put(out, 'Flags', list(o.flags))
  put(
    out,
    'Matched Items',
    table(
      rows(o.matched_items).map((m) =>
        row([
          ['Item', m.item],
          ['Category', words(m.category)],
          ['Match', words(m.match)],
          ['Catalog Ref', m.catalog_ref],
          ['Engineering Review', yesNo(m.needs_engineering_review)],
          ['Note', m.note],
          ['Evidence', obj(m.evidence).quote],
          ['Source', where(obj(m.evidence) as Ref)],
        ]),
      ),
    ),
  )
  put(
    out,
    'Excluded Items',
    table(
      rows(o.excluded_items).map((x) =>
        row([
          ['Item', x.item],
          ['Reason', x.reason],
          ['Evidence', obj(x.evidence).quote],
          ['Source', where(obj(x.evidence) as Ref)],
        ]),
      ),
    ),
  )
  put(
    out,
    'Cited Reasons',
    table(
      rows(o.reasons).map((r) =>
        row([
          ['Reason', r.text],
          ['Rule', r.rule_id],
          ['Evidence', obj(r.ref).quote],
          ['Source', where(obj(r.ref) as Ref)],
        ]),
      ),
    ),
  )
  return out
}

const STANDARD_REQUEST_FIELDS = [
  'contact_email',
  'contact_name',
  'contact_phone',
  'customer_name',
  'deadline',
  'project_name',
  'request_summary',
  'site_address',
]
const STANDARD_OUTPUT_KEYS = [
  'spec_doc_id',
  'status',
  'summary',
  // shown by their own rows or not at all
  'documents',
  'headings',
  'needs_ocr',
  'rfq',
  'unreadable',
  'warnings',
]
const shown = (value: unknown) =>
  typeof value === 'boolean' ? yesNo(value) : value
const fieldLabel = (key: string) =>
  key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' ')

/**
 * Document preparation output (the request details read from the RFQ, the documents received, warnings, OCR / unreadable lists) -> the
 * same flat dictionary, so it is drawn with the legacy result layout.
 */
export const documentPrepRunToLegacyResult = (output: unknown): Out => {
  const o = obj(output)
  const rfq = obj(o.rfq)
  const out: Out = {}
  put(out, 'Project Name', rfq.project_name)
  put(out, 'Customer Name', rfq.customer_name)
  put(out, 'Contact Name', rfq.contact_name)
  put(out, 'Contact Email', rfq.contact_email)
  put(out, 'Contact Phone', rfq.contact_phone)
  put(out, 'Site Address', rfq.site_address)
  put(out, 'Deadline', rfq.deadline)
  put(out, 'Status', words(o.status))
  put(out, 'Specification', o.spec_doc_id)
  put(out, 'Request Summary', rfq.request_summary)
  for (const d of Array.isArray(o.other_details) ? o.other_details : [])
    put(out, String(obj(d).name ?? ''), obj(d).value)
  put(out, 'Summary', o.summary)
  put(out, 'Warnings', list(o.warnings))
  put(out, 'Needs OCR', list(o.needs_ocr))
  put(out, 'Unreadable', list(o.unreadable))
  put(
    out,
    'Documents',
    table(
      rows(o.documents).map((d) =>
        row([
          ['Document', d.name],
          ['Role', words(d.role)],
          ['Kind', words(d.kind)],
          ['Pages', typeof d.page_count === 'number' ? d.page_count : ''],
          ['Status', words(d.status)],
          ['Reason', d.reason],
          ['Id', d.doc_id],
        ]),
      ),
    ),
  )
  // Fields added in the Output fields editor: shown by their names, after the standard ones.
  for (const [key, value] of Object.entries(rfq))
    if (!STANDARD_REQUEST_FIELDS.includes(key)) put(out, fieldLabel(key), shown(value))
  for (const [key, value] of Object.entries(o))
    if (
      !STANDARD_OUTPUT_KEYS.includes(key) &&
      ['boolean', 'number', 'string'].includes(typeof value)
    )
      put(out, fieldLabel(key), shown(value))
  return out
}

/** Which result screen draws a generic Agent node's run. */
export type AgentScreen = 'default' | 'documents' | 'qualify' | 'quote'

/**
 * Picks the screen from the node's display.renderer when set, else from the agent that ran (run.agent) or the agent the node is set
 * to run (agentNode.agentSlug): every generic node has type "AGENT", so the slug is what tells a Qualify agent from a Quote agent.
 */
export const resolveAgentScreen = (
  renderer: string | undefined,
  agentSlug: string | undefined,
  /** The run output, when there is one: the quote screen needs quotes in it. */
  output?: unknown,
): AgentScreen => {
  const slug = String(agentSlug || '').toLowerCase()
  const fromSlug: AgentScreen = !slug
    ? 'default'
    : slug.includes('quote') || slug.includes('estimat')
      ? 'quote'
      : slug.includes('qualif')
        ? 'qualify'
        : slug.includes('document-prep') ||
            slug.includes('doc-prep') ||
            slug.includes('preparation')
          ? 'documents'
          : 'default'
  // A run with no quotes in it (document preparation, qualify) would show empty quote cards on the quote screen, whatever the node says.
  const hasQuotes = output === undefined || Array.isArray(obj(output).quotes)
  if (renderer === 'quote-form')
    return hasQuotes || fromSlug === 'default' ? 'quote' : fromSlug
  if (renderer === 'qualify' || renderer === 'documents') return renderer
  if (renderer === 'default') return 'default'
  return fromSlug
}

import { api } from './client'

/* ---------- workflows the user can start ---------- */

export interface WorkflowSummary {
  id: string
  name: string
}

/** Published workflows the user may use (`GET /api/workflows`, status 1), the same list the web app's Requests page shows. */
export async function listWorkflows(): Promise<WorkflowSummary[]> {
  const { data } = await api.get('/workflows')
  const items: { id?: string; name?: string; status?: number | string }[] = Array.isArray(data?.items)
    ? data.items
    : Array.isArray(data)
      ? data
      : []
  return items
    .filter((w) => w.id && (w.status === 1 || w.status === '1' || w.status === 'Published' || w.status === 'Active'))
    .map((w) => ({ id: String(w.id), name: String(w.name ?? 'Workflow') }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export interface WorkflowDetail {
  id: string
  name: string
  formId: string
  repositoryId: string
  /** Parsed workflowJson (the designer graph: blocks, rules, settings). */
  graph: Record<string, unknown> | null
}

function parseJson(value: unknown): Record<string, unknown> | null {
  if (!value) return null
  if (typeof value === 'object') return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  return null
}

function dig(obj: unknown, ...path: string[]): unknown {
  let cur: unknown = obj
  for (const key of path) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

/** `GET /api/workflows/{id}`. The form and repository fall back the same way the web app does (useWorkflowForm.ts). */
export async function getWorkflow(id: string): Promise<WorkflowDetail> {
  const { data } = await api.get(`/workflows/${id}`)
  const graph = parseJson(data?.workflowJson) ?? parseJson(data?.flowJson)
  const flow = parseJson(dig(graph, 'flowJson'))
  const formId =
    data?.formId ??
    data?.wFormId ??
    dig(data, 'settings', 'general', 'initiateUsing', 'formId') ??
    dig(graph, 'settings', 'general', 'initiateUsing', 'formId') ??
    dig(flow, 'settings', 'general', 'initiateUsing', 'formId') ??
    data?.form ??
    ''
  const repositoryId =
    data?.repositoryId ??
    dig(data, 'settings', 'general', 'initiateUsing', 'repositoryId') ??
    dig(graph, 'settings', 'general', 'initiateUsing', 'repositoryId') ??
    dig(flow, 'settings', 'general', 'initiateUsing', 'repositoryId') ??
    ''
  return { id: String(data?.id ?? id), name: String(data?.name ?? ''), formId: String(formId || ''), repositoryId: String(repositoryId || ''), graph }
}

/* ---------- workflow forms ---------- */

export type WfKind = 'text' | 'textarea' | 'number' | 'date' | 'datetime' | 'time' | 'select' | 'yesno'

export interface WfField {
  id: string
  label: string
  type: string
  kind: WfKind
  required: boolean
  readOnly: boolean
  options: string[]
}

export interface WfForm {
  fields: WfField[]
  /** Every required field that is shown and editable, whatever its type (checked before a request is started). */
  required: { id: string; label: string }[]
  /** True when the form has table or dynamic-table fields (their column rules only run in EZOFIS). */
  hasTables: boolean
  /** Why this form must be filled in EZOFIS instead (empty = the add-in can fill it). */
  blockers: string[]
  /** True when the form has rules (conditional show/require), which the add-in does not run. */
  hasRules: boolean
}

const PRESENTATIONAL = new Set(['HEADING', 'LABEL', 'DIVIDER', 'PARAGRAPH'])
const TEXT_TYPES = new Set(['SHORT_TEXT', 'EMAIL', 'PHONE_NUMBER', 'URL', 'CITY', 'STATE', 'COUNTRY', 'POSTALCODE'])
const NUMBER_TYPES = new Set(['NUMBER', 'COUNTER', 'CURRENCY_AMOUNT'])
const SELECT_TYPES = new Set(['SINGLE_SELECT', 'SINGLE_CHOICE'])

type RawField = Record<string, unknown> & { settings?: Record<string, Record<string, unknown>> }

export function isRequired(f: RawField): boolean {
  return (
    dig(f, 'settings', 'validation', 'fieldRule') === 'REQUIRED' ||
    Boolean(f.isRequired || f.required || f.isMandatory || dig(f, 'settings', 'validation', 'required'))
  )
}

export function isHidden(f: RawField): boolean {
  return Boolean(dig(f, 'settings', 'general', 'hidden')) || dig(f, 'settings', 'general', 'visibility') === 'HIDDEN' || f.hidden === true
}

export function isReadOnly(f: RawField): boolean {
  const vis = dig(f, 'settings', 'general', 'visibility')
  return (
    String(f.type ?? '').toUpperCase() === 'CALCULATED' ||
    Boolean(dig(f, 'settings', 'general', 'readOnly')) ||
    Boolean(dig(f, 'settings', 'specific', 'isReadOnly')) ||
    Boolean(dig(f, 'settings', 'validation', 'readonlySettings', 'isReadOnly')) ||
    vis === 'READ_ONLY' ||
    vis === 'DISABLE' ||
    f.readOnly === true ||
    f.disabled === true
  )
}

/** Dropdown options, as the web app reads them (fieldRendering.ts getFieldOptions). Null = options come from EZOFIS data. */
export function fieldOptions(f: RawField): string[] | null {
  const type = String(f.type ?? '').toUpperCase()
  const specific = (dig(f, 'settings', 'specific') ?? {}) as Record<string, unknown>
  const optionsType = String(specific.optionsType ?? 'CUSTOM').toUpperCase()
  if (optionsType === 'MASTER' || optionsType === 'REPOSITORY') return null
  if (optionsType === 'DYNAMIC') {
    const list = Array.isArray(specific.options) ? specific.options : []
    return list
      .map((o) => (typeof o === 'string' ? o : String((o as Record<string, unknown>)?.name ?? (o as Record<string, unknown>)?.value ?? '')))
      .filter(Boolean)
  }
  const raw = String(specific.customOptions ?? '')
  if (!raw.trim()) return type === 'YES_NO_TOGGLE' ? ['Yes', 'No'] : []
  const split = specific.separateOptionsUsing
  const parts = split === 'NEWLINE' ? raw.split(/\r?\n/) : split === 'COMMA' ? raw.split(',') : raw.includes('\n') ? raw.split(/\r?\n/) : raw.split(',')
  return parts.map((o) => o.trim()).filter(Boolean)
}

function kindFor(type: string): WfKind | null {
  if (TEXT_TYPES.has(type)) return 'text'
  if (type === 'LONG_TEXT') return 'textarea'
  if (NUMBER_TYPES.has(type)) return 'number'
  if (type === 'DATE') return 'date'
  if (type === 'DATE_TIME') return 'datetime'
  if (type === 'TIME') return 'time'
  if (SELECT_TYPES.has(type)) return 'select'
  if (type === 'YES_NO_TOGGLE') return 'yesno'
  return null
}

/** The object holding `panels`, unwrapping `.data`, `._json`, `.formJson` the way the web app does. */
function formRoot(input: unknown): Record<string, unknown> | null {
  let cur = parseJson(input)
  for (let i = 0; i < 4 && cur; i++) {
    if (Array.isArray(cur.panels)) return cur
    cur = parseJson(cur._json) ?? parseJson(cur.formJson) ?? parseJson(cur.data)
  }
  return cur && Array.isArray(cur.panels) ? cur : null
}

/**
 * Reads a workflow start form. The server does not check required fields when a request starts, so the add-in only
 * fills forms it fully understands: anything else (rules, tables, files, signatures, master-data dropdowns, an
 * unknown form layout) gets a blocker, and the user is sent to EZOFIS.
 */
export function parseWorkflowForm(rawForm: unknown): WfForm {
  const root = formRoot(rawForm)
  if (!root) return { fields: [], required: [], hasTables: false, blockers: ['This form uses a layout the add-in cannot show.'], hasRules: false }
  const rules = [root.rules, dig(root, 'settings', 'rules')].find((r) => Array.isArray(r)) as unknown[] | undefined
  const hasRules = (rules?.length ?? 0) > 0
  const blockers: string[] = hasRules ? ['This form has rules that only EZOFIS can apply.'] : []
  const fields: WfField[] = []
  const required: { id: string; label: string }[] = []
  let hasTables = false
  for (const panel of root.panels as Record<string, unknown>[]) {
    for (const f of (Array.isArray(panel?.fields) ? panel.fields : []) as RawField[]) {
      const type = String(f.type ?? '').toUpperCase()
      if (type === 'TABLE' || type === 'DYNAMIC_TABLE') hasTables = true
      if (PRESENTATIONAL.has(type) || isHidden(f)) continue
      const label = String(f.label ?? f.name ?? 'Field')
      if (isRequired(f) && !isReadOnly(f) && f.id) required.push({ id: String(f.id), label })
      const kind = kindFor(type)
      const options = kind === 'select' || kind === 'yesno' ? fieldOptions(f) : []
      if (!kind || options === null) {
        if (isRequired(f) && !isReadOnly(f)) blockers.push(`"${label}" can only be filled in EZOFIS.`)
        continue
      }
      fields.push({ id: String(f.id ?? ''), label, type, kind, required: isRequired(f), readOnly: isReadOnly(f), options })
    }
  }
  return { fields: fields.filter((f) => f.id), required, hasTables, blockers, hasRules }
}

export async function getWorkflowForm(formId: string): Promise<WfForm> {
  const { data } = await api.get(`/form/${formId}`)
  return parseWorkflowForm(data?.formJson ?? data)
}

export function missingWfRequired(fields: WfField[], values: Record<string, string>): WfField[] {
  return fields.filter((f) => f.required && !f.readOnly && !(values[f.id] ?? '').trim())
}

/** Pre-fills form fields whose label matches a known value (from the email or the saved document), ignoring case and punctuation. */
export function prefillByLabel(fields: WfField[], known: Record<string, string>): Record<string, string> {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const lookup = new Map(Object.entries(known).filter(([, v]) => v?.trim()).map(([k, v]) => [norm(k), v]))
  const out: Record<string, string> = {}
  for (const f of fields) {
    if (f.readOnly) continue
    const v = lookup.get(norm(f.label))
    if (v === undefined) continue
    if (f.kind === 'select' && f.options.length && !f.options.includes(v)) continue
    out[f.id] = f.kind === 'date' ? v.slice(0, 10) : v
  }
  return out
}

/* ---------- starting a request ---------- */

export interface StagedDocument {
  repositoryId: string
  itemId: string
  fileName: string
}

/** The body for `POST /api/Workflows/{id}/start/json`: form values keyed by field id, documents already in EZOFIS. */
export function startPayload(fields: WfField[], values: Record<string, string>, documents: StagedDocument[], comment = '') {
  const formData: Record<string, string | number> = {}
  for (const f of fields) {
    const v = (values[f.id] ?? '').trim()
    if (!v) continue
    formData[f.id] = f.kind === 'number' && !Number.isNaN(Number(v)) ? Number(v) : v
  }
  return {
    formData,
    stagedFiles: documents.map((d) => ({ repositoryId: d.repositoryId, itemId: d.itemId, fileName: d.fileName })),
    context: comment || undefined,
  }
}

export interface StartedRequest {
  instanceId: string
  requestNo: string
}

export async function startRequest(
  workflowId: string,
  fields: WfField[],
  values: Record<string, string>,
  documents: StagedDocument[],
): Promise<StartedRequest> {
  const { data } = await api.post(`/Workflows/${workflowId}/start/json`, startPayload(fields, values, documents))
  return { instanceId: String(data?.instanceId ?? ''), requestNo: String(data?.requestNo ?? '') }
}

/* ---------- requests the user is part of (for "link to an existing request") ---------- */

export interface MyRequest {
  instanceId: string
  workflowId: string
  requestNo: string
  stage: string
  raisedBy: string
  date: string
  mailbox: 'inbox' | 'sent'
}

interface MailboxRow {
  workflowInstanceId?: string
  workflowId?: string
  referenceNumber?: string
  stage?: string
  createdByName?: string
  createdAtUtc?: string
}

function toRequest(row: MailboxRow, mailbox: 'inbox' | 'sent', workflowId: string): MyRequest | null {
  if (!row.workflowInstanceId) return null
  return {
    instanceId: String(row.workflowInstanceId),
    workflowId: String(row.workflowId ?? workflowId),
    requestNo: String(row.referenceNumber ?? ''),
    stage: String(row.stage ?? ''),
    raisedBy: String(row.createdByName ?? ''),
    date: String(row.createdAtUtc ?? ''),
    mailbox,
  }
}

/** Merges inbox and sent rows: one entry per request, newest first; inbox wins when a request is in both. */
export function mergeRequests(inbox: MailboxRow[], sent: MailboxRow[], workflowId: string): MyRequest[] {
  const byId = new Map<string, MyRequest>()
  for (const r of inbox.map((x) => toRequest(x, 'inbox', workflowId))) if (r && !byId.has(r.instanceId)) byId.set(r.instanceId, r)
  for (const r of sent.map((x) => toRequest(x, 'sent', workflowId))) if (r && !byId.has(r.instanceId)) byId.set(r.instanceId, r)
  return [...byId.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
}

/**
 * Open requests of one workflow that the user is part of (assigned to, raised or acted on):
 * `GET /api/Workflows/inbox` + `GET /api/Workflows/sent`, both filtered to the signed-in user by the API.
 */
export async function listMyRequests(workflowId: string): Promise<MyRequest[]> {
  const params = { workflowId, pageNumber: 1, pageSize: 50 }
  const [inbox, sent] = await Promise.all([
    api.get('/Workflows/inbox', { params }).then((r) => (Array.isArray(r.data?.items) ? r.data.items : [])),
    api.get('/Workflows/sent', { params }).then((r) => (Array.isArray(r.data?.items) ? r.data.items : [])),
  ])
  return mergeRequests(inbox, sent, workflowId)
}

/**
 * Adds a document that is already in EZOFIS to a request, without uploading it again (a second upload would file a
 * second copy in the repository): `GET …/items/{itemId}` for its stored path, then
 * `POST /api/Workflows/{wf}/instances/{id}/attachments/link`.
 */
export async function linkDocumentToRequest(workflowId: string, instanceId: string, doc: StagedDocument): Promise<void> {
  const { data } = await api.get(`/repositories/${doc.repositoryId}/items/${doc.itemId}`)
  const filePath = String(data?.filePath ?? '')
  if (!filePath) throw new Error(`${doc.fileName} has no stored file to link.`)
  await api.post(`/Workflows/${workflowId}/instances/${instanceId}/attachments/link`, {
    fileName: String(data?.fileName ?? doc.fileName),
    filePath,
    fileSize: typeof data?.fileSize === 'number' ? data.fileSize : undefined,
    contentType: typeof data?.fileType === 'string' && data.fileType.includes('/') ? data.fileType : undefined,
  })
}

const startFormCache = new Map<string, Promise<boolean>>()

/** Whether a workflow starts with a form (cached for the session), for the "· has form" hint in the workflow list. */
export function hasStartForm(workflowId: string): Promise<boolean> {
  let p = startFormCache.get(workflowId)
  if (!p) {
    p = getWorkflow(workflowId).then((w) => Boolean(w.formId))
    p.catch(() => startFormCache.delete(workflowId))
    startFormCache.set(workflowId, p)
  }
  return p
}

import { queryItems } from './items'
import { api } from './client'
import type { RepositoryField } from './repositories'
import { storageKey } from '../host'

/* ---------- form fields ---------- */

export type InputKind = 'text' | 'textarea' | 'number' | 'date' | 'datetime' | 'time' | 'select' | 'yesno'

/** A repository field as the save form shows it. */
export interface FormField {
  name: string
  sqlColumnName: string
  /** The repository's own type, e.g. SHORT_TEXT, DATE (sent to OCR). */
  dataType: string
  label: string
  kind: InputKind
  required: boolean
  options: string[]
  /** The repository's naming field: the file name of a saved file comes from its value (see `namingFieldOf`). */
  naming?: boolean
}

// Filled by EZOFIS itself, or too complex for a 360 px pane: left out of the form.
const SKIPPED_TYPES = /^(CALCULATED|AUTO_GENERATED|TABLE|DYNAMIC_TABLE|OMR|LINK)$/i

/** Dropdown values from a field's optionsJson: a list of strings, or of objects with a label/value/name. */
/**
 * A dropdown field's options, read the way the V6 web app reads them (`getSelectOptions` in
 * apps/web/src/pages/folders/hooks/useEditMetadataForm.tsx): a JSON list, possibly stored as JSON inside a JSON string,
 * or wrapped as `{ values: [...] }` / `{ options: [...] }`; items are text, numbers, yes/no, or objects whose value is
 * `value`, else `name` / `label` / `id`. Plain comma-separated text is accepted too.
 */
export function parseOptions(optionsJson: string | null | undefined): string[] {
  if (!optionsJson?.trim()) return []
  let raw: unknown
  try {
    raw = JSON.parse(optionsJson)
    // Some repositories store the list as JSON text inside a JSON string: "[\"Invoice\",\"Credit note\"]".
    if (typeof raw === 'string') raw = JSON.parse(raw)
  } catch {
    if (typeof raw === 'string') return listFromText(raw)
    return listFromText(optionsJson)
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const wrapped = raw as { values?: unknown; options?: unknown }
    raw = Array.isArray(wrapped.values) ? wrapped.values : Array.isArray(wrapped.options) ? wrapped.options : []
  }
  if (typeof raw === 'string') return listFromText(raw)
  if (!Array.isArray(raw)) return []
  return raw
    .map((o) => {
      if (typeof o === 'string' || typeof o === 'number' || typeof o === 'boolean') return String(o)
      if (o && typeof o === 'object') {
        const r = o as Record<string, unknown>
        const name = r.name ?? r.label ?? r.value ?? r.id
        return String(r.value ?? name ?? '')
      }
      return ''
    })
    .map((o) => o.trim())
    .filter(Boolean)
}

function listFromText(text: string): string[] {
  return text.includes(',') ? text.split(',').map((o) => o.trim()).filter(Boolean) : []
}

function kindOf(dataType: string | null, hasOptions: boolean): InputKind {
  const t = (dataType ?? '').toUpperCase()
  if (t === 'DATE') return 'date'
  if (t === 'DATE_TIME') return 'datetime'
  if (t === 'TIME') return 'time'
  if (t === 'NUMBER' || t === 'CURRENCY_AMOUNT') return 'number'
  if (t === 'BOOLEAN') return 'yesno'
  if (t === 'LONG_TEXT') return 'textarea'
  // As in V6: a dropdown field with no options set up is typed in instead (an empty dropdown can't be filled).
  if (hasOptions) return 'select'
  return 'text'
}

/** The fields the user fills in, in the repository's order. Read-only, calculated and table fields are left out. */
/**
 * The repository's naming field, as EZOFIS decides it when it archives a file (`RepositoryArchiveFileNameResolver`): a
 * field outside the folder structure with a level above the folder levels (the highest one), else the last
 * folder-structure field. null: the repository names files by their own name.
 */
export function namingFieldOf(fields: RepositoryField[]): RepositoryField | null {
  const byOrder = (a: RepositoryField, b: RepositoryField) => (a.level ?? 0) - (b.level ?? 0) || (a.orderId ?? 9999) - (b.orderId ?? 9999)
  const folder = fields.filter((f) => f.includeInFolderStructure).sort(byOrder)
  const folderMax = folder.length ? Math.max(...folder.map((f) => f.level ?? 0)) : -1
  const dedicated = fields
    .filter((f) => !f.includeInFolderStructure && (f.level ?? 0) > folderMax)
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || (a.orderId ?? 9999) - (b.orderId ?? 9999) || a.name.localeCompare(b.name))[0]
  return dedicated ?? folder[folder.length - 1] ?? null
}

export function formFields(fields: RepositoryField[]): FormField[] {
  const naming = namingFieldOf(fields)
  return [...fields]
    .filter((f) => !f.isReadOnly && !SKIPPED_TYPES.test(f.dataType ?? ''))
    .sort((a, b) => (a.level ?? 0) - (b.level ?? 0) || (a.orderId ?? 9999) - (b.orderId ?? 9999))
    .map((f) => {
      const options = parseOptions(f.optionsJson)
      return {
        name: f.name,
        sqlColumnName: f.sqlColumnName,
        dataType: f.dataType ?? 'SHORT_TEXT',
        label: f.name,
        kind: kindOf(f.dataType, options.length > 0),
        required: f.isMandatory || f.includeInFolderStructure,
        options,
        ...(naming && f.name === naming.name ? { naming: true } : {}),
      }
    })
}

/** Required fields that are still empty. */
export function missingRequired(fields: FormField[], values: Record<string, string>): FormField[] {
  return fields.filter((f) => f.required && !(values[f.name] ?? '').trim())
}

/** What the email itself can fill in: the received date, sender, subject and Message-ID, matched by field name. */
export function valuesFromEmail(
  fields: FormField[],
  email: { subject: string; fromEmail: string; fromName: string; received: Date; internetMessageId: string },
): Record<string, string> {
  const out: Record<string, string> = {}
  const day = email.received.toISOString().slice(0, 10)
  for (const f of fields) {
    const n = f.name.toLowerCase().replace(/[^a-z]/g, '')
    if (f.kind === 'date' && /(received|email|mail)date|datereceived/.test(n)) out[f.name] = day
    else if (f.kind === 'datetime' && /received/.test(n)) out[f.name] = email.received.toISOString().slice(0, 16)
    else if (/^(from|sender|fromemail|senderemail|emailfrom)$/.test(n)) out[f.name] = email.fromEmail || email.fromName
    else if (/^(subject|emailsubject|mailsubject)$/.test(n)) out[f.name] = email.subject
    else if (/messageid/.test(n) && email.internetMessageId) out[f.name] = email.internetMessageId
    // The repository's own file-name field starts as the default email name; whatever it says names the file.
    else if (FILE_NAME_FIELD.test(n)) out[f.name] = emailFileName(email.subject, email.received).replace(/\.eml$/i, '')
  }
  return out
}

/** A repository field that holds the document's file name ("Filename", "File name", "Document name"). */
const FILE_NAME_FIELD = /^(filename|documentname)$/

export function fileNameField(fields: FormField[]): FormField | undefined {
  return fields.find((f) => FILE_NAME_FIELD.test(f.name.toLowerCase().replace(/[^a-z]/g, '')))
}

/**
 * The saved email's file name from the repository's file-name field, with .eml added (characters Windows does not
 * allow removed); null when the repository has no such field or it is empty, and the default name is used.
 */
export function emailNameFromField(fields: FormField[], values: Record<string, string>): string | null {
  // The repository's naming field first (as EZOFIS names an archived file); a "Filename" field is that field's usual
  // form, and is used when the naming field is something else that is empty.
  const candidates = [fields.find((f) => f.naming), fileNameField(fields)]
  for (const field of candidates) {
    const value = field ? (values[field.name] ?? '').trim().replace(/\.(eml|msg)$/i, '') : ''
    if (value) return `${safeFileName(value, 120)}.eml`
  }
  return null
}

/* ---------- file names ---------- */

/** Short stable hash (FNV-1a, 6 hex digits), to keep file names unique. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6)
}

/** A file name Windows and EZOFIS accept: no \ / : * ? " < > |, no control characters, at most `max` characters. */
export function safeFileName(name: string, max = 120): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned || 'Email'
}

/**
 * The saved email's file name: its date and subject, "2026-11-12 Invoice 5105663929.eml". EZOFIS makes a file with
 * the same name in the same folder a new version, so the name is checked against the folder first (`freeFileName`).
 */
export function emailFileName(subject: string, received: Date): string {
  const day = received.toISOString().slice(0, 10)
  return `${safeFileName(`${day} ${subject || 'No subject'}`, 100)}.eml`
}

/** `name` if no other document in the folder has it, else "name (2).ext", "name (3).ext", … (case ignored). */
export function uniqueFileName(name: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase()))
  if (!used.has(name.toLowerCase())) return name
  const dot = name.lastIndexOf('.')
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n})${ext}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

/**
 * A name for a new file that does not turn it into a new version of another document: `name`, or "name (2).ext" when
 * the folder (its folder-field values) already holds that name. `alsoTaken`: names used in this same save. When the
 * folder can't be checked, the name gets a short tag from `uniqueSeed` instead, so it still can't collide.
 */
export async function freeFileName(repositoryId: string, folder: Record<string, string>, name: string, alsoTaken: string[] = [], uniqueSeed = ''): Promise<string> {
  const base = name.replace(/\.[^.]+$/, '')
  try {
    const page = await queryItems(repositoryId, { search: base, filters: Object.fromEntries(Object.entries(folder).map(([k, v]) => [k, [v]])), pageSize: 100 })
    return uniqueFileName(name, [...page.items.map((i) => i.fileName ?? ''), ...alsoTaken])
  } catch {
    if (!uniqueSeed) return uniqueFileName(name, alsoTaken)
    const dot = name.lastIndexOf('.')
    const tagged = dot > 0 ? `${name.slice(0, dot)} [${shortHash(uniqueSeed)}]${name.slice(dot)}` : `${name} [${shortHash(uniqueSeed)}]`
    return uniqueFileName(tagged, alsoTaken)
  }
}

export function base64ToBlob(base64: string, contentType: string): Blob {
  const bytes = atob(base64)
  const buffer = new Uint8Array(bytes.length)
  for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i)
  return new Blob([buffer], { type: contentType })
}

/* ---------- AI ---------- */

export interface RepositorySuggestion {
  repositoryId: string
  repositoryName: string
}

/**
 * Which repository the email belongs in, from its text (`POST /api/repositories/document-intelligent-agent`).
 * Returns null when EZOFIS AI has no suggestion. Costs AI credits.
 */
export async function suggestRepository(text: string, sessionId: string): Promise<RepositorySuggestion | null> {
  const { data } = await api.post('/repositories/document-intelligent-agent', {
    ocrText: text.slice(0, 8000),
    includeRepositoryCatalog: true,
    pageno: '1',
    sessionId,
  })
  const r = data?.document_intelligent_result
  const id = r?.repository_id ?? r?.candidates?.[0]?.repository_id
  if (!id) return null
  return { repositoryId: String(id), repositoryName: String(r?.repository_name ?? r?.candidates?.[0]?.repository_name ?? '') }
}

/** PDFs and images are what the OCR service reads. */
export function canReadFields(fileName: string, contentType: string): boolean {
  return /\.(pdf|png|jpe?g|tiff?)$/i.test(fileName) || /^(application\/pdf|image\/)/i.test(contentType)
}

/**
 * Reads the repository's fields from a file with EZOFIS OCR (`POST /api/uploadAndIndex/uploadForOcr`); nothing is
 * saved. Returns values keyed by field name. Costs AI credits.
 */
export async function readFieldsFromFile(
  repositoryId: string,
  file: Blob,
  fileName: string,
  fields: FormField[],
): Promise<Record<string, string>> {
  const form = new FormData()
  form.append('file', file, fileName)
  form.append('repositoryId', repositoryId)
  form.append('fields', JSON.stringify(fields.map((f) => `${f.sqlColumnName || f.name}, ${f.dataType}`)))
  const { data } = await api.post('/uploadAndIndex/uploadForOcr', form, { timeout: 120_000 })
  const list: { name?: string; value?: unknown }[] = Array.isArray(data?.ocrFieldList) ? data.ocrFieldList : []
  return mapOcrValues(list, fields)
}

/** Matches OCR results to form fields by name or column name, ignoring case; blank and "null" values are dropped. */
export function mapOcrValues(list: { name?: string; value?: unknown }[], fields: FormField[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const item of list) {
    const key = (item.name ?? '').toLowerCase()
    const field = fields.find((f) => f.name.toLowerCase() === key || f.sqlColumnName.toLowerCase() === key)
    const value = String(item.value ?? '').trim()
    if (!field || !value || /^(null|undefined)$/i.test(value)) continue
    out[field.name] = field.kind === 'date' ? toIsoDate(value) : value
  }
  return out
}

/** dd-MM-yyyy, dd/MM/yyyy or yyyy-MM-dd → yyyy-MM-dd (the API's date format); anything else is kept. */
export function toIsoDate(value: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value.trim())
  if (dmy) return `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`
  return value
}

/* ---------- saving ---------- */

export interface SavedItem {
  itemId: string
  fileName: string
  fileVersion: number
}

/** Uploads one file into the repository with its field values (`POST /api/repositories/{id}/items/upload`, ≤ 100 MB). */
export async function uploadToRepository(
  repositoryId: string,
  file: Blob,
  fileName: string,
  values: Record<string, string>,
): Promise<SavedItem> {
  const metadata = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ''))
  const form = new FormData()
  form.append('file', file, fileName)
  form.append('metadata', JSON.stringify(metadata))
  const { data } = await api.post(`/repositories/${repositoryId}/items/upload`, form, { timeout: 300_000 })
  return { itemId: String(data?.itemId ?? ''), fileName: String(data?.fileName ?? fileName), fileVersion: Number(data?.fileVersion ?? 1) }
}

/** Links the saved attachments to the saved email as related documents. */
export async function linkRelated(repositoryId: string, sourceItemId: string, relatedItemIds: string[]): Promise<void> {
  if (!relatedItemIds.length) return
  await api.put(`/repositories/${repositoryId}/items/${sourceItemId}/related-saved`, {
    items: relatedItemIds.map((itemId) => ({ repositoryId, itemId })),
  })
}

/* ---------- already saved (this device) ---------- */

const savedKey = () => storageKey('savedEmails')

export interface SavedRecord {
  at: string
  repositoryName: string
  repositoryId?: string
  /** The EZOFIS items created for this email: the .eml and each attachment. */
  items?: { itemId: string; name: string; isEmail: boolean }[]
  /** For the Done screen when the email is opened again: "Accounts Payable › Invoice › Velotics Inc.", "Invoice". */
  folder?: string
  type?: string
  /** The request started or linked after saving, e.g. "Invoice Approval (P2P) · WF-2026-0148 submitted". */
  workflow?: string
}

/** Emails saved from this device, keyed by tenant and Message-ID: warns before saving the same email twice. */
export function wasSaved(tenantId: string, internetMessageId: string): SavedRecord | null {
  if (!internetMessageId) return null
  try {
    const all = JSON.parse(window.localStorage.getItem(savedKey()) ?? '{}') as Record<string, SavedRecord>
    return all[`${tenantId}|${internetMessageId}`] ?? null
  } catch {
    return null
  }
}

export function rememberSaved(tenantId: string, internetMessageId: string, record: SavedRecord): void {
  if (!internetMessageId) return
  try {
    const all = JSON.parse(window.localStorage.getItem(savedKey()) ?? '{}') as Record<string, SavedRecord>
    all[`${tenantId}|${internetMessageId}`] = record
    const keys = Object.keys(all)
    // Keep the newest 500.
    for (const old of keys.slice(0, Math.max(0, keys.length - 500))) delete all[old]
    window.localStorage.setItem(savedKey(), JSON.stringify(all))
  } catch {
    // Storage full or blocked: saving still worked; only the reminder is lost.
  }
}

import type { SubWorkflowPrefillField } from '../types'

const SKIPPED_TYPES = new Set(['DIVIDER', 'LABEL', 'PARAGRAPH'])
const FILE_TYPES = new Set(['FILE_UPLOAD', 'IMAGE_UPLOAD'])
const TABLE_TYPES = new Set(['DYNAMIC_TABLE', 'TABLE'])

const fieldKey = (field: any) =>
  String(field?.label || field?.type || '')
    .trim()
    .toLowerCase()

const isTable = (field: any) => TABLE_TYPES.has(String(field?.type))

const tableColumns = (field: any): any[] =>
  field?.settings?.specific?.tableColumns || []

/** Flattens form panels (or an already-flat field list) into fields. */
export const flattenFormFields = (panelsOrFields: any[]): any[] =>
  (panelsOrFields || []).flatMap((item) =>
    Array.isArray(item?.fields) ? item.fields : [item],
  )

const copyTableRows = (parent: any, child: any, rows: unknown) => {
  if (!Array.isArray(rows)) return []
  const columnMap = new Map<string, string>()
  for (const childCol of tableColumns(child)) {
    const match = tableColumns(parent).find(
      (c) => fieldKey(c) !== '' && fieldKey(c) === fieldKey(childCol),
    )
    if (match) columnMap.set(String(match.id), String(childCol.id))
  }
  return rows.map((row: any) => {
    const out: Record<string, unknown> = {}
    for (const [from, to] of columnMap) {
      if (row && from in row) out[to] = structuredClone(row[from])
    }
    return out
  })
}

/** A parent attachment row (workflow attachments list). */
export interface SubWorkflowParentAttachment {
  createdAt?: string
  createdAtUtc?: string
  fileName?: string
  formJsonId?: string
  itemId?: number | string
  name?: string
  repositoryId?: number | string
}

/** The item id a saved file-field value points at (id string, object or array). */
const readItemId = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number')
    return String(value).trim()
  const first = Array.isArray(value) ? value[0] : value
  if (first && typeof first === 'object') {
    const v = first as Record<string, unknown>
    return String(v.itemId || v.fileId || v.id || '').trim()
  }
  return ''
}

const sameId = (a: unknown, b: unknown) =>
  String(a ?? '')
    .replace(/-/g, '')
    .toLowerCase() ===
  String(b ?? '')
    .replace(/-/g, '')
    .toLowerCase()

/** File name without extension and trailing `_vN`, lower-cased. */
export const fileStem = (fileName?: string) =>
  String(fileName || '')
    .trim()
    .replace(/\.[^./\\]*$/, '')
    .replace(/_v\d+$/i, '')
    .trim()
    .toLowerCase()

const createdTime = (row: SubWorkflowParentAttachment) =>
  Date.parse(String(row.createdAtUtc || row.createdAt || '')) || 0

/**
 * The newest version of the document a parent file field holds: edited
 * (`NAME_v2.docx`) and converted/signed (`NAME.pdf`) copies are their own
 * attachment rows in the same repository with the same name stem. Returns
 * a file value that the child's File Upload field shows and the start
 * payload attaches as the existing repository item.
 */
export const resolveNewestFileValue = (
  value: unknown,
  parentFieldId: string,
  attachments: SubWorkflowParentAttachment[] = [],
) => {
  const usable = attachments.filter((a) => a.itemId && a.repositoryId)
  const itemId = readItemId(value)
  const source =
    (itemId && usable.find((a) => sameId(a.itemId, itemId))) ||
    usable
      .filter((a) => sameId(a.formJsonId, parentFieldId))
      .sort((a, b) => createdTime(b) - createdTime(a))[0]
  if (!source) return undefined
  const stem = fileStem(source.fileName || source.name)
  const newest =
    (stem &&
      usable
        .filter(
          (a) =>
            sameId(a.repositoryId, source.repositoryId) &&
            fileStem(a.fileName || a.name) === stem,
        )
        .sort((a, b) => createdTime(b) - createdTime(a))[0]) ||
    source
  const newestId = String(newest.itemId)
  return {
    fileId: newestId,
    fileName: String(newest.fileName || newest.name || ''),
    itemId: newestId,
    repositoryId: String(newest.repositoryId),
  }
}

// V5 pre-fill (SubWorkflow.vue:4303-4378): copy each parent value into the
// child field with the same label, once. Tables copy rows, keeping only the
// columns whose labels match. Layout-only and disabled child fields are
// skipped; values are copied as-is (no type conversion).
export const buildSubWorkflowPrefill = (
  parentFields: any[],
  parentModel: Record<string, unknown>,
  childFields: any[],
  parentAttachments: SubWorkflowParentAttachment[] = [],
): SubWorkflowPrefillField[] => {
  const result: SubWorkflowPrefillField[] = []
  const used = new Set<string>()

  for (const child of childFields) {
    const type = String(child?.type || '')
    if (SKIPPED_TYPES.has(type)) continue
    if (child?.settings?.general?.visibility === 'DISABLE') continue
    if (!child?.label && !isTable(child)) continue

    const key = fieldKey(child)
    const parent = parentFields.find(
      (p) => !used.has(String(p.id)) && key !== '' && fieldKey(p) === key,
    )
    if (!parent) continue

    const raw = parentModel?.[parent.id]
    // File fields copy the newest version of the parent's document.
    const newestFile =
      FILE_TYPES.has(type) && FILE_TYPES.has(String(parent?.type))
        ? resolveNewestFileValue(raw, String(parent.id), parentAttachments)
        : undefined
    if (raw === undefined && !newestFile) continue

    let value: unknown
    if (newestFile) {
      value = newestFile
    } else if (isTable(child) && isTable(parent)) {
      value = copyTableRows(parent, child, raw)
    } else if (isTable(child) || isTable(parent)) {
      continue
    } else {
      value = structuredClone(raw)
    }

    used.add(String(parent.id))
    result.push({
      label: String(child.label || type),
      sourceId: String(parent.id),
      targetId: String(child.id),
      type,
      value,
    })
  }
  return result
}

const isEmptyValue = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) &&
    value.every(
      (row) =>
        row == null ||
        (typeof row === 'object' &&
          Object.values(row).every((v) => v === '' || v == null)),
    ))

/** Applies a pre-fill onto the child model without overwriting typed values. */
export const applySubWorkflowPrefill = (
  childModel: Record<string, unknown>,
  prefill: SubWorkflowPrefillField[],
) => {
  const next = { ...childModel }
  for (const { targetId, value } of prefill) {
    if (isEmptyValue(next[targetId])) next[targetId] = value
  }
  return next
}

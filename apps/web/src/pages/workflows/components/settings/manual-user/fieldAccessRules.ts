/**
 * The design's field-access grid ("What can they see and change on the
 * form?"): one row per field for everyone on the step, stored in the step's
 * existing Security & Form Access settings. "Everyone" is the rule with no
 * user (the request page and the API both fall back to it); rules for
 * specific people are kept as they are and still win for those people.
 */

export type FieldAccess = 'edit' | 'hide' | 'view'

export interface FieldAccessRow {
  access: FieldAccess
  required: boolean
}

interface AccessRule {
  formFields?: unknown[]
  id?: string
  userId?: unknown
  visibilityMode?: unknown
}

type NodeData = Record<string, unknown>

const mode = (value: unknown) => {
  const v = String(value ?? 'ALL').toUpperCase()
  return v === 'NONE' || v === 'CUSTOM' ? v : 'ALL'
}

const rulesOf = (value: unknown): AccessRule[] =>
  Array.isArray(value) ? (value as AccessRule[]) : []

const isShared = (rule: AccessRule) => !String(rule?.userId ?? '').trim()

const ids = (rule?: AccessRule) =>
  new Set((rule?.formFields || []).map((id) => String(id)))

/** Rules for specific people (not the "everyone" rule). */
export const personRuleCount = (data: NodeData) =>
  rulesOf(data.formEditControls).filter((r) => !isShared(r)).length +
  rulesOf(data.formSecureControls).filter((r) => !isShared(r)).length

/** The grid as the step's settings give it today, for everyone on the step. */
export function readFieldAccess(
  data: NodeData,
  fieldIds: string[],
): Record<string, FieldAccessRow> {
  const required = new Set(
    (Array.isArray(data.mandatoryFields) ? data.mandatoryFields : []).map(
      String,
    ),
  )

  const visMode = mode(data.formVisibilityAccess)
  let hidden = new Set<string>()
  if (visMode === 'NONE') hidden = new Set(fieldIds)
  else if (visMode === 'CUSTOM') {
    const rule = rulesOf(data.formSecureControls).find(isShared)
    if (rule) {
      const selected = ids(rule)
      hidden =
        String(rule.visibilityMode || 'HIDE').toUpperCase() === 'SHOW'
          ? new Set(fieldIds.filter((id) => !selected.has(id)))
          : selected
    }
  }

  const editMode = mode(data.formEditAccess)
  const editable =
    editMode === 'ALL'
      ? new Set(fieldIds)
      : editMode === 'NONE'
        ? new Set<string>()
        : ids(rulesOf(data.formEditControls).find(isShared))

  return Object.fromEntries(
    fieldIds.map((id) => [
      id,
      {
        access: hidden.has(id)
          ? 'hide'
          : editable.has(id) || required.has(id)
            ? 'edit'
            : 'view',
        required: required.has(id) && !hidden.has(id),
      },
    ]),
  )
}

const RULE_ID = 'everyone'

/** Settings to store for the grid; rules for specific people are kept. */
export function writeFieldAccess(
  data: NodeData,
  grid: Record<string, FieldAccessRow>,
): Pick<
  NodeData,
  | 'formEditAccess'
  | 'formEditControls'
  | 'formSecureControls'
  | 'formVisibilityAccess'
  | 'mandatoryFields'
> {
  const entries = Object.entries(grid)
  const hidden = entries
    .filter(([, r]) => r.access === 'hide')
    .map(([id]) => id)
  const editable = entries
    .filter(
      ([, r]) => r.access !== 'hide' && (r.access === 'edit' || r.required),
    )
    .map(([id]) => id)
  const required = entries
    .filter(([, r]) => r.access !== 'hide' && r.required)
    .map(([id]) => id)

  const personEdit = rulesOf(data.formEditControls).filter((r) => !isShared(r))
  const personVis = rulesOf(data.formSecureControls).filter((r) => !isShared(r))

  // Every field editable and nobody with their own rule: "All fields", so the form's own read-only settings still apply.
  const allEditable = editable.length === entries.length && !personEdit.length
  const formEditControls = allEditable
    ? personEdit
    : [
        ...personEdit,
        ...(editable.length
          ? [{ formFields: editable, id: RULE_ID, userId: '' }]
          : []),
      ]
  const formSecureControls = [
    ...personVis,
    ...(hidden.length
      ? [
          {
            formFields: hidden,
            id: RULE_ID,
            userId: '',
            visibilityMode: 'HIDE',
          },
        ]
      : []),
  ]

  return {
    formEditAccess: allEditable ? 'ALL' : 'CUSTOM',
    formEditControls,
    formSecureControls,
    formVisibilityAccess: hidden.length || personVis.length ? 'CUSTOM' : 'ALL',
    mandatoryFields: required,
  }
}

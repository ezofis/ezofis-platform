import type { AgentNodeSettings } from './agentNode'

export const FIELD_TYPES = [
  'text',
  'number',
  'date',
  'yes_no',
  'list',
  'group',
] as const

export interface PromptAgentField {
  name: string
  required: boolean
  type: PromptAgentFieldType
  /** Columns of a list, or the fields of a group. */
  fields?: PromptAgentField[]
}

export type PromptAgentFieldType = (typeof FIELD_TYPES)[number]

/** What the answer looks like. `sample`: taken from the JSON sample in the prompt, so its names are fixed. */
export interface PromptAgentFormat {
  fields: PromptAgentField[]
  kind: 'json' | 'text'
  source?: 'ai' | 'sample'
}

export type PromptAgentFormSettings = NonNullable<AgentNodeSettings['form']>

export type PromptAgentIssue = 'failure' | 'format' | 'prompt' | 'success'

export interface PromptAgentReads {
  /** All attachments (the newest 5) instead of the newest one. */
  allFiles?: boolean
  /** The email's subject, sender and body. */
  email?: boolean
  /** Labels of the form fields to read; empty means every filled field. */
  fields?: string[]
  form?: boolean
  /** Pages of each file, from the first. */
  pages?: number
}

/** Typed on "Try it" in place of a request's form fields and email. Never saved. */
export interface PromptAgentSample {
  email?: { body: string; subject: string }
  form_fields?: { label: string; value: string }[]
}

export const DEFAULT_PAGES = 5
export const MAX_PAGES = 20

/** Saved on the node as `promptAgent` and written to the workflow JSON block settings as is. */
export interface PromptAgentSettings {
  /** Answer -> request form fields, in the Agent node's form mapping shape. */
  form?: PromptAgentFormSettings
  format?: PromptAgentFormat
  model?: string
  /** The step's own prompt. Steps without one are older and use the prompt saved by `step`. */
  prompt?: string
  /** What the prompt reads; not set means the newest file only, its first 5 pages. */
  reads?: PromptAgentReads
  /** Answer -> next block: `when` SUCCEEDED is the Success route, "*" the Failure route. */
  routes?: { to: string; when: string }[]
  /** Older steps only, the saved prompt they use: `classification` or `ocr_to_json`. */
  step?: string
}

export const SUCCESS = 'SUCCEEDED'
/** Every answer that is not a success, and a failed run. */
export const FAILURE = '*'

export const readPromptAgent = (data: unknown): PromptAgentSettings =>
  (data as { promptAgent?: PromptAgentSettings } | undefined)?.promptAgent ?? {}

/** What still has to be set: the prompt, its answer format, and a connected step for Success and for Failure. */
export const promptAgentIssues = (
  settings: PromptAgentSettings,
  outgoing: { target?: string }[],
): PromptAgentIssue[] => {
  const issues: PromptAgentIssue[] = []
  if (!settings.step) {
    if (!settings.prompt?.trim()) issues.push('prompt')
    else if (
      !settings.format ||
      (settings.format.kind === 'json' && !settings.format.fields.length)
    )
      issues.push('format')
  }
  const connected = new Set(outgoing.map((e) => e.target))
  const routed = (when: string) =>
    settings.routes?.some((r) => r.when === when && connected.has(r.to))
  if (!routed(SUCCESS)) issues.push('success')
  if (!routed(FAILURE)) issues.push('failure')
  return issues
}

/** A new format for a changed prompt, keeping what the user corrected on fields that are still there. */
export const keepCorrections = (
  next: PromptAgentFormat,
  before: PromptAgentFormat | undefined,
): PromptAgentFormat => ({
  ...next,
  fields: next.fields.map((field) => {
    const old = before?.fields.find((f) => f.name === field.name)
    if (!old) return field
    return next.source === 'sample'
      ? { ...field, required: old.required }
      : { ...field, ...old }
  }),
})

/**
 * An older "OCR to JSON" step with its prompt moved onto the step. Routes stay. An own prompt always answers "Status",
 * and "Extraction Status" only when it read an invoice, so a field filled from the latter now takes the former.
 */
export const toOwnPrompt = (
  { step: _step, ...settings }: PromptAgentSettings,
  own: Pick<PromptAgentSettings, 'format' | 'model' | 'prompt'>,
): PromptAgentSettings => ({
  ...settings,
  ...own,
  ...(settings.form && {
    form: {
      ...settings.form,
      mapping: settings.form.mapping.map((entry) =>
        entry.path === 'Extraction Status'
          ? { ...entry, path: 'Status' }
          : entry,
      ),
    },
  }),
})

type Schema = Record<string, unknown>

const JSON_TYPE: Partial<Record<PromptAgentFieldType, string>> = {
  number: 'number',
  yes_no: 'boolean',
}

const fieldSchema = (field: PromptAgentField): Schema => {
  const inner = field.fields?.length
    ? { properties: propertiesOf(field.fields), type: 'object' }
    : { type: 'string' }
  if (field.type === 'list')
    return { items: inner, title: field.name, type: 'array' }
  if (field.type === 'group') return { ...inner, title: field.name }
  return { title: field.name, type: JSON_TYPE[field.type] ?? 'string' }
}

const propertiesOf = (fields: PromptAgentField[]): Schema =>
  Object.fromEntries(fields.map((f) => [f.name, fieldSchema(f)]))

/** The saved answer as a JSON schema, for the "fill request fields" mapping. */
export const answerSchema = (
  format: PromptAgentFormat | undefined,
): Schema => ({
  properties: {
    ...(format?.kind === 'text'
      ? { text: { title: 'Answer', type: 'string' } }
      : {
          result: {
            properties: propertiesOf(format?.fields ?? []),
            title: 'Answer',
            type: 'object',
          },
        }),
    'ERROR CODE': { title: 'Error', type: 'string' },
    'finished_at': { title: 'Finished at', type: 'string' },
    'Status': { title: 'Status', type: 'string' },
  },
  type: 'object',
})

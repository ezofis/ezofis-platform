import type { Node } from '@xyflow/react'
import { getNodeToolType, NODE_TOOL_TYPE } from './nodeToolTypes'

/** A category of the Classification step. Its own ones (id `custom:…`) get a question and threshold when prepared. */
export interface ClassificationCategory {
  id: string
  label: string
  description?: string
  error?: string
  excludes?: { question: string; threshold: number }[]
  question?: string
  /** Own categories only. Until `ready`, the text is checked against the description. */
  status?: 'failed' | 'preparing' | 'ready'
  threshold?: number
}

export type ClassificationIssue = 'categories' | 'routes' | 'source'

/** Saved on the node as `classification` and written to the workflow JSON block settings as is. */
export interface ClassificationSettings {
  categories?: ClassificationCategory[]
  /** Labels of the form fields to read; empty means every filled field. */
  fields?: string[]
  readFile?: boolean
  readForm?: boolean
  /** Result -> next block: `when` is a category id, `other` or `unsure`. */
  routes?: { to: string; when: string }[]
}

export const OTHER = 'other'
export const UNSURE = 'unsure'

/** Decide checks at most this many categories. */
export const MAX_CATEGORIES = 20

export const readClassification = (data: unknown): ClassificationSettings =>
  (data as { classification?: ClassificationSettings } | undefined)
    ?.classification ?? {}

/**
 * What the step reads when nobody chose yet: the file, and the form too unless the workflow starts from an email
 * (the mail step already checks the subject, sender and body).
 */
export const readsOf = (
  settings: ClassificationSettings,
  nodes: Pick<Node, 'data'>[],
) => ({
  readFile: settings.readFile ?? true,
  readForm:
    settings.readForm ??
    !nodes.some((n) => {
      const type = getNodeToolType(n.data)
      return type === NODE_TOOL_TYPE.GMAIL || type === NODE_TOOL_TYPE.OUTLOOK
    }),
})

/** What still has to be set: categories, something to read, and a connected next step for every result. */
export const classificationIssues = (
  settings: ClassificationSettings,
  outgoing: { target?: string }[],
): ClassificationIssue[] => {
  const issues: ClassificationIssue[] = []
  const categories = settings.categories ?? []
  if (!categories.length) issues.push('categories')
  if (settings.readFile === false && settings.readForm === false)
    issues.push('source')
  const connected = new Set(outgoing.map((e) => e.target))
  const routed = [...categories.map((c) => c.id), OTHER, UNSURE].every((when) =>
    settings.routes?.some((r) => r.when === when && connected.has(r.to)),
  )
  if (!routed) issues.push('routes')
  return issues
}

/** The labels of the form's fields, for "which fields to read". Layout and file fields are left out. */
export const formFieldLabels = (formJson: unknown): string[] => {
  const form = (
    typeof formJson === 'string' ? JSON.parse(formJson) : formJson
  ) as null | Record<
    'panels' | 'secondaryPanels',
    { fields?: { label?: string; type?: string }[] }[] | undefined
  >
  const skipped = ['DIVIDER', 'FILE_UPLOAD', 'LABEL', 'PARAGRAPH']
  const labels = [...(form?.panels ?? []), ...(form?.secondaryPanels ?? [])]
    .flatMap((panel) => panel.fields ?? [])
    .filter((field) => !skipped.includes(String(field.type)))
    .map((field) => String(field.label ?? '').trim())
    .filter(Boolean)
  return [...new Set(labels)]
}

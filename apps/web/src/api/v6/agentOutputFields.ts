import { axiosV6 } from '../axios'

export const OUTPUT_TYPES = ['string', 'number', 'integer', 'boolean'] as const
export type OutputFieldType = (typeof OUTPUT_TYPES)[number]

/** One plain field of an agent's answer (`GET agents/{slug}/draft/sections/output`). */
export interface OutputField {
  description: string
  /** Why it cannot be removed or change type, when routing, the headline or a check uses it. */
  locked: null | string
  /** `name`, or `group.name` for a field inside a group. */
  path: string
  type: OutputFieldType
}

export interface OutputFields {
  etag: string
  fields: OutputField[]
}

export const normalizeOutputFields = (raw: unknown): OutputFields => {
  const data = (raw ?? {}) as {
    etag?: unknown
    value?: { fields?: unknown }
  }
  const list = Array.isArray(data.value?.fields) ? data.value.fields : []
  return {
    etag: String(data.etag ?? ''),
    fields: (list as Record<string, unknown>[]).map((f) => ({
      description: String(f.description ?? ''),
      locked: typeof f.locked === 'string' ? f.locked : null,
      path: String(f.path ?? ''),
      type: OUTPUT_TYPES.includes(f.type as OutputFieldType)
        ? (f.type as OutputFieldType)
        : 'string',
    })),
  }
}

export const fetchOutputFields = async (slug: string): Promise<OutputFields> => {
  const { data } = await axiosV6.get(
    `/agent-builder/agents/${encodeURIComponent(slug)}/draft/sections/output`,
  )
  return normalizeOutputFields(data)
}

/** "PO number" -> "po_number", the form a field name is stored in. */
export const fieldName = (typed: string): string =>
  typed
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[_0-9]+|_+$/g, '')
    .slice(0, 40)

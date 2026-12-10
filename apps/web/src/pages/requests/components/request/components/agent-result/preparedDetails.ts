/** Parts of a document-reading result that have their own place on screen; everything else is a detail the agent was asked for. */
const OWN_PLACE = new Set([
  'documents',
  'headings',
  'needs_ocr',
  'spec_doc_id',
  'status',
  'summary',
  'unreadable',
  'warnings',
])

export interface PreparedDetail {
  key: string
  label: string
  value: boolean | number | string
}

const titleCase = (key: string) =>
  key
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v)

const filled = (v: unknown): v is boolean | number | string =>
  typeof v === 'boolean' ||
  typeof v === 'number' ||
  (typeof v === 'string' && v.trim() !== '')

/**
 * The detail values of a result, in the agent's order: plain values, the
 * values inside any group, and `{name, value}` lists. No field or group name
 * is expected, so an agent's tables can be named and filled as people like.
 */
export const preparedDetails = (output: unknown): PreparedDetail[] => {
  const found: PreparedDetail[] = []
  const add = (key: string, label: string, value: unknown) => {
    if (filled(value)) found.push({ key, label, value })
  }
  const entries = Object.entries(isObject(output) ? output : {}).filter(
    ([key]) => !OWN_PLACE.has(key),
  )
  for (const [key, value] of entries) {
    if (isObject(value))
      for (const [name, inner] of Object.entries(value))
        add(`${key}.${name}`, titleCase(name), inner)
    else if (Array.isArray(value))
      value.filter(isObject).forEach((item, i) => {
        if (typeof item.name === 'string')
          add(`${key}.${i}`, item.name, item.value)
      })
    else add(key, titleCase(key), value)
  }
  return found
}

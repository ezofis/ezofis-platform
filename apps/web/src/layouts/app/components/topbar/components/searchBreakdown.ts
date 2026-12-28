export type SearchKind =
  'comment' | 'document' | 'folder' | 'form' | 'other' | 'request' | 'workflow'

const kindOf = (type: string): SearchKind => {
  const t = type.toLowerCase()
  if (t.includes('comment')) return 'comment'
  if (t.includes('ticket') || t.includes('request')) return 'request'
  if (t.includes('document') || t.includes('file')) return 'document'
  if (t.includes('folder') || t.includes('repository')) return 'folder'
  if (t.includes('workflow') || t.includes('process')) return 'workflow'
  if (t.includes('form') || t.includes('master')) return 'form'
  return 'other'
}

/** How many results there are of each kind, in the order they first appear. */
export const countSearchKinds = (
  hits: { entity_type?: string; type?: string }[],
) => {
  const counts = new Map<SearchKind, number>()
  for (const hit of hits) {
    const kind = kindOf(String(hit.type || hit.entity_type || ''))
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  return [...counts]
}

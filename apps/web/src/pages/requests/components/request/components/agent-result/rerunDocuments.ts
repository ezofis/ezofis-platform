/**
 * Helpers for the "document-aware" re-run dialog. A re-run rebuilds its inputs from the ticket's
 * current attachments, so before re-running we show which documents will be used and flag any added
 * since the node's last run (so the user knows a newly uploaded document will be included).
 */

export type RerunDoc = {
  createdAt?: string
  id?: string | number
  name?: string
}

/** Documents added after the node's last run, so they will be newly included in this re-run. */
export const newSinceLastRun = (
  attachments: RerunDoc[] | undefined,
  lastRunAt: string | undefined,
): RerunDoc[] => {
  if (!attachments?.length || !lastRunAt) return []
  const cut = Date.parse(lastRunAt)
  if (Number.isNaN(cut)) return []
  return attachments.filter((a) => {
    const at = a.createdAt ? Date.parse(a.createdAt) : NaN
    return !Number.isNaN(at) && at > cut
  })
}

/** A key that identifies a document for React lists (id, else name, else index fallback by the caller). */
export const docKey = (doc: RerunDoc, index: number): string =>
  String(doc.id ?? doc.name ?? index)

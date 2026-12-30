import type { LocalComment } from '../components/CommentsPanel'

// What a failed Submit keeps: the typed values, the comments and the ids of the
// files already stored on the server. The files themselves are not stored again.
export interface RequestDraftValues {
  attachments: Array<Record<string, unknown> & { fileId: string }>
  comments: LocalComment[]
  kind: typeof KIND
  model: Record<string, unknown>
}

export interface RequestSnapshot {
  attachments: ReadonlyArray<object>
  comments: LocalComment[]
  formModel: Record<string, unknown>
}

const KIND = 'failed-submit'
// Browser-only or large, and not needed to submit again
const DROPPED = new Set(['ocrFieldList', 'ocrJson', 'rawFile'])

const plain = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (key, v) => (DROPPED.has(key) ? undefined : v)),
  ) as T

export const toDraftValues = (
  snapshot: RequestSnapshot,
): RequestDraftValues => ({
  attachments: plain(
    snapshot.attachments.filter((a): a is { fileId: string } =>
      Boolean((a as { fileId?: string }).fileId),
    ),
  ),
  comments: snapshot.comments,
  kind: KIND,
  model: plain(snapshot.formModel),
})

/** Null when the stored values are not a failed submit (a portal draft, say). */
export const readDraftValues = (value: unknown): null | RequestDraftValues => {
  const draft = value as null | Partial<RequestDraftValues> | undefined
  if (draft?.kind !== KIND || !draft.model) return null
  return {
    attachments: draft.attachments ?? [],
    comments: draft.comments ?? [],
    kind: KIND,
    model: draft.model,
  }
}

/**
 * Turns the raw error of a storage connection test (GCP bucket write/read/delete) into a short reason a user can
 * act on. Returns the kind too, so the UI can pick a title.
 */
export type StorageCheckIssue = 'access' | 'not-found' | 'other'

export const describeStorageCheckError = (
  raw?: null | string,
): { issue: StorageCheckIssue; raw: string } => {
  const text = String(raw ?? '').trim()
  if (/\b404\b|not ?found|does not exist|no such bucket/i.test(text))
    return { issue: 'not-found', raw: text }
  if (
    /\b40[13]\b|forbidden|permission|denied|unauthori[sz]ed|access/i.test(text)
  )
    return { issue: 'access', raw: text }
  return { issue: 'other', raw: text }
}

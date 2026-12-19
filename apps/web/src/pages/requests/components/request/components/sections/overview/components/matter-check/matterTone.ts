/**
 * The colour of a matter result. Compared as whole words: "INACTIVE" holds "ACTIVE" and "NOT_IN_MASTER" is not a success.
 * VALID and VERIFIED come from tickets of the old AP agent.
 */
export const matterTone = (
  status?: null | string,
): 'default' | 'success' | 'warning' => {
  const value = String(status ?? '').toUpperCase()
  if (['MATCHED', 'VALID', 'VERIFIED'].includes(value)) return 'success'
  if (['', 'MISSING', 'NOT_PRESENT', 'SKIPPED'].includes(value))
    return 'default'
  return 'warning'
}

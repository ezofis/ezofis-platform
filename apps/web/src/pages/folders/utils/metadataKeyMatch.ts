/**
 * Compares a metadata key or label with a repository field name.
 * Case, spaces, dots, dashes and other punctuation are ignored, so "ReferenceNo" matches "Reference No." and
 * "Registered ID" matches "RegisteredID". Without this, a field name with punctuation never matched its saved
 * value and the save sent no value for it (the server then rejected the save for a missing mandatory field).
 */
export const normalizeMetadataKey = (value: string | null | undefined) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')

/** True when both keys have letters or digits and are the same after normalizing. Empty keys never match. */
export const metadataKeysMatch = (
  left: string | null | undefined,
  right: string | null | undefined,
) => {
  const a = normalizeMetadataKey(left)
  return a !== '' && a === normalizeMetadataKey(right)
}

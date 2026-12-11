/**
 * What a QR / barcode scan fills, from the scanned field's own settings
 * (`settings.specific.qrScanFormat`); nothing is tied to one tenant.
 *
 * 1. JSON (`{"Batch Number": "B1", ...}`): keys matched to field labels or ids.
 * 2. Key/value text (`B=B123|E=Oil`) when `keys` are set and the text has the
 *    key/value separator: each key fills the field it is mapped to.
 * 3. Anything else: the scanned field gets the text. With `splitOn` and
 *    `secondFieldId`, the part after the split goes to that second field.
 */
export type QrScanFormat = {
  keys?: { fieldId: string; key: string }[]
  keyValueSeparator?: string
  pairSeparator?: string
  secondFieldId?: string
  splitOn?: string
}

type ScanField = { id?: string; jsonId?: string; label?: string }

const findField = (key: string, fields: ScanField[]) => {
  const k = key.trim().toLowerCase()
  return fields.find(
    (f) =>
      String(f.id ?? '').toLowerCase() === k ||
      String(f.jsonId ?? '').toLowerCase() === k ||
      String(f.label ?? '')
        .trim()
        .toLowerCase() === k,
  )
}

const splitChar = (splitOn?: string) =>
  splitOn === 'TAB' ? '\t' : splitOn === 'SPACE' ? ' ' : splitOn || ''

/** Field id → value for one scan. Always includes the scanned field when it gets a value. */
export const parseQrScan = (
  raw: string,
  field: ScanField & {
    settings?: { specific?: { qrScanFormat?: QrScanFormat } }
  },
  fields: ScanField[],
): Record<string, string> => {
  const text = String(raw ?? '').trim()
  const ownId = String(field.id ?? '')
  if (!text) return {}

  if (text.startsWith('{')) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>
      const updates: Record<string, string> = {}
      for (const [key, value] of Object.entries(json)) {
        const target = findField(key, fields)
        if (target?.id && value !== null && value !== undefined)
          updates[String(target.id)] = String(value)
      }
      if (Object.keys(updates).length) return updates
    } catch {
      // not JSON: fall through
    }
  }

  const format = field.settings?.specific?.qrScanFormat || {}
  const kvSep = format.keyValueSeparator || '='
  const keys = (format.keys || []).filter((k) => k.key && k.fieldId)
  if (keys.length && text.includes(kvSep)) {
    const updates: Record<string, string> = {}
    for (const pair of text.split(format.pairSeparator || '|')) {
      const at = pair.indexOf(kvSep)
      if (at < 0) continue
      const key = pair.slice(0, at).trim().toLowerCase()
      const mapped = keys.find((k) => k.key.trim().toLowerCase() === key)
      if (mapped) updates[mapped.fieldId] = pair.slice(at + kvSep.length).trim()
    }
    if (Object.keys(updates).length) return updates
  }

  const sep = splitChar(format.splitOn)
  if (sep && format.secondFieldId && text.includes(sep)) {
    const at = text.indexOf(sep)
    return {
      [format.secondFieldId]: text.slice(at + sep.length).trim(),
      [ownId]: text.slice(0, at).trim(),
    }
  }
  return { [ownId]: text }
}

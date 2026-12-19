export interface ReceiptLine {
  billed?: null | number
  description?: string
  line_no?: number
  received?: null | number
  status?: string
}

export interface ReceiptMatching {
  lines: ReceiptLine[]
  reason: string
  receipts: { receipt_date?: string; receipt_number?: string }[]
  status: string
}

const listOf = <T>(value: unknown): T[] =>
  Array.isArray(value)
    ? (value.filter((item) => item && typeof item === 'object') as T[])
    : []

/** The goods receipt result the AP Invoice agent stored; null when the workflow has no goods receipt master. */
export const receiptMatchingOf = (
  agentData: unknown,
): null | ReceiptMatching => {
  const block = (
    agentData as null | { receipt_matching?: null | Record<string, unknown> }
  )?.receipt_matching
  if (!block || typeof block !== 'object') return null
  return {
    lines: listOf(block.lines),
    reason: String(block.reason ?? ''),
    receipts: listOf(block.receipts),
    status: String(block.status ?? ''),
  }
}

export const receiptTone = (
  status: string,
): 'default' | 'success' | 'warning' =>
  status === 'MATCHED'
    ? 'success'
    : status === 'NOT_NEEDED'
      ? 'default'
      : 'warning'

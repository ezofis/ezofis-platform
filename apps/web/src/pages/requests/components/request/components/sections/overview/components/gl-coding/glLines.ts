export interface GlLine {
  amount?: null | number | string
  description?: string
  gl_account?: string
  gl_name?: string
  line_no?: number
  reason?: string
}

/** The GL lines the AP Invoice agent stored (`gl_matching.lines`); empty for a ticket of the old AP agent. */
export const glLinesOf = (agentData: unknown): GlLine[] => {
  const lines = (
    agentData as null | { gl_matching?: null | { lines?: unknown } }
  )?.gl_matching?.lines
  return Array.isArray(lines)
    ? lines.filter((line) => line && typeof line === 'object')
    : []
}

// Diagnostic logging for the browser console (F12, or right-click the pane → Inspect → Console). Every line starts
// with "[EZOFIS]" and the area (Sign-in, API, Outlook, Word, Save, Find, Ask AI, Workflow, Start-up), so a support
// question can be answered from the console alone. Never logs tokens, passwords or document content: details are
// cleaned before they are written.

export type LogArea = 'Start-up' | 'Sign-in' | 'API' | 'Outlook' | 'Word' | 'Save' | 'Find' | 'Ask AI' | 'Workflow' | 'Drafts'

const SECRET = /token|password|secret|authorization|cookie|verificationcode|otp/i
const MAX_TEXT = 300

/** A detail as it can be logged: errors as their name, message and status; secrets removed; long text cut. */
export function cleanDetail(detail: unknown, depth = 0): unknown {
  if (detail === null || detail === undefined) return detail
  if (typeof detail === 'string') return detail.length > MAX_TEXT ? `${detail.slice(0, MAX_TEXT)}…` : detail
  if (typeof detail !== 'object') return detail
  if (detail instanceof Error) {
    const status = (detail as { status?: unknown }).status
    return { error: detail.name, message: cleanDetail(detail.message), ...(status !== undefined ? { status } : {}) }
  }
  if (depth > 2) return '…'
  if (Array.isArray(detail)) return detail.slice(0, 10).map((d) => cleanDetail(d, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(detail)) out[k] = SECRET.test(k) ? '(hidden)' : cleanDetail(v, depth + 1)
  return out
}

function write(level: 'info' | 'warn' | 'error', area: LogArea, what: string, detail?: unknown) {
  try {
    const line = `[EZOFIS] ${area}: ${what}`
    if (detail === undefined) console[level](line)
    else console[level](line, cleanDetail(detail))
  } catch {
    // Logging must never break the add-in.
  }
}

/** A step that went as expected (sign-in steps, AI runs, saves): the trail before a problem. */
export function logStep(area: LogArea, what: string, detail?: unknown) {
  write('info', area, what, detail)
}

/** Something did not work, but the user can carry on (a message on screen says what to do). */
export function logIssue(area: LogArea, what: string, detail?: unknown) {
  write('warn', area, what, detail)
}

/** Something broke: the add-in could not continue. */
export function logError(area: LogArea, what: string, detail?: unknown) {
  write('error', area, what, detail)
}

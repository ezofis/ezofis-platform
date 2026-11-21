/**
 * Legacy agent result for tickets that ran the OLD built-in agents (before a workflow was switched to
 * the generic Agent Builder flow). Those tickets have no Agent Builder run, so the generic agent tabs
 * are empty. The API still surfaces the old result on the ticket as `qualifyAgentResponse` /
 * `quoteAgentResponse` (the raw `agent_response` from `agent_data_validation`), a JSON string whose
 * `reply` field holds the agent's markdown output. This maps the generic node's screen to that field
 * and extracts the markdown so the tab can show the original result.
 */

/** The ticket field that holds the old built-in agent's result for a given generic screen. */
export const legacyFieldForScreen = (
  screen: string | null | undefined,
): 'qualifyAgentResponse' | 'quoteAgentResponse' | null => {
  if (screen === 'qualify') return 'qualifyAgentResponse'
  if (screen === 'quote') return 'quoteAgentResponse'
  return null
}

/** Pulls the markdown `reply` out of a legacy agent response (a JSON string, an object, or plain text). */
export const extractLegacyReply = (raw: unknown): string | null => {
  if (raw == null) return null
  if (typeof raw === 'object') {
    const reply = (raw as { reply?: unknown }).reply
    return typeof reply === 'string' && reply.trim() ? reply : null
  }
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  try {
    const parsed = JSON.parse(text) as { reply?: unknown }
    if (parsed && typeof parsed.reply === 'string' && parsed.reply.trim()) {
      return parsed.reply
    }
    // Parsed to JSON but no usable reply: show nothing rather than raw JSON.
    return null
  } catch {
    // Not JSON — treat it as the markdown/plain text itself.
    return text
  }
}

/** The old result markdown for a ticket + generic screen, or null when there is none. */
export const legacyReplyForScreen = (
  requestData: unknown,
  screen: string | null | undefined,
): string | null => {
  const field = legacyFieldForScreen(screen)
  if (!field) return null
  const record = requestData as Record<string, unknown> | null | undefined
  return extractLegacyReply(record?.[field])
}

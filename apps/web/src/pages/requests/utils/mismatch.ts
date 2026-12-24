/** The agent found the invoice does not match its purchase order. */
export const isMismatchDecision = (decision: unknown) =>
  /^(NOT[\s_-]?MATCHED|NO[\s_-]?MATCH)$/i.test(String(decision ?? '').trim())

/** Actions that move a request forward, as opposed to stopping or saving it. */
export const isForwardAction = (action: string) =>
  !/reject|return|cancel|hold|forward|save/i.test(action)

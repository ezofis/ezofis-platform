/** The agent found the invoice does not match its purchase order. */
export const isMismatchDecision = (decision: unknown) =>
  /^(NOT[\s_-]?MATCHED|NO[\s_-]?MATCH)$/i.test(String(decision ?? '').trim())

/** Actions that move a request forward, as opposed to stopping or saving it. */
export const isForwardAction = (action: string) =>
  !/reject|return|cancel|hold|forward|save/i.test(action)

/** The agent's own explanation of its result, if it gave one. */
export const getAgentReason = (agentData: any): string =>
  String(
    agentData?.reason ||
      agentData?.summary ||
      agentData?.['Extracted Invoice JSON']?.reason ||
      agentData?.['Extracted Invoice JSON']?.summary ||
      agentData?.decision_reason ||
      agentData?.po_matching?.reason ||
      agentData?.po_matching?.summary ||
      '',
  ).trim()

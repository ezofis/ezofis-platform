const getParsedFormDataFromItem = (item: any): Record<string, unknown> => {
  if (!item?.formData) return {}

  if (typeof item.formData === 'object') {
    return item.formData.fields || item.formData || {}
  }

  if (typeof item.formData === 'string') {
    try {
      const parsed = JSON.parse(item.formData)
      return parsed.fields || parsed || {}
    } catch {
      return {}
    }
  }

  return {}
}

export const getAgentDataFromItem = (item: any) => {
  if (item?._agentResponse && typeof item._agentResponse === 'object') {
    return item._agentResponse
  }

  if (Array.isArray(item?._agentData) && item._agentData.length > 0) {
    return item._agentData[0]
  }

  return item?._agentData || {}
}

export const getItemDecision = (item: any): string => {
  const agentData = getAgentDataFromItem(item)
  const parsedForm = getParsedFormDataFromItem(item)

  return String(
    parsedForm['2MH_BMDFEVKsU0uAQjoI1'] ||
      item?.review ||
      agentData?.decision ||
      item?.decision ||
      item?.status ||
      '',
  ).trim()
}

export const isRejectedInboxItem = (item: any): boolean => {
  const decision = getItemDecision(item).toUpperCase()
  const review = String(item?.review || '').toUpperCase()

  return (
    decision === 'REJECTED' ||
    decision === 'NO MATCH' ||
    decision.includes('REJECT') ||
    review.includes('REJECT')
  )
}

export const isDuplicatedInboxItem = (item: any): boolean => {
  if (item?.isDuplicateInvoice) return true

  const agentData = getAgentDataFromItem(item)
  if (agentData?.is_duplicate_invoice) return true

  const duplicateStatus = String(
    agentData?.duplicate_check?.status || '',
  ).toUpperCase()

  if (duplicateStatus === 'DUPLICATE' || duplicateStatus === 'DUPLICATED') {
    return true
  }

  const decision = getItemDecision(item).toUpperCase()
  return decision.includes('DUPLICATE') || decision.includes('DUPLICATED')
}

export const isNoAgentDataInboxItem = (item: any): boolean => {
  if (item?.isProcessing) return false

  const agentData = getAgentDataFromItem(item)
  const hasAgentPayload =
    Boolean(item?._agentResponse) ||
    (Array.isArray(item?._agentData) &&
      item._agentData.length > 0 &&
      agentData &&
      Object.keys(agentData).length > 0)

  if (hasAgentPayload) return false

  const stage = String(item?.stage || item?.stageType || '').toLowerCase()
  return stage.includes('no agent') || !hasAgentPayload
}

export const isNotMatchedInboxItem = (item: unknown): boolean => {
  const decision = getItemDecision(item).toUpperCase()
  return decision === 'NOT MATCHED' || decision === 'NOT_MATCHED'
}

export const isExceptionInboxItem = (item: any): boolean =>
  isRejectedInboxItem(item) ||
  isNotMatchedInboxItem(item) ||
  isDuplicatedInboxItem(item) ||
  isNoAgentDataInboxItem(item)

/**
 * Whether a request opened from this list tab offers its stage buttons.
 * Exceptions lists open inbox items, so it acts like Inbox. `labels` are the
 * tab names in the user's language.
 */
export const isActionableListTab = (
  tab: unknown,
  labels: readonly string[] = [],
): boolean => {
  const normalize = (value: unknown) =>
    String(value || '')
      .trim()
      .toLowerCase()
  return ['inbox', 'invoices', 'exceptions', ...labels.map(normalize)].includes(
    normalize(tab),
  )
}

export const filterInboxItemsByTab = <T extends Record<string, any>>(
  items: T[],
  activeTab: string,
): T[] => {
  if (activeTab === 'Exceptions') {
    return items.filter(isExceptionInboxItem)
  }

  if (activeTab === 'Inbox') {
    // Show all invoices including exception items in the main Invoices (Inbox) tab
    return items
  }

  return items
}

export const countInboxSplit = (items: any[]) => {
  const exceptionsCount = items.filter(isExceptionInboxItem).length

  return {
    exceptionsCount,
    inboxTabCount: items.length, // Count includes all invoices (with exceptions)
  }
}

/** How long after it was raised a request may still be waiting for its AP Agent result. */
const AWAITING_AGENT_WINDOW_MS = 10 * 60 * 1000

/**
 * A request just raised whose AP Agent has not written its result yet. The list
 * row carries no job id then, so the card would show only the request number
 * with empty values until the next poll; it shows "Analyzing" instead. Bounded
 * by time so an agent that never answered does not spin forever.
 */
export const isAwaitingApAgentResult = (
  value: unknown,
  now: number = Date.now(),
): boolean => {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.completedAtUtc) return false
  if (String(item.stageType || '').toUpperCase() !== 'AP_AGENT') return false

  const agentData = getAgentDataFromItem(item)
  if (agentData && Object.keys(agentData).length > 0) return false

  const raw = item.transactionCreatedAt || item.createdAtUtc || item.raisedAt
  if (typeof raw !== 'string' || !raw) return false
  const at = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}Z`)
  return (
    Number.isFinite(at) && now - at >= 0 && now - at < AWAITING_AGENT_WINDOW_MS
  )
}

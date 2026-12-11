/**
 * Report buttons on a workflow's request list
 * (`workflowJson.settings.general.listReportButtons`). Each opens a saved
 * report; buttons that share a `group` show as one menu.
 */
export type ListReportButton = {
  group?: string
  id: string
  label: string
  reportId: string
}

export const parseListReportButtons = (raw: unknown): ListReportButton[] => {
  let list: unknown = raw
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw)
    } catch {
      list = []
    }
  }
  if (!Array.isArray(list)) return []
  return list
    .map((raw: unknown, index): ListReportButton | null => {
      const entry = (raw ?? {}) as Record<string, unknown>
      const label = String(entry?.label ?? '').trim()
      const reportId = String(entry?.reportId ?? '').trim()
      if (!label || !reportId) return null
      const group = String(entry?.group ?? '').trim()
      return {
        id: String(entry?.id ?? `report-${index + 1}`),
        label,
        reportId,
        ...(group ? { group } : {}),
      }
    })
    .filter((b): b is ListReportButton => b !== null)
}

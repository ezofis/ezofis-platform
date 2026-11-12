import { create } from 'zustand'
import type { ReportStatus } from '@/pages/report-builder/types'

/** An event from the Report Builder that the chat answers (ready, failed, saved). */
export type ChatReportEvent = {
  /** Draft to send with the event when the builder no longer has it (after save). */
  draft?: Record<string, unknown>
  id: number
  name:
    | 'dashboard_preview_failed'
    | 'dashboard_preview_ready'
    | 'dashboard_save_failed'
    | 'dashboard_saved'
    | 'dashboard_schema_failed'
    | 'dashboard_schema_ready'
    | 'dashboard_unavailable'
    | 'report_failed'
    | 'report_ready'
    | 'report_save_failed'
    | 'report_saved'
    | 'request_form_ready'
    | 'request_submit_failed'
    | 'request_submitted'
    | 'upload_classified'
    | 'upload_done'
    | 'upload_fields_ready'
    | 'upload_index_failed'
}

type ChatReportState = {
  /** The chat is guiding the Report Builder. */
  active: boolean
  event: ChatReportEvent | null
  /** Rows in the builder's preview, for the chat to mention. */
  rowCount: number | null
  /** The chat asked the builder to save. */
  saveRequest: ReportStatus | null

  clearEvent: () => void
  clearSave: () => void
  emit: (name: ChatReportEvent['name'], draft?: Record<string, unknown>) => void
  requestSave: (status: ReportStatus) => void
  setActive: (active: boolean) => void
  setRowCount: (rowCount: number | null) => void
}

/** Links Ask AI and the Report Builder while the chat guides a report. */
const useChatReportStore = create<ChatReportState>()((set) => ({
  active: false,
  event: null,
  rowCount: null,
  saveRequest: null,

  clearEvent: () => set({ event: null }),
  clearSave: () => set({ saveRequest: null }),
  emit: (name, draft) => set({ event: { draft, id: Date.now(), name } }),
  requestSave: (saveRequest) => set({ saveRequest }),
  setActive: (active) =>
    set(active ? { active } : { active, rowCount: null, saveRequest: null }),
  setRowCount: (rowCount) => set({ rowCount }),
}))

export default useChatReportStore

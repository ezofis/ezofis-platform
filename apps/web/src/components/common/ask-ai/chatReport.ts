import type { ReportSpecColumn } from '@/api/v6/reportAgent'
import type { ReportBuilderStep } from '@/pages/report-builder/navigation'
import type { ReportDraft } from '@/pages/report-builder/stores/useReportBuilderDraftStore'
import type { ReportFilter, ReportStatus } from '@/pages/report-builder/types'
import useReportBuilderDraftStore from '@/pages/report-builder/stores/useReportBuilderDraftStore'
import { reportSpecColumnToFieldSetting } from '@/pages/report-builder/utils/fromReportSpec'
import useChatReportStore from './stores/useChatReportStore'

/** What the chat asks the Report Builder to do next. */
export type ChatReportInstruction = {
  cancel?: boolean
  patch?: {
    fields?: string[]
    filters?: Omit<ReportFilter, 'id'>[]
    name?: string
    schedule?: Partial<ReportDraft['schedule']>
    scheduled?: boolean
  }
  save?: ReportStatus
  step?: ReportBuilderStep
}

const STEPS: ReportBuilderStep[] = [
  'source',
  'details',
  'fields',
  'filters',
  'schedule',
]

/** Hidden chat text sent for a builder event (the chat answers it). */
export const CHAT_REPORT_EVENT_TEXT: Record<string, string> = {
  dashboard_preview_failed: 'The dashboard preview failed.',
  dashboard_preview_ready: 'The dashboard preview is ready.',
  dashboard_save_failed: 'Saving the dashboard failed.',
  dashboard_saved: 'The dashboard is saved.',
  dashboard_schema_failed: 'The dashboard suggestions failed.',
  dashboard_schema_ready: 'The dashboard suggestions are ready.',
  dashboard_unavailable: 'The dashboard cannot be designed here.',
  report_failed: 'The report preview failed.',
  report_ready: 'The report preview is ready.',
  report_save_failed: 'Saving the report failed.',
  report_saved: 'The report is saved.',
  request_form_ready: 'The request form is ready.',
  request_submit_failed: 'The request could not be submitted.',
  request_submitted: 'The request is submitted.',
  upload_classified: 'The file is classified.',
  upload_done: 'The file is uploaded.',
  upload_fields_ready: 'The index fields are filled.',
  upload_index_failed: 'Indexing the file failed.',
}

const specColumns = (draft: ReportDraft): ReportSpecColumn[] => {
  const spec = (draft.agent?.reportSpec ?? {}) as {
    columns?: ReportSpecColumn[]
    defaultColumns?: ReportSpecColumn[]
  }
  const seen = new Set<string>()
  return [...(spec.defaultColumns ?? []), ...(spec.columns ?? [])].filter(
    (column) => {
      if (!column?.key || seen.has(column.key)) return false
      seen.add(column.key)
      return true
    },
  )
}

/** Apply the chat's instruction to the real Report Builder. */
export function applyChatReportInstruction(
  instruction: ChatReportInstruction,
  goToStep: (step: ReportBuilderStep) => void,
) {
  const chat = useChatReportStore.getState()
  if (instruction.cancel) {
    chat.setActive(false)
    return
  }
  const { draft, setDraft } = useReportBuilderDraftStore.getState()
  const patch = instruction.patch
  if (patch) {
    const next: Partial<ReportDraft> = {}
    if (typeof patch.name === 'string') next.name = patch.name
    if (Array.isArray(patch.fields)) {
      const columns = specColumns(draft)
      const fieldSettings = { ...draft.fieldSettings }
      patch.fields.forEach((key) => {
        const column = columns.find((c) => c.key === key)
        if (!fieldSettings[key] && column) {
          fieldSettings[key] = reportSpecColumnToFieldSetting(column)
        }
      })
      next.fields = patch.fields
      next.fieldSettings = fieldSettings
    }
    if (Array.isArray(patch.filters)) {
      next.filters = patch.filters.map((filter) => ({
        ...filter,
        id: crypto.randomUUID(),
      }))
    }
    if (typeof patch.scheduled === 'boolean') next.scheduled = patch.scheduled
    if (patch.schedule) next.schedule = { ...draft.schedule, ...patch.schedule }
    setDraft(next)
  }
  if (instruction.step && STEPS.includes(instruction.step)) {
    goToStep(instruction.step)
  }
  if (instruction.save) chat.requestSave(instruction.save)
}

/** The builder's draft as the chat needs it: name, columns, filters, schedule, rows. */
export function buildReportDraftSnapshot(): Record<string, unknown> {
  const { draft } = useReportBuilderDraftStore.getState()
  const { rowCount } = useChatReportStore.getState()
  return {
    columns: specColumns(draft).map((column) => ({
      key: column.key,
      label:
        draft.fieldSettings[column.key]?.label || column.label || column.key,
      selected: draft.fields.includes(column.key),
    })),
    description: draft.description,
    filters: draft.filters.map(({ field, operator, value }) => ({
      field,
      operator,
      value,
    })),
    name: draft.name,
    rowCount,
    schedule: {
      day: draft.schedule.day,
      format: draft.schedule.format,
      recipients: draft.schedule.recipients,
      recurrence: draft.schedule.recurrence,
      time: draft.schedule.time,
    },
    scheduled: draft.scheduled,
  }
}

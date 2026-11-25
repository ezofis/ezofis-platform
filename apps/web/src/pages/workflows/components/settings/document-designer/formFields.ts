/* eslint-disable @typescript-eslint/no-explicit-any -- form JSON is untyped */
import type { WorkflowField } from './designerModel'

const SKIPPED_TYPES = new Set(['DIVIDER', 'LABEL', 'PARAGRAPH_TEXT', 'HTML'])

/** Fields of the workflow's start form, for the designer's Field Mapping list. */
export const readFormFields = (formJson: unknown): WorkflowField[] => {
  let form: any = formJson
  if (typeof form === 'string') {
    try {
      form = JSON.parse(form)
    } catch {
      return []
    }
  }
  if (!form || typeof form !== 'object') return []
  const panels = [...(form.panels || []), ...(form.secondaryPanels || [])]
  const fields: WorkflowField[] = []
  panels.forEach((panel: any, panelIndex: number) => {
    const panelName = panel?.settings?.title || `Section ${panelIndex + 1}`
    ;(panel?.fields || []).forEach((field: any) => {
      const type = String(field?.type || '').toUpperCase()
      if (!field?.id || SKIPPED_TYPES.has(type)) return
      const columns = (field?.settings?.specific?.tableColumns || [])
        .filter((col: any) => col?.id)
        .map((col: any) => ({
          id: String(col.id),
          label: String(col.label || col.id),
        }))
      fields.push({
        // Keyed by field.id, the same key the request's form data uses.
        id: String(field.id),
        label: String(field.label || field.type || field.id),
        panel: panelName,
        type,
        ...(columns.length ? { columns } : {}),
      })
    })
  })
  return fields
}

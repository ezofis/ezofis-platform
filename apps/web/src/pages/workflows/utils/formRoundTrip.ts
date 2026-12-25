/** Workflow settings → create a form → back to the same settings, in one tab. */
const KEY = 'ezofis_workflow_form_round_trip'

export const CREATE_FORM_EVENT = 'ezofis:workflow-create-form'

export type FormRoundTrip = {
  formId?: string
  /** Set once the form builder is sending the person back. */
  returning?: boolean
  workflowId: string
}

export function readFormRoundTrip(): FormRoundTrip | null {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) || 'null')
  } catch {
    return null
  }
}

export function saveFormRoundTrip(value: FormRoundTrip | null) {
  if (value) sessionStorage.setItem(KEY, JSON.stringify(value))
  else sessionStorage.removeItem(KEY)
}

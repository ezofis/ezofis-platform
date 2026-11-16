/** What a form-backed result view (the quote screen) needs from the ticket page: the form's values and how to change them. */
export type AgentFormView = {
  formModel?: Record<string, unknown>
  hiddenFieldIds?: Set<string>
  readOnlyFieldIds?: Set<string>
  onFieldChange?: (fieldId: string, value: unknown) => void
  onFieldsChange?: (patch: Record<string, unknown>) => void
}

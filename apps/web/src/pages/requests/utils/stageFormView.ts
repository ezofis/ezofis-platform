/**
 * Workflow builder > stage > Task Requirements & Output > "Form View": while a
 * request is at that stage, the request page shows only the form (no document
 * preview or agent panes). Other stages keep their usual layout.
 */
export const isStageFormView = (
  blockSettings: null | Record<string, unknown> | undefined,
): boolean => {
  const value = blockSettings?.formView
  return value === true || String(value).toLowerCase() === 'true'
}

type NameSource = { name?: unknown } | null | undefined

/**
 * Workflow name for the Requests topbar ("Workflows > <name>").
 *
 * - An open request shows its own workflow.
 * - Otherwise the workflow whose list is on screen.
 * - On the New Submission screen the workflow that was loaded for the upload
 *   (`rawWorkflowData`) comes before the store's `selectedWorkflow`: that one
 *   is only set when a request is opened, so it still holds the workflow of
 *   the last request looked at and showed the wrong name here.
 */
export const getRequestBreadcrumbName = ({
  isNewRequest,
  isRequestOpen,
  listWorkflowName,
  rawWorkflowData,
  selectedWorkflow,
}: {
  isNewRequest: boolean
  isRequestOpen: boolean
  listWorkflowName: string | null | undefined
  rawWorkflowData: NameSource
  selectedWorkflow: NameSource
}): string =>
  String(
    (isRequestOpen ? selectedWorkflow?.name : null) ||
      listWorkflowName ||
      (isNewRequest ? rawWorkflowData?.name || selectedWorkflow?.name : null) ||
      '',
  )

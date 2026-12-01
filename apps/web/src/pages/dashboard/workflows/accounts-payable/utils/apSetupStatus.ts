import workflowsApiV6 from '@/api/v6/workflows'
import workflowApi from '@/api/workflow/workflow'

/** The AP setup's workflow name: "Accounts Payable", or "Accounts Payable 2", ... when the name was taken. */
export const AP_SETUP_WORKFLOW_NAME = /^accounts payable( \d+)?$/i

type WorkflowBlock = { type?: string }

/**
 * True when the guided AP setup has been run in this workspace: a workflow with the setup's name that has the AP
 * agent step. A workflow the user merely named "Accounts Payable" does not count, and deleting the AP workflow makes
 * the setup available again.
 */
export const hasApSetupWorkflow = async (): Promise<boolean> => {
  const { data, error } = await workflowsApiV6.getWorkflows({
    skipCancellation: true,
  })
  if (error) throw new Error(error)
  const candidates = (data?.items ?? []).filter((w) =>
    AP_SETUP_WORKFLOW_NAME.test(w.name?.trim() ?? ''),
  )
  for (const workflow of candidates) {
    const full = await workflowApi
      .getWorkflowById(workflow.id)
      .catch(() => null)
    const blocks: WorkflowBlock[] =
      full?.workflowJson?.blocks ?? full?.blocks ?? []
    if (blocks.some((b) => b?.type === 'AP_AGENT')) return true
  }
  return false
}

import type { DashboardSchemaResult } from '@/api/v6/dashboard'

/**
 * The built-in Document Approval dashboard. It is saved against the workflow
 * when the process is created, and the dashboard is generated from it.
 */
export const DOCUMENT_APPROVAL_DASHBOARD_PROMPT = `Create an approval dashboard for the Document Approval workflow, based on the requests it has processed.
KPIs: total requests; waiting for approval; approved; rejected; average days from submission to decision; requests waiting more than 3 days.
Charts: requests by status (donut); requests submitted each month (column); waiting requests by age (column); waiting requests by current approver (lollipop); requests by the person who submitted them (lollipop).
Use only fields this workflow has, and leave out anything it cannot measure.`

/** A saved prompt with no dashboard built from it yet. */
export const isPromptOnly = (schema?: DashboardSchemaResult | null) =>
  Boolean(schema && !schema.kpis?.length && !schema.charts?.length)

export const promptOnlySchema = (
  workflowId: string,
): DashboardSchemaResult => ({
  charts: [],
  data: null,
  kpis: [],
  message: DOCUMENT_APPROVAL_DASHBOARD_PROMPT,
  phase: 'prompt',
  workflow_id: workflowId,
})

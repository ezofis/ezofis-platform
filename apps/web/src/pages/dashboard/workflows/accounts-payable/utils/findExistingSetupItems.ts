import { axiosV6 } from '@/api/axios'
import authUserStore from '@/stores/authUserStore'

/*
 * Lookups that let "Activate Automation" be clicked again after a failed run.
 * Setup creates a folder, forms and workflows one after another; when a later
 * step fails, the earlier ones already exist. On the next click we reuse those
 * (by name) instead of creating them again, which used to fail with
 * 409 "A folder named ... already exists".
 */

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

/*
 * These lookups run in parallel and two of them read the same URL (`/form/all`). axiosV6 cancels an earlier request
 * when an identical one starts ("Cancelled by new identical request"), so one lookup threw "canceled" and Activate
 * Automation failed with "An unexpected error occurred during activation: canceled". They must not be cancelled.
 */
const lookup = () => ({ headers: tenantHeaders(), skipCancellation: true })

const sameName = (a: unknown, b: string) =>
  typeof a === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase()

const itemsOf = (data: unknown): Record<string, unknown>[] => {
  if (Array.isArray(data)) return data
  const items = (data as { items?: unknown } | null)?.items
  return Array.isArray(items) ? items : []
}

/** Id of the folder (not in Trash) with this name, or '' when there is none. */
export const findRepositoryIdByName = async (name: string) => {
  const { data } = await axiosV6.get('/repositories', lookup())
  const match = itemsOf(data).find((folder) => sameName(folder?.name, name))
  return match?.id ? String(match.id) : ''
}

/** Id of the form (not deleted) with this name, or '' when there is none. */
export const findFormIdByName = async (name: string) => {
  const { data } = await axiosV6.get('/form/all', lookup())
  const match = itemsOf(data).find((form) => sameName(form?.formName, name))
  return match?.formId ? String(match.formId) : ''
}

/** Id of the workflow (not deleted) with this name, or '' when there is none. */
export const findWorkflowIdByName = async (name: string) => {
  const { data } = await axiosV6.get('/workflows', lookup())
  const match = itemsOf(data).find((workflow) => sameName(workflow?.name, name))
  return match?.id ? String(match.id) : ''
}

/** Whether the form already has at least one entry (e.g. the PO Master was uploaded). */
export const formHasEntries = async (formId: string) => {
  const { data } = await axiosV6.get(`/form/${formId}/entry/all`, {
    ...lookup(),
    params: { currentPage: 1, includeFormJson: false, itemsPerPage: 1 },
  })
  const entries = (data as { entries?: unknown } | null)?.entries
  return Array.isArray(entries) && entries.length > 0
}

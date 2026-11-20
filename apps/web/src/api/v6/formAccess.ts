import { queryOptions } from '@tanstack/react-query'
import { axiosV6 } from '@/api/axios'
import authUserStore from '@/stores/authUserStore'

/** GET /form/{id}/access: the current user's access to a form (Master-form access lists). */
export type FormAccessResponse = {
  canAddEntries: boolean
  canEditForm: boolean
  canViewEntries: boolean
  formId: string
  /** owner | coordinator | editor | viewer | none for Master forms; null for other form types. */
  role: null | string
  type: null | string
}

export const getFormAccess = async (
  formId: string,
): Promise<FormAccessResponse> => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  const { data } = await axiosV6.get<FormAccessResponse>(
    `/form/${encodeURIComponent(formId)}/access`,
    { headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined },
  )
  return data
}

export const formAccessQueryOptions = (formId: string) =>
  queryOptions({
    enabled: Boolean(formId),
    queryKey: ['form-access', formId],
    retry: false,
    staleTime: 60 * 1000,
    queryFn: () => getFormAccess(formId),
  })

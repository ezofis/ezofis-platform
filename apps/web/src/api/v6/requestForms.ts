import authUserStore from '../../stores/authUserStore'
import { axiosV6 } from '../axios'

export interface RequestFormInput {
  filled: boolean
  formId: string
  formData?: Record<string, any>
}

/** One connected form of a multi-form request, as its current stage may see it. */
export interface RequestFormItem {
  /** EDIT or VIEW at the open stage (hidden forms are not sent). */
  access: 'EDIT' | 'VIEW'
  filled: boolean
  formId: string
  /** The open stage must fill the form's required fields before it acts. */
  mustComplete: boolean
  /** Required: every requester fills it. */
  required: boolean
  updatedAt: null | string
  /** Field values keyed by field jsonId; empty when not filled. */
  values: Record<string, any>
}

export interface RequestFormsResult {
  /** Designer block id of the open stage; null when the request is closed. */
  activityId: null | string
  /** False for one-form workflows: use the request's form as before. */
  enabled: boolean
  forms: RequestFormItem[]
}

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const errorText = (e: unknown, fallback: string) => {
  const err = e as {
    message?: string
    response?: { data?: string | { error?: string } }
  }
  const body = err?.response?.data
  return (
    (typeof body === 'string' ? body : body?.error) || err?.message || fallback
  )
}

/** The connected forms of a request that its current stage may see. */
export const getRequestForms = async (
  workflowId: string,
  instanceId: string,
) => {
  const response: { data: null | RequestFormsResult; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data } = await axiosV6({
      headers: tenantHeaders(),
      method: 'GET',
      url: `/Workflows/${workflowId}/instances/${instanceId}/forms`,
    })
    response.data = data as RequestFormsResult
  } catch (e: unknown) {
    response.error = errorText(e, "Couldn't load the request's forms.")
  }
  return response
}

/** Saves the forms the current stage can edit; nothing is saved when one of them isn't editable. */
export const saveRequestForms = async (
  workflowId: string,
  instanceId: string,
  forms: RequestFormInput[],
) => {
  const response: { data: null | RequestFormsResult; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data } = await axiosV6({
      data: { forms },
      headers: tenantHeaders(),
      method: 'PUT',
      url: `/Workflows/${workflowId}/instances/${instanceId}/forms`,
    })
    response.data = data as RequestFormsResult
  } catch (e: unknown) {
    response.error = errorText(e, "Couldn't save the request's forms.")
  }
  return response
}

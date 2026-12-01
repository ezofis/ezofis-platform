import axios from 'axios'
import authUserStore from '../stores/authUserStore'
import { axiosV6 } from './axios'

export const createRepository = async (payload: any) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.post('/repositories', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (![200, 201, 202].includes(status))
      throw new Error(`Invalid status code ${status}`)
    response.data = data // Should be Folder ID/Details
  } catch (e) {
    console.error(e)
    response.error = apiErrorMessage(e, 'Error creating folder')
    response.nameTaken = isNameTakenError(e, [409])
  }
  return response
}

export const updateRepository = async (id: string, payload: any) => {
  const response: { data: unknown; error: string } = {
    data: null,
    error: '',
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.put(`/repositories/${id}`, payload, {
      headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined,
    })

    if (![200, 201, 202, 204].includes(status)) {
      throw new Error(`Invalid status code ${status}`)
    }

    response.data = data
  } catch (e: any) {
    console.error(e)
    // The API answers { error: "..." } (or ProblemDetails with a title); never show the raw object.
    const body = e?.response?.data
    const text =
      typeof body === 'string'
        ? body
        : body?.error || body?.message || body?.title || e?.message
    response.error =
      typeof text === 'string' && text.trim() ? text : 'Failed to update folder'
  }

  return response
}

export const deleteRepository = async (id: string) => {
  const response: { data: unknown; error: string } = {
    data: null,
    error: '',
  }

  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.delete(`/repositories/${id}`, {
      headers: tenantId ? { 'X-Tenant-Id': tenantId } : undefined,
    })

    if (status !== 200 && status !== 204) {
      throw new Error(`Invalid status code ${status}`)
    }

    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = apiErrorMessage(e, 'Failed to delete folder')
  }

  return response
}

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

/**
 * True when the API refused a create because the name is in use. Folders answer 409, forms 406, workflows 406 or
 * 400 "... already exists".
 */
export const isNameTakenError = (e: unknown, statuses: number[]) => {
  const res = (e as { response?: { data?: unknown; status?: number } })
    ?.response
  if (!res?.status) return false
  if (statuses.includes(res.status)) return true
  return res.status === 400 && /already exist/i.test(apiErrorMessage(e, ''))
}

const apiErrorMessage = (e: unknown, fallback: string): string => {
  const body = (e as { response?: { data?: unknown } })?.response?.data
  if (typeof body === 'string' && body.trim()) return body
  const { error, message } = (body ?? {}) as {
    error?: unknown
    message?: unknown
  }
  if (typeof error === 'string' && error) return error
  if (typeof message === 'string' && message) return message
  return fallback
}

/** Folders in Trash (deleted, not yet deleted for good). Same shape as the folder list. */
export const listTrashedRepositories = async () => {
  const response: { canceled: boolean; data: unknown[]; error: string } = {
    canceled: false,
    data: [],
    error: '',
  }
  try {
    const { data } = await axiosV6.get('/repositories/trash', {
      headers: tenantHeaders(),
    })
    response.data = Array.isArray(data) ? data : []
  } catch (e) {
    // A newer identical request cancels this one (see axios.ts): not an error, the newer one loads the list.
    if (axios.isCancel(e)) {
      response.canceled = true
      return response
    }
    console.error(e)
    response.error = apiErrorMessage(e, 'Failed to load Trash')
  }
  return response
}

/** Brings a folder back from Trash. */
export const restoreRepository = async (id: string) => {
  const response: { data: unknown; error: string } = { data: null, error: '' }
  try {
    const { data } = await axiosV6.post(`/repositories/${id}/restore`, null, {
      headers: tenantHeaders(),
    })
    response.data = data
  } catch (e) {
    console.error(e)
    response.error = apiErrorMessage(e, 'Failed to restore folder')
  }
  return response
}

/** Deletes a folder in Trash for good: its files, data and the folder itself. */
export const deleteRepositoryPermanently = async (id: string) => {
  const response: { data: unknown; error: string } = { data: null, error: '' }
  try {
    const { data } = await axiosV6.delete(`/repositories/${id}/permanent`, {
      headers: tenantHeaders(),
    })
    response.data = data
  } catch (e) {
    console.error(e)
    response.error = apiErrorMessage(e, 'Failed to delete folder')
  }
  return response
}

import { getCurrentFormUser } from '@/utils/currentFormUser'
import authUserStore from '../../stores/authUserStore'
import { axiosV6 } from '../axios'
import { isNameTakenError } from '../createFolder'

const getFormDataById = async (id: string) => {
  const response: any = { data: null, error: '' }
  try {
    // The portal's tenant on a portal page, else the app session's
    const tenantId = getCurrentFormUser().tenantId
    const { data, status } = await axiosV6.get(`/form/${id}`, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
      // Several consumers (settings panel, option fetchers, preview) load the
      // same form definition at once; don't let one abort the other.
      skipCancellation: true,
    })
    if (status !== 200) throw new Error('Invalid status code')

    // Safely parse formJson if it exists and is a string
    if (data?.formJson) {
      if (typeof data.formJson === 'string') {
        try {
          data.formJson = JSON.parse(data.formJson)
        } catch (e) {
          console.error('Failed to parse formJson in getFormDataById:', e)
        }
      }

      // Safety check for hubLinkIds as per technical reference
      if (data.formJson && typeof data.formJson === 'object') {
        if (!data.formJson.hubLinkIds) {
          data.formJson.hubLinkIds = []
        }
      }
    }

    response.data = data
  } catch (e) {
    console.error(e)
    response.error = 'Error fetching form'
  }
  return response
}

const createForm = async (payload: any) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.post('/form', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (![200, 201, 202].includes(status))
      throw new Error(`Invalid status code ${status}`)
    response.data = data // Should be Form ID (String)
  } catch (e) {
    console.error(e)
    // Show the API's reason (e.g. { error: "..." }) so a failed setup says why.
    const body = (
      e as {
        response?: {
          data?: string | { error?: string; message?: string; title?: string }
        }
      }
    )?.response?.data
    const text =
      typeof body === 'string'
        ? body
        : body?.error || body?.message || body?.title
    response.error =
      typeof text === 'string' && text.trim() ? text : 'Error creating form'
    response.nameTaken = isNameTakenError(e, [406])
  }
  return response
}

const updateForm = async (id: string, payload: any) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.put(`/form/${id}`, payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (![200, 201, 202, 204].includes(status)) {
      console.error(
        `[formApi.updateForm] Error: Invalid status code ${status}`,
        data,
      )
      throw new Error(`Invalid status code ${status}`)
    }
    response.data = data // Success Message
  } catch (e: any) {
    console.error('[formApi.updateForm] Failed:', e)
    response.error = e.message || 'Error updating form'
  }

  return response
}

const listAllForms = async (
  page: number = 1,
  size: number = 100,
  groupBy: string = 'type',
  filterBy: any[] = [],
) => {
  const response: any = { data: null, error: '' }
  try {
    const payload = {
      currentPage: page,
      filterBy: filterBy,
      groupBy: groupBy,
      hasSecurity: true,
      itemsPerPage: size,
      mode: 'BROWSE',
      sortBy: {
        criteria: 'name',
        order: 'ASC',
      },
    }
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.post('/form/all', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e) {
    console.error(e)
    response.error = 'Error listing forms'
  }
  return response
}

const deleteFormEntry = async (fId: string, eId: string) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6.delete(`/form/${fId}/entry/${eId}`, {
      headers: {
        'X-Tenant-Id': getCurrentFormUser().tenantId,
      },
    })
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data // Success Message
  } catch (e) {
    console.error(e)
    response.error = 'Error deleting entry'
  }
  return response
}

const permanentlyDeleteFormEntry = async (fId: string, eId: string) => {
  const response: any = { data: null, error: '', inUse: false }
  try {
    const { data, status } = await axiosV6.delete(
      `/form/${fId}/entry/${eId}/permanent`,
      {
        headers: {
          'X-Tenant-Id': getCurrentFormUser().tenantId,
        },
      },
    )
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = 'Error deleting entry'
    response.inUse = e.response?.status === 409
  }
  return response
}

const restoreFormEntry = async (fId: string, eId: string) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6.post(
      `/form/${fId}/entry/${eId}/restore`,
      null,
      {
        headers: {
          'X-Tenant-Id': getCurrentFormUser().tenantId,
        },
      },
    )
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e) {
    console.error(e)
    response.error = 'Error restoring entry'
  }
  return response
}

const getFormEntries = async (
  formId: string,
  page: number = 1,
  size: number = 10000,
  includeFormJson: boolean = true,
  tenantIdOverride?: string,
) => {
  const response: any = { data: null, error: '' }
  try {
    // The portal's tenant on a portal page, else the app session's
    const tenantId = tenantIdOverride || getCurrentFormUser().tenantId
    const { data, status } = await axiosV6.get(`/form/${formId}/entry/all`, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
      params: {
        currentPage: page,
        includeFormJson,
        itemsPerPage: size,
      },
    })
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = e.message || 'Error fetching form entries'
  }
  return response
}

const searchFormEntries = async (
  formId: string,
  payload: any,
  tenantIdOverride?: string,
) => {
  const response: any = { data: null, error: '' }
  try {
    // The portal's tenant on a portal page, else the app session's
    const tenantId = tenantIdOverride || getCurrentFormUser().tenantId
    const { data, status } = await axiosV6.post(
      `/form/${formId}/entry/all`,
      payload,
      {
        headers: {
          'X-Tenant-Id': tenantId,
        },
        skipCancellation: true,
      },
    )
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = e.message || 'Error searching form entries'
  }
  return response
}

// A by-column filter: only entries whose `columnName` equals `columnValue`.
// Column names may be the field label, physical column name or jsonId.
export type FormEntryColumnFilter = {
  columnName: string
  columnValue: string
}

// Loads `columnName` from a master form's entries (POST
// /form/{id}/entry/by-column), keeping only the entries that match every
// filter (e.g. Expenses where Category = Travel):
// { columnName: 'Expenses', filters: [{ columnName: 'Category', columnValue: 'Travel' }] }
// A 404 means no entry matched, so it is returned as an empty list.
const getFormEntriesByColumn = async (
  formId: string,
  columnName: string,
  filters: FormEntryColumnFilter[] = [],
  tenantIdOverride?: string,
  // Set to get the matching entry rows instead of the column's distinct values.
  columnValue?: string,
) => {
  const response: any = { data: null, error: '' }
  try {
    // The portal's tenant on a portal page, else the app session's
    const tenantId = tenantIdOverride || getCurrentFormUser().tenantId
    const payload: {
      columnName: string
      columnValue?: string
      filters?: FormEntryColumnFilter[]
    } = { columnName }
    if (columnValue) payload.columnValue = columnValue
    if (filters.length > 0) payload.filters = filters
    const { data, status } = await axiosV6.post(
      `/form/${formId}/entry/by-column`,
      payload,
      {
        headers: {
          'X-Tenant-Id': tenantId,
        },
        skipCancellation: true,
      },
    )
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e: any) {
    if (e?.response?.status === 404) {
      response.data = { entries: [] }
      return response
    }
    console.error(e)
    response.error =
      e?.response?.data?.message ||
      e?.message ||
      'Error fetching form entries by column'
  }
  return response
}

const getForms = async (payload: any) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.post('/form/all', payload, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (status !== 200) throw new Error('Invalid status code')

    // The payload usually comes back as a JSON string from backend in some cases
    // but axios might have already parsed it if it's JSON.
    // Based on previous patterns in the project, we'll return data directly.
    // Parse string responses if found, consistent with other API patterns
    response.data = typeof data === 'string' ? JSON.parse(data) : data
  } catch (e) {
    console.error(e)
    response.error = 'Error fetching forms'
  }
  return response
}

const deleteForm = async (id: string) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.delete(`/form/${id}`, {
      headers: {
        'X-Tenant-Id': tenantId,
      },
    })
    if (![200, 201, 202, 204].includes(status))
      throw new Error(`Invalid status code ${status}`)
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = e.message || 'Error deleting form'
  }
  return response
}

const uploadMasterFile = async (payload: any) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    const { data, status } = await axiosV6.post(
      '/form/uploadMasterFile',
      payload,
      {
        headers: {
          'Accept': 'text/plain',
          'Content-Type': 'multipart/form-data',
          'X-Tenant-Id': tenantId,
        },
      },
    )
    if (status !== 200) throw new Error('Invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = e.message || 'Error uploading master file'
  }
  return response
}

const saveFormEntry = async (
  formId: string,
  entryId: number | string = '00000000-0000-0000-0000-000000000000',
  payload: any,
) => {
  const response: any = { data: null, error: '' }
  try {
    const store = authUserStore.getState()
    const tenantId = store.session?.tenantId || ''
    let fieldsData = payload
    if (typeof payload === 'string') {
      try {
        fieldsData = JSON.parse(payload)
      } catch {
        fieldsData = payload
      }
    }
    const bodyObject =
      fieldsData && typeof fieldsData === 'object' && 'fields' in fieldsData
        ? fieldsData
        : { fields: fieldsData }
    const bodyData = JSON.stringify(bodyObject)
    const { data, status } = await axiosV6.post(
      `/form/${formId}/entry/${entryId}`,
      bodyData,
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Tenant-Id': tenantId,
        },
      },
    )
    if (![200, 201, 202].includes(status)) {
      throw new Error(`Invalid status code ${status}`)
    }
    response.data = data
  } catch (e: any) {
    console.error('[formApi.saveFormEntry] Failed:', e)
    response.error =
      e.response?.data?.message || e.message || 'Error saving form entry'
  }
  return response
}

const formApi = {
  createForm,
  deleteForm,
  deleteFormEntry,
  permanentlyDeleteFormEntry,
  restoreFormEntry,
  listAllForms,
  saveFormEntry,
  searchFormEntries,
  updateForm,
  uploadMasterFile,
  getFormDataById,
  getFormEntries,
  getFormEntriesByColumn,
  getForms,
}

export default formApi

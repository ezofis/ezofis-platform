import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

export type ShareAccessChange = {
  action?: number
  expiresAtUtc?: string
}

/** A person a file or workflow request is shared with (the "People with access" list). */
export type ShareAccessPerson = {
  /** 0 = view only, 1 = can edit (file) / can act (request). */
  action: number
  canManage: boolean
  expiresAtUtc: string
  permission: string
  recipientEmail: string
  sharedAtUtc: string
  sharedByUserId: string
  shareId: string
  workflowInstanceId?: null | string
}

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId = store.session?.tenantId || store.identity?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

const normalizeList = (data: unknown): ShareAccessPerson[] => {
  const list = Array.isArray(data)
    ? data
    : Array.isArray((data as { data?: unknown })?.data)
      ? ((data as { data: unknown[] }).data as unknown[])
      : []
  return list as ShareAccessPerson[]
}

export const listItemShares = async (payload: {
  itemId: string
  repositoryId: string
}): Promise<ShareAccessPerson[]> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    skipCancellation: true,
    url: `/repositories/${payload.repositoryId}/items/${payload.itemId}/shares`,
  })
  return normalizeList(data)
}

export const listInstanceShares = async (
  instanceId: string,
): Promise<ShareAccessPerson[]> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    skipCancellation: true,
    url: `/workflows/instances/${instanceId}/shares`,
  })
  return normalizeList(data)
}

export const updateItemShare = async (
  shareId: string,
  change: ShareAccessChange,
): Promise<ShareAccessPerson> => {
  const { data } = await axiosV6({
    data: change,
    headers: tenantHeaders(),
    method: 'PATCH',
    skipCancellation: true,
    url: `/repositories/share/${shareId}`,
  })
  return data as ShareAccessPerson
}

export const updateInstanceShare = async (
  instanceId: string,
  shareId: string,
  change: ShareAccessChange,
): Promise<ShareAccessPerson> => {
  const { data } = await axiosV6({
    data: change,
    headers: tenantHeaders(),
    method: 'PATCH',
    skipCancellation: true,
    url: `/workflows/instances/${instanceId}/shares/${shareId}`,
  })
  return data as ShareAccessPerson
}

export const revokeItemShare = async (shareId: string): Promise<void> => {
  await axiosV6({
    headers: tenantHeaders(),
    method: 'DELETE',
    skipCancellation: true,
    url: `/repositories/share/${shareId}`,
  })
}

export const revokeInstanceShare = async (
  instanceId: string,
  shareId: string,
): Promise<void> => {
  await axiosV6({
    headers: tenantHeaders(),
    method: 'DELETE',
    skipCancellation: true,
    url: `/workflows/instances/${instanceId}/shares/${shareId}`,
  })
}

/** The message the API sent back for a failed call, or the fallback. */
export const shareErrorMessage = (error: unknown, fallback: string) => {
  const data = (error as { response?: { data?: unknown } })?.response?.data
  if (typeof data === 'string' && data.trim()) return data
  const message =
    (data as { error?: string; message?: string } | undefined)?.error ||
    (data as { message?: string } | undefined)?.message
  return message || fallback
}

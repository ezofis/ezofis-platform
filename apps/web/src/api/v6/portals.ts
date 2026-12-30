import type { AxiosRequestConfig } from 'axios'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/** A portal as Settings sees it. `record` is the settings the portal pages read. */
export type ApiPortal = {
  etag: string
  portal_id: string
  record: Record<string, unknown>
  state: 'draft' | 'published'
  url?: string
}

export type ApiPortalLink = {
  name: string
  number: number
  url?: string
  workflow_ids: string[]
}

export type PortalIds = {
  // The hard-to-guess key of a secure link; it names the portal and its tenant
  key?: string
  tenantId?: string
  userId?: string
}

export type PortalPageExtra = {
  kind: 'content' | 'link'
  page_id: string
  settings: { markdown?: string; url?: string }
  title: string
}

const PORTALS_URL = '/portals'
// Link sharing kept its own route when the portal API replaced /portal-json
const SHARE_URL = '/portal-json/share-link'

const errorOf = (error: unknown, fallback: string) => {
  const err = error as { response?: { data?: { message?: unknown } } }
  console.error(error)
  const message = err?.response?.data?.message
  return typeof message === 'string' && message
    ? message
    : getV6ApiErrorMessage(err?.response?.data, fallback)
}

const request = async <T>(
  config: AxiosRequestConfig & { skipCancellation?: boolean },
  fallback: string,
): Promise<{ data: T | null; error: string; status?: number }> => {
  try {
    const { data } = await axiosV6({ skipCancellation: true, ...config })
    return { data: data as T, error: '' }
  } catch (error: unknown) {
    const status = (error as { response?: { status?: number } })?.response
      ?.status
    return { data: null, error: errorOf(error, fallback), status }
  }
}

const ifMatch = (etag: string) => ({ 'If-Match': `"${etag}"` })

export const listMyPortals = () =>
  request<{ portals: ApiPortal[] }>(
    {
      method: 'GET',
      params: { include: 'record', mine: true },
      url: PORTALS_URL,
    },
    'Failed to load portals',
  )

export const listMyPortalLinks = () =>
  request<{ portals: ApiPortalLink[] }>(
    { method: 'GET', url: `${PORTALS_URL}/links` },
    'Failed to load portal links',
  )

export const createPortal = (name: string, record: object) =>
  request<{ etag: string; portal: { portal_id: string } }>(
    { data: { name, record }, method: 'POST', url: PORTALS_URL },
    'Failed to create the portal',
  )

export const updatePortal = (
  portalId: string,
  etag: string,
  name: string,
  record: object,
) =>
  request<{ etag: string }>(
    {
      data: { name, record },
      headers: ifMatch(etag),
      method: 'PATCH',
      url: `${PORTALS_URL}/${portalId}`,
    },
    'Failed to save the portal',
  )

export const deletePortal = (portalId: string, etag: string) =>
  request<{ deleted: boolean }>(
    {
      headers: ifMatch(etag),
      method: 'DELETE',
      url: `${PORTALS_URL}/${portalId}`,
    },
    'Failed to delete the portal',
  )

// Settings saves portals as it always has, so it publishes despite open issues
export const publishPortal = (portalId: string, etag: string) =>
  request<{ etag: string }>(
    {
      headers: ifMatch(etag),
      method: 'POST',
      params: { allow_issues: true },
      url: `${PORTALS_URL}/${portalId}/publish`,
    },
    'Failed to publish the portal',
  )

export const unpublishPortal = (portalId: string, etag: string) =>
  request<{ etag: string }>(
    {
      headers: ifMatch(etag),
      method: 'POST',
      url: `${PORTALS_URL}/${portalId}/unpublish`,
    },
    'Failed to unpublish the portal',
  )

/** One published portal, read without sign-in (or a draft with its preview token). */
export const getPublicPortal = (
  portalId: string,
  ids: PortalIds,
  preview?: string,
) =>
  request<{ pages: PortalPageExtra[]; record: Record<string, unknown> }>(
    {
      headers: ids.tenantId ? { 'X-Tenant-Id': ids.tenantId } : undefined,
      method: 'GET',
      params: ids.key
        ? { key: ids.key, preview }
        : {
            portalId,
            preview,
            tenantId: ids.tenantId,
            userId: ids.userId || undefined,
          },
      url: `${PORTALS_URL}/public`,
    },
    'Failed to load the portal',
  )

export type PortalLinkShareResult = { failed: string[]; sent: string[] }

// Emails the link of one of the signed-in user's own portals
export const sharePortalLink = async (payload: {
  message: string
  portalId: number
  recipients: string[]
}) => {
  const response: { data: PortalLinkShareResult | null; error: string } = {
    data: null,
    error: '',
  }

  try {
    const { data } = await axiosV6({
      data: payload,
      method: 'POST',
      skipCancellation: true,
      url: SHARE_URL,
    })
    response.data = {
      failed: Array.isArray(data?.failed) ? data.failed : [],
      sent: Array.isArray(data?.sent) ? data.sent : [],
    }
  } catch (error: unknown) {
    const err = error as { response?: { data?: unknown } }
    console.error(error)
    response.error = getV6ApiErrorMessage(
      err?.response?.data,
      'Failed to share the portal link',
    )
  }

  return response
}

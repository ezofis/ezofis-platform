import { getV6ApiBaseUrl } from '@/api/axios'
import authUserStore from '@/stores/authUserStore'

// Previews read files from two kinds of address: a local blob (the file was
// downloaded first) or, for large files, the API itself (read a range at a
// time). The API answers 401 unless the request carries the sign-in token, so
// every fetch / pdf.js load of a preview file goes through these helpers.

const isApiUrl = (url: string) => {
  if (!url || url.startsWith('blob:') || url.startsWith('data:')) return false
  const base = getV6ApiBaseUrl().replace(/\/+$/, '')
  if (!base) return false
  try {
    const target = new URL(url, globalThis.location?.href)
    const api = new URL(base, globalThis.location?.href)
    const apiPath = `${api.pathname.replace(/\/+$/, '')}/`
    return (
      target.origin === api.origin &&
      (`${target.pathname}/`.startsWith(apiPath) || apiPath === '/')
    )
  } catch {
    return false
  }
}

/** Sign-in headers when the URL is our own API, otherwise undefined. */
export const authHeadersFor = (
  url: string,
): Record<string, string> | undefined => {
  if (!isApiUrl(url)) return undefined
  const store = authUserStore.getState()
  const token = store.identity?.accessToken
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (tenantId) headers['X-Tenant-Id'] = String(tenantId)
  return Object.keys(headers).length > 0 ? headers : undefined
}

/** fetch() for a preview file, with the token when it comes from the API. */
export const fetchPreviewFile = (url: string) => {
  const headers = authHeadersFor(url)
  return headers ? fetch(url, { headers }) : fetch(url)
}

/**
 * pdf.js source for a preview file: a local blob is read in one go; an API
 * address is read with the token, a range at a time.
 */
export const pdfSourceFor = (url: string) => {
  const httpHeaders = authHeadersFor(url)
  return httpHeaders
    ? { disableRange: false, disableStream: false, httpHeaders, url }
    : { disableRange: true, disableStream: true, url }
}

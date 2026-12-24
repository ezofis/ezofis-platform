import { queryOptions } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { axiosV6 } from '@/api/axios'

/** GET /form-link/{formId}: a form's shared link settings (form editors only). */
export type FormLinkSettings = {
  closed: boolean
  closedReason: null | string
  /** yyyy-MM-dd, or null for no last day. */
  closeOn: null | string
  enabled: boolean
  entries: number
  entriesByVia: Record<string, number>
  formId: string
  /** The link's secret; part of the link. A new key stops the old link. */
  key: string
  maxEntries: null | number
  tenantId: null | string
  thanksMessage: null | string
}

export type FormLinkUpdate = {
  closeOn: null | string
  enabled: boolean
  maxEntries: null | number
  newKey?: boolean
  thanksMessage: null | string
}

/** How an entry came in through a form's shared link. */
export type FormLinkVia = 'Embedded' | 'Link'

/** GET /form-link/public/{formId}: what the link's page gets (no sign-in). */
export type PublicForm = {
  closed: boolean
  closedReason: null | string
  description: null | string
  formJson: unknown
  id: string
  layout: null | string
  name: string
  thanksMessage: null | string
}

const enc = encodeURIComponent

export const getFormLink = async (formId: string) =>
  (await axiosV6.get<FormLinkSettings>(`/form-link/${enc(formId)}`)).data

export const saveFormLink = async (formId: string, body: FormLinkUpdate) =>
  (await axiosV6.put<FormLinkSettings>(`/form-link/${enc(formId)}`, body)).data

/** Entry id → Link or Embedded, for entries sent through the shared link. */
export const getFormLinkSources = async (formId: string) =>
  (
    await axiosV6.get<Record<string, FormLinkVia>>(
      `/form-link/${enc(formId)}/sources`,
    )
  ).data

export const formLinkQueryOptions = (formId: string) =>
  queryOptions({
    enabled: Boolean(formId),
    queryKey: ['form-link', formId],
    retry: false,
    queryFn: () => getFormLink(formId),
  })

export const formLinkSourcesQueryOptions = (formId: string) =>
  queryOptions({
    enabled: Boolean(formId),
    queryKey: ['form-link-sources', formId],
    retry: false,
    staleTime: 30 * 1000,
    queryFn: () => getFormLinkSources(formId),
  })

/** Calls from the link's page: never signed in, the organization comes from the link. */
const publicConfig = (tenantId: string, key: string) => ({
  headers: { 'X-Tenant-Id': tenantId },
  params: { k: key },
  skipAuthToken: true,
})

export const getPublicForm = async (
  tenantId: string,
  formId: string,
  key: string,
) =>
  (
    await axiosV6.get<PublicForm>(
      `/form-link/public/${enc(formId)}`,
      publicConfig(tenantId, key),
    )
  ).data

export const sendPublicEntry = async (
  tenantId: string,
  formId: string,
  key: string,
  fields: Record<string, unknown>,
  via: FormLinkVia,
) =>
  (
    await axiosV6.post<{ entryId: string }>(
      `/form-link/public/${enc(formId)}/entries`,
      { fields, via },
      publicConfig(tenantId, key),
    )
  ).data

/** The page address for a form's shared link. */
export const formLinkUrl = (
  tenantId: string,
  formId: string,
  key: string,
  options: { embed?: boolean; title?: boolean } = {},
) => {
  const url = new URL(
    `/f/${enc(tenantId)}/${enc(formId)}`,
    globalThis.location?.origin || 'https://example.com',
  )
  url.searchParams.set('k', key)
  if (options.embed) url.searchParams.set('embed', '1')
  if (options.embed && options.title === false)
    url.searchParams.set('title', '0')
  return url.toString()
}

/** The API's `{ error }` text, or the fallback. */
export const formLinkError = (error: unknown, fallback: string) =>
  (isAxiosError<{ error?: string }>(error) && error.response?.data?.error) ||
  fallback

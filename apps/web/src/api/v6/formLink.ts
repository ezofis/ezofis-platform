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
  /** The saved form has a file upload field, so it needs a folder for the files. */
  hasFileFields: boolean
  /** The link's secret; part of the link. A new key stops the old link. */
  key: string
  maxEntries: null | number
  /** People sign in (Google, Microsoft or an emailed code) before the form opens. */
  requireSignIn: boolean
  tenantId: null | string
  thanksMessage: null | string
  /** The folder (repository) uploaded files go to. */
  uploadFolderId: null | string
}

/** How an entry came in, and the sender's email when they signed in. */
export type FormLinkSource = { email: null | string; via: FormLinkVia }

export type FormLinkUpdate = {
  closeOn: null | string
  enabled: boolean
  maxEntries: null | number
  newKey?: boolean
  requireSignIn: boolean
  thanksMessage: null | string
  uploadFolderId: null | string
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
  /** Sign in first; formJson is null until then. */
  needsSignIn: boolean
  signedInAs: null | string
  /** False when no folder is set: file fields are left out. */
  takesFiles: boolean
  thanksMessage: null | string
}

/** Which form link a visitor's call is for, and who they are on it. */
export type PublicFormLink = {
  formId: string
  key: string
  /** Random id of the open page: files sent without sign-in belong to it. */
  page?: string
  /** From signing in on the form; opens this form only. */
  pass?: null | string
  tenantId: string
}

const enc = encodeURIComponent

export const getFormLink = async (formId: string) =>
  (await axiosV6.get<FormLinkSettings>(`/form-link/${enc(formId)}`)).data

export const saveFormLink = async (formId: string, body: FormLinkUpdate) =>
  (await axiosV6.put<FormLinkSettings>(`/form-link/${enc(formId)}`, body)).data

/** Entry id → how it came in, for entries sent through the shared link. */
export const getFormLinkSources = async (formId: string) =>
  (
    await axiosV6.get<Record<string, FormLinkSource>>(
      `/form-link/${enc(formId)}/sources`,
    )
  ).data

/** Ids of the forms whose link is on, or that have entries sent through it. */
export const getSharedFormIds = async () =>
  (await axiosV6.get<string[]>('/form-link/shared')).data

export const sharedFormIdsQueryOptions = () =>
  queryOptions({
    queryFn: getSharedFormIds,
    queryKey: ['form-link-shared'],
    retry: false,
    // A form may have been shared since the list was last open.
    staleTime: 0,
  })

export const formLinkQueryOptions = (formId: string) =>
  queryOptions({
    enabled: Boolean(formId),
    queryKey: ['form-link', formId],
    retry: false,
    // The form may have gained a file field since the window was last open.
    staleTime: 0,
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

/** Calls from the link's page: never the EZOFIS user's sign-in, the organization comes from the link. */
const publicConfig = ({ key, page, pass, tenantId }: PublicFormLink) => ({
  headers: {
    'X-Tenant-Id': tenantId,
    ...(page ? { 'X-Form-Page': page } : {}),
    ...(pass ? { 'X-Form-Pass': pass } : {}),
  },
  params: { k: key },
  skipAuthToken: true,
})

const publicUrl = (link: PublicFormLink, path = '') =>
  `/form-link/public/${enc(link.formId)}${path}`

export const getPublicForm = async (link: PublicFormLink) =>
  (await axiosV6.get<PublicForm>(publicUrl(link), publicConfig(link))).data

export const sendPublicEntry = async (
  link: PublicFormLink,
  fields: Record<string, unknown>,
  via: FormLinkVia,
) =>
  (
    await axiosV6.post<{ entryId: string }>(
      publicUrl(link, '/entries'),
      { fields, via },
      publicConfig(link),
    )
  ).data

export const sendPublicFile = async (
  link: PublicFormLink,
  fieldId: string,
  file: File,
) => {
  const config = publicConfig(link)
  const body = new FormData()
  body.append('file', file)
  body.append('fieldId', fieldId)
  return (
    await axiosV6.post<{ fileName: string; fileSize: number; itemId: string }>(
      publicUrl(link, '/files'),
      body,
      // Two files can go up at the same time.
      {
        ...config,
        headers: { ...config.headers, 'Content-Type': 'multipart/form-data' },
        skipCancellation: true,
      },
    )
  ).data
}

export const sendFormCode = async (link: PublicFormLink, email: string) => {
  await axiosV6.post(
    publicUrl(link, '/sign-in/code'),
    { email },
    publicConfig(link),
  )
}

export const verifyFormCode = async (
  link: PublicFormLink,
  email: string,
  code: string,
) =>
  (
    await axiosV6.post<{ pass: string }>(
      publicUrl(link, '/sign-in/code/verify'),
      { code, email },
      publicConfig(link),
    )
  ).data.pass

export const signInToFormWith = async (
  link: PublicFormLink,
  proof: {
    accessToken?: string
    email: string
    idToken?: string
    provider: 'google' | 'microsoft'
  },
) =>
  (
    await axiosV6.post<{ pass: string }>(
      publicUrl(link, '/sign-in/social'),
      proof,
      publicConfig(link),
    )
  ).data.pass

/** The form asks people to sign in and this visitor has not, or their pass is too old. */
export const isFormSignInError = (error: unknown) =>
  isAxiosError<{ code?: string }>(error) &&
  error.response?.data?.code === 'sign_in_required'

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

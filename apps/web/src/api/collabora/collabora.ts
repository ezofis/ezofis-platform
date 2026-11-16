import axios from 'axios'
import authUserStore from '../../stores/authUserStore'
import { axiosV6 } from '../axios'

/**
 * Talks to the shared Collabora/WOPI host (a separate service from the V6
 * backend). Uploading goes through the V6 API (`/viewer/upload`, signed in),
 * which holds the viewer's caller key. After that the browser only ever
 * presents the per-file `token` it got back: as `access_token` on WOPI and
 * download calls. No request/response encryption.
 */
const DEFAULT_COLLABORA_API_URL = 'https://collabora-2wf8.onrender.com'
const DEFAULT_COLLABORA_VIEWER_URL =
  'https://ez-officeviewer-app.graycoast-78e47e4a.southindia.azurecontainerapps.io/browser/dist/cool.html'

const COLLABORA_API_URL = (
  String(import.meta.env?.VITE_COLLABORA_API_URL || '').trim() ||
  DEFAULT_COLLABORA_API_URL
).replace(/\/$/, '')

/**
 * Host used to build WOPISrc — fetched by the Collabora Online server
 * itself, not the browser. In local dev, Collabora usually runs in Docker,
 * where "localhost" resolves to the container, not the host machine, so
 * this must point at host.docker.internal instead of VITE_COLLABORA_API_URL.
 * In production both are the same public URL, so this var is optional and
 * falls back to VITE_COLLABORA_API_URL.
 */
const COLLABORA_WOPI_HOST_URL = (
  String(import.meta.env?.VITE_COLLABORA_WOPI_HOST_URL || '').trim() ||
  COLLABORA_API_URL
).replace(/\/$/, '')

const COLLABORA_VIEWER_URL_RAW =
  String(import.meta.env?.VITE_COLLABORA_VIEWER_URL || '').trim() ||
  DEFAULT_COLLABORA_VIEWER_URL

const collaboraAxios = axios.create({
  baseURL: COLLABORA_API_URL,
})

/** Guards against the legacy bug where the viewer URL was missing its scheme. */
const withScheme = (url: string) => {
  if (!url) return url
  return /^https?:\/\//i.test(url) ? url : `https://${url}`
}

export interface CollaboraUploadResult {
  fileId: string
  token: string
}

export const uploadDocumentToCollabora = async (
  blob: Blob,
  fileName: string,
): Promise<CollaboraUploadResult> => {
  const lower = fileName.toLowerCase()
  const mimeType = lower.endsWith('.docx')
    ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    : lower.endsWith('.doc')
      ? 'application/msword'
      : lower.endsWith('.xlsx')
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : lower.endsWith('.xls')
          ? 'application/vnd.ms-excel'
          : lower.endsWith('.pptx')
            ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            : lower.endsWith('.ppt')
              ? 'application/vnd.ms-powerpoint'
              : lower.endsWith('.csv')
                ? 'text/csv'
                : lower.endsWith('.rtf')
                  ? 'application/rtf'
                  : blob.type || 'application/octet-stream'

  const typedBlob =
    blob.type && blob.type === mimeType
      ? blob
      : new Blob([blob], { type: mimeType })
  const formData = new FormData()
  formData.append('document', typedBlob, fileName)

  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  const { data } = await axiosV6({
    data: formData,
    headers: { 'Content-Type': 'multipart/form-data', 'X-Tenant-Id': tenantId },
    method: 'POST',
    // Opening a Word file for editing uploads it twice at once (the preview
    // viewer re-uploads when it switches to edit, and the editor uploads too).
    // Without this the shared "cancel the earlier identical request" rule
    // aborts the editor's upload and it shows "Couldn't open the document editor".
    skipCancellation: true,
    url: '/viewer/upload',
  })

  return {
    fileId: String(data.fileId),
    token: String(data.token),
  }
}

export const buildWopiSrc = (fileId: string) =>
  `${COLLABORA_WOPI_HOST_URL}/wopi/files/${fileId}`

export const buildViewerUrl = ({
  accessToken,
  permission = 'readonly',
  postMessageOrigin,
  ui = 'compact',
  wopiSrc,
}: {
  accessToken?: string
  permission?: 'edit' | 'readonly'
  postMessageOrigin?: string
  ui?: 'classic' | 'compact'
  wopiSrc: string
}) => {
  const viewerUrl = withScheme(COLLABORA_VIEWER_URL_RAW)
  let url = `${viewerUrl}?WOPISrc=${encodeURIComponent(wopiSrc)}&ui=${ui}&permission=${permission}`
  if (accessToken) {
    url += `&access_token=${encodeURIComponent(accessToken)}`
  }
  const origin =
    postMessageOrigin ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  if (origin) {
    url += `&PostMessageOrigin=${encodeURIComponent(origin)}`
  }
  return url
}

export const downloadEditedDocument = async (
  fileId: string,
  fileType: string,
  token: string,
): Promise<Blob> => {
  const isPdf = String(fileType || '').toLowerCase() === 'pdf'

  if (!isPdf) {
    const { data } = await collaboraAxios.get(
      `/wopi/files/${fileId}/contents`,
      {
        params: { access_token: token },
        responseType: 'blob',
      },
    )
    return data
  }

  const { data } = await collaboraAxios.get(`/files/${fileId}/pdf`, {
    params: { access_token: token },
    responseType: 'blob',
  })
  return data
}

/** The viewer's current Version (file modified time) for this file, or null if unknown. */
export const getWopiFileVersion = async (
  fileId: string,
  token: string,
): Promise<null | string> => {
  try {
    const { data } = await collaboraAxios.get(`/wopi/files/${fileId}`, {
      params: { access_token: token },
    })
    return data?.Version == null ? null : String(data.Version)
  } catch {
    return null
  }
}

/**
 * Downloads the edited file after a save. Collabora tells the page "saved"
 * (Action_Save_Resp) before its upload to the viewer has finished, so
 * downloading at once can return the old file or a half-written one. Waits
 * until the viewer reports a newer Version than `previousVersion`, then
 * downloads. If the version never changes (e.g. nothing to store), falls back
 * to the current file. Never returns an empty file.
 */
export const downloadSavedDocument = async (
  fileId: string,
  fileType: string,
  token: string,
  previousVersion: null | string,
  attempts = 20,
): Promise<Blob> => {
  for (let i = 0; i < attempts; i++) {
    const version = await getWopiFileVersion(fileId, token)
    if (version && previousVersion && version !== previousVersion) {
      const blob = await downloadEditedDocument(fileId, fileType, token)
      if (blob.size > 0) return blob
    }
    await new Promise((r) => setTimeout(r, 750))
  }
  const blob = await downloadEditedDocument(fileId, fileType, token)
  if (blob.size === 0) throw new Error('Edited document is empty')
  return blob
}

export const fetchUpdatedPdfBlob = async (
  fileId: string,
  minVersion: number,
  token: string,
  attempts = 12,
): Promise<{ blob: Blob; version: number }> => {
  for (let i = 0; i < attempts; i++) {
    const { data } = await collaboraAxios.get(`/files/${fileId}/pdf-base64`, {
      params: { access_token: token },
    })
    if (data.version > minVersion) {
      const bytes = Uint8Array.from(atob(data.base64), (c) => c.charCodeAt(0))
      return {
        blob: new Blob([bytes], { type: 'application/pdf' }),
        version: data.version,
      }
    }
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error('Updated PDF did not appear in time')
}

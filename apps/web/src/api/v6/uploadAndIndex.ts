import authUserStore from '../../stores/authUserStore'
import { axiosV6, getV6ApiBaseUrl } from '../axios'
import { rememberRemoteFileSize } from '@/lib/largeUpload/pdfSource'

export interface DocumentIntelligentAgentResponse {
  document_intelligent_result: DocumentIntelligentResult
}

export interface DocumentIntelligentCandidate {
  repository_id: string
  repository_name: string
  score: number
  keywords?: string[]
  rationale?: string
}

export interface DocumentIntelligentResult {
  candidates: DocumentIntelligentCandidate[]
  repository_id: string | null
  repository_name: string | null
  confidence_score?: number
  keywords?: string[]
  ocr_text?: string
  rationale?: string
  source_reference?: string
}

export interface OcrFieldResult {
  name: string
  type: string
  value: string
  status?: string
}

export interface UploadWithOcrResult {
  fileId: string
  fileName: string
  filePath: string
  ocrFieldList: OcrFieldResult[]
  ocrJson: string
  repositoryId: string
}

export function parseApiError(errData: unknown): string {
  if (!errData) return ''
  if (typeof errData === 'string') return errData
  if (typeof errData === 'object') {
    const obj = errData as Record<string, unknown>
    if (typeof obj.error === 'string') return obj.error
    if (typeof obj.message === 'string') return obj.message
    try {
      return JSON.stringify(obj)
    } catch {
      return String(obj)
    }
  }
  return String(errData)
}

const getTenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

interface UploadWithOcrParams {
  file: File
  repositoryId: string
  fields?: string[]
  filename?: string
  // Full repository field set (name -> current value, '' if unfilled) —
  // see buildRepoMetadata in fieldRendering.ts.
  metadata?: Record<string, string>
  // The already-extracted results from an earlier uploadForOcr call on this
  // same file. When present, sent as the `fields` payload instead of the
  // bare "Name,TYPE" hint strings — the hint strings only carry names, so
  // the backend has nothing to echo back for value/type. ocrJson/ocrText
  // are forwarded too so the backend doesn't have to run OCR again.
  ocrFieldList?: { name?: string; type?: string | null; value?: string }[]
  ocrJson?: string
  ocrText?: string
  signal?: AbortSignal
}

// Pre-ticket upload for the normal (non-AP-Agent) workflow flow — see the
// "Normal Workflow — Frontend Integration Guide" (PR #40, Aug 2026).
// Stages the file (temp/monitor + stage table), runs OCR, and returns a
// fileId to be passed as `stagedFiles` on POST /Workflows/{id}/start/json.
const uploadWithOcr = async ({
  fields,
  file,
  filename,
  metadata,
  ocrFieldList,
  ocrJson,
  ocrText,
  repositoryId,
  signal,
}: UploadWithOcrParams) => {
  const response: { data: UploadWithOcrResult | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const formData = new FormData()
    formData.append('file', file)
    formData.append('repositoryId', repositoryId)
    if (filename) formData.append('filename', filename)
    if (ocrFieldList && ocrFieldList.length > 0) {
      formData.append('fields', JSON.stringify(ocrFieldList))
    } else if (fields && fields.length > 0) {
      formData.append('fields', JSON.stringify(fields))
    }
    if (ocrJson) formData.append('ocrJson', ocrJson)
    if (ocrText) formData.append('ocrText', ocrText)
    if (metadata) formData.append('metadata', JSON.stringify(metadata))

    const { data, status } = await axiosV6({
      data: formData,
      headers: {
        ...getTenantHeaders(),
        'Content-Type': 'multipart/form-data',
      },
      method: 'POST',
      signal,
      url: '/uploadAndIndex/uploadWithOcr',
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data as UploadWithOcrResult
  } catch (e: unknown) {
    const err = e as {
      message?: string
      name?: string
      response?: { data?: string }
    }
    if (err?.name !== 'CanceledError' && !signal?.aborted) {
      console.error(e)
    }
    response.error =
      err?.name === 'CanceledError' || signal?.aborted
        ? 'Upload cancelled'
        : err?.response?.data || err?.message || 'error uploading file'
  }
  return response
}

export interface BulkUploadFileResult {
  error: string | null
  fileId: string
  fileName: string
  filePath: string
  ocrFieldList: OcrFieldResult[]
  ocrJson: string
  repositoryId: string
  status: 'Queued'
  succeeded: boolean
}

export interface BulkUploadJobStatus {
  errorMessage: string | null
  files: JobStatusFileEntry[]
  hangfireState: HangfireState
  isTerminal: boolean
  jobId: string
  ocrCompleted: number
  ocrFailed: number
  ocrPending: number
  repositoryId: string
}

export interface BulkUploadResponse {
  failed: number
  files: BulkUploadFileResult[]
  jobId: string
  message: string
  repositoryId: string
  succeeded: number
}

export type HangfireState = 'Enqueued' | 'Failed' | 'Processing' | 'Succeeded'

// Confirmed against a real PUT /uploadAndIndex/index/{fileId} request body.
export interface IndexStageFileRequest {
  fields: IndexStageFileRequestField[]
  itemId: string | null
  ocrResult: unknown | null
  repositoryId: string | null
  status: 'Indexing'
}

export interface IndexStageFileRequestField {
  name: string
  type: string
  value: string
}

export interface IndexStageFileResponse {
  [key: string]: unknown
  fileName: string
  itemId: string
  filePath?: string
}

export interface JobStatusFileEntry {
  error: string | null
  fileId: string
  fileName: string
  status: StageFileStatus
}

// Confirmed against a real POST /uploadAndIndex/load/{fileId} response.
export interface LoadStageFileField {
  name: string
  type: string
  value: string
}

export interface LoadStageFileResponse {
  [key: string]: unknown
  error: string | null
  fields: LoadStageFileField[]
  id: string
  name: string
  status: StageFileStatus
  archivePath?: string
  createdAt?: string
  createdBy?: string
  filePath?: string
  hangfireJobId?: string | null
  isDeleted?: boolean
  isVerified?: boolean
  itemId?: string
  modifiedAt?: string
  modifiedBy?: string
  promotedItemId?: string | null
  repository?: { id: string; value: string }
  size?: number
  tenantId?: string
  totalPage?: number
  uploadedFrom?: string
  workspace?: { id: string; value: string }
}

// The response groups staged files under `data[].value` (grouping key is an
// empty string when no grouping is applied), plus a `meta` pagination block.
export interface StageFileListGroup {
  key: string
  value: StageFileSummary[]
}

export interface StageFileListResponse {
  data: StageFileListGroup[]
  meta: {
    currentPage: number
    itemsPerPage: number
    totalItems: number
  }
}

export type StageFileStatus =
  | 'ARCHIVED'
  | 'OCR'
  | 'OCRFailed'
  | 'PendingOCR'
  | 'Queued'

// Confirmed against a real POST /uploadAndIndex/index/all response.
export interface StageFileSummary {
  [key: string]: unknown
  id: string
  name: string
  status: StageFileStatus
  createdAt?: string
  downloadUrl?: string | null
  fileId?: string
  filePath?: string
  fileType?: string
  fileUrl?: string | null
  promotedItemId?: string | null
  repositoryId?: string
  repositoryName?: string
  size?: number
}

interface BulkUploadParams {
  files: File[]
  repositoryId: string
  fields?: string[]
  ocrType?: string
  pageNo?: string
  validateType?: string
}

const bulkUpload = async ({
  fields,
  files,
  ocrType,
  pageNo,
  repositoryId,
  validateType,
}: BulkUploadParams) => {
  const response: { data: BulkUploadResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const formData = new FormData()
    files.forEach((file) => formData.append('files', file, file.name))
    formData.append('repositoryId', repositoryId)
    // Swagger declares `fields` as a single array-typed parameter — send
    // one JSON-stringified array, not repeated same-name parts.
    if (fields && fields.length > 0) {
      formData.append('fields', JSON.stringify(fields))
    }
    if (pageNo) formData.append('pageNo', pageNo)
    if (ocrType) formData.append('ocrType', ocrType)
    if (validateType) formData.append('validateType', validateType)

    const { data, status } = await axiosV6({
      data: formData,
      headers: { ...getTenantHeaders(), 'Content-Type': 'multipart/form-data' },
      method: 'POST',
      url: '/uploadAndIndex/bulkUpload',
    })
    if (status !== 200 && status !== 201 && status !== 202) {
      throw new Error('invalid status code')
    }
    response.data = data as BulkUploadResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error uploading files'
  }
  return response
}

const getBulkUploadJobStatus = async (jobId: string) => {
  const response: { data: BulkUploadJobStatus | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: { ...getTenantHeaders() },
      method: 'GET',
      url: `/uploadAndIndex/bulkUpload/jobs/${jobId}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as BulkUploadJobStatus
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching job status'
  }
  return response
}

interface ListStagedFilesParams {
  repositoryId: string
  currentPage?: number
  itemsPerPage?: number
  mode?: string
}

// Confirmed request body shape for POST /uploadAndIndex/index/all.
const listStagedFiles = async ({
  currentPage = 1,
  itemsPerPage = 50,
  mode = 'browse',
  repositoryId,
}: ListStagedFilesParams) => {
  const response: {
    data: StageFileSummary[] | null
    error: string
    totalItems: number
  } = {
    data: null,
    error: '',
    totalItems: 0,
  }
  try {
    const { data, status } = await axiosV6({
      data: { currentPage, itemsPerPage, mode, repositoryId },
      headers: { ...getTenantHeaders() },
      method: 'POST',
      url: '/uploadAndIndex/index/all',
    })
    if (status !== 200) throw new Error('invalid status code')
    const payload = data as Record<string, unknown> | StageFileSummary[]
    if (
      payload &&
      typeof payload === 'object' &&
      !Array.isArray(payload) &&
      typeof (payload as { meta?: { totalItems?: number } }).meta
        ?.totalItems === 'number'
    ) {
      response.totalItems = (
        payload as { meta: { totalItems: number } }
      ).meta.totalItems
    }
    if (Array.isArray(payload)) {
      response.data = payload
      response.totalItems = payload.length
    } else if (
      payload &&
      typeof payload === 'object' &&
      Array.isArray((payload as { data?: unknown }).data)
    ) {
      const dataArray = (payload as { data: unknown[] }).data
      const first = dataArray[0]
      if (
        first &&
        typeof first === 'object' &&
        'value' in first &&
        Array.isArray((first as { value?: unknown }).value)
      ) {
        response.data = (dataArray as { value?: StageFileSummary[] }[]).flatMap(
          (group) => group.value ?? [],
        )
      } else {
        response.data = dataArray as StageFileSummary[]
      }
    } else if (
      payload &&
      typeof payload === 'object' &&
      Array.isArray((payload as { items?: unknown }).items)
    ) {
      response.data = (payload as { items: StageFileSummary[] }).items
    } else if (
      payload &&
      typeof payload === 'object' &&
      Array.isArray((payload as { content?: unknown }).content)
    ) {
      response.data = (payload as { content: StageFileSummary[] }).content
    }
    if (!response.totalItems && response.data) {
      response.totalItems = response.data.length
    }
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error listing staged files'
  }
  return response
}

const loadStageFile = async (fileId: string) => {
  const response: { data: LoadStageFileResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: { ...getTenantHeaders() },
      method: 'POST',
      url: `/uploadAndIndex/load/${fileId}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as LoadStageFileResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error loading staged file'
  }
  return response
}

const indexStageFile = async (
  fileId: string,
  payload: IndexStageFileRequest,
) => {
  const response: { data: IndexStageFileResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: { ...getTenantHeaders() },
      method: 'PUT',
      url: `/uploadAndIndex/index/${fileId}`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data as IndexStageFileResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as {
      message?: string
      response?: { data?: unknown; status?: number }
    }
    // A 400 carries the reason (e.g. the storage provider refused the file); never report it as success.
    response.error =
      parseApiError(err?.response?.data) ||
      err?.message ||
      'error exporting staged file'
  }
  return response
}

const updateStageFileFields = async (
  fileId: string,
  payload: IndexStageFileRequest,
) => {
  const response: { data: IndexStageFileResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: { ...getTenantHeaders() },
      method: 'PUT',
      url: `/uploadAndIndex/index/${fileId}/fields`,
    })
    if (status !== 200 && status !== 201 && status !== 204) {
      throw new Error('invalid status code')
    }
    response.data = data as IndexStageFileResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as {
      message?: string
      response?: { data?: unknown; status?: number }
    }
    response.error =
      parseApiError(err?.response?.data) ||
      err?.message ||
      'error auto-saving staged file fields'
  }
  return response
}

const deleteStagedFiles = async (payload: {
  fileIds: string[]
  repositoryId: string
}) => {
  const response: { data: unknown; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: { ...getTenantHeaders() },
      method: 'POST',
      url: '/uploadAndIndex/index/deletefiles',
    })
    if (status !== 200 && status !== 201 && status !== 204) {
      throw new Error('invalid status code')
    }
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error deleting staged files'
  }
  return response
}

const looksLikeErrorPayload = async (blob: Blob) => {
  const type = (blob.type || '').toLowerCase()
  if (
    type.includes('json') ||
    type.includes('text/html') ||
    type.includes('text/plain') ||
    type.includes('xml')
  ) {
    return true
  }
  try {
    const head = (await blob.slice(0, 64).text()).trimStart()
    return head.startsWith('{') || head.startsWith('<') || head.startsWith('[')
  } catch {
    return false
  }
}

/**
 * The API base as a full address. On a deployed site VITE_V6_BASE_URL is the relative "/api"; pdf.js
 * only sends httpHeaders (the sign-in token) for http(s) URLs, so a relative file address made it
 * read the file without the token (401) and the preview never loaded. Locally the base is already
 * absolute (http://localhost:5000/api), which is why only the deployed site was affected.
 */
const absoluteV6ApiBase = () => {
  const base = getV6ApiBaseUrl().replace(/\/$/, '')
  try {
    return new URL(base, globalThis.location?.origin).href.replace(/\/$/, '')
  } catch {
    return base
  }
}

/** URL and auth headers to read an exported document's file in place (the PDF viewer streams it). */
export function getItemFilePreviewSource(
  repositoryId: string,
  itemId: string,
  refreshKey?: number | string,
) {
  const { httpHeaders } = getStageFilePreviewSource('')
  const base = absoluteV6ApiBase()
  const bust = refreshKey ? `&v=${encodeURIComponent(String(refreshKey))}` : ''
  return {
    httpHeaders,
    url: `${base}/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/file?disposition=inline${bust}`,
  }
}

/** Authenticated file URL for a first-page preview. pdf.js streams only the bytes it needs. */
export function getStageFilePreviewSource(fileId: string) {
  const base = absoluteV6ApiBase()
  const store = authUserStore.getState()
  const token = store.identity?.accessToken
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  const httpHeaders: Record<string, string> = { Accept: '*/*' }
  if (token) httpHeaders.Authorization = `Bearer ${token}`
  if (tenantId) httpHeaders['X-Tenant-Id'] = String(tenantId)
  return {
    httpHeaders,
    url: `${base}/uploadAndIndex/files/${encodeURIComponent(fileId)}`,
  }
}

/**
 * Size and type of a remote file from a 1-byte Range request, without downloading it.
 * Null when the server does not answer with a partial response (no Range support).
 */
export async function probeRemoteFile(
  url: string,
  httpHeaders: Record<string, string>,
): Promise<null | { contentType: string; size: number }> {
  const controller = new AbortController()
  try {
    const response = await fetch(url, {
      headers: { ...httpHeaders, Range: 'bytes=0-0' },
      signal: controller.signal,
    })
    const total = response.headers.get('Content-Range')?.split('/')[1]
    if (response.status !== 206 || !total || !/^\d+$/.test(total)) return null
    // The viewer opens the same URL next: it need not ask for the size again.
    rememberRemoteFileSize(url, Number(total))
    return {
      contentType: response.headers.get('Content-Type') || '',
      size: Number(total),
    }
  } catch {
    return null
  } finally {
    // Never read the body: without Range support it would be the whole file.
    controller.abort()
  }
}

/**
 * Real size of a staged file from a 1-byte Range request (`Content-Range: bytes 0-0/<size>`).
 * The stage table stores sizes as 32-bit ints, so files over 2 GB come back without a size.
 * Returns null when the size cannot be read.
 */
export async function probeStageFileSize(
  fileId: string,
): Promise<number | null> {
  if (!fileId) return null
  const { httpHeaders, url } = getStageFilePreviewSource(fileId)
  const controller = new AbortController()
  try {
    const response = await fetch(url, {
      headers: { ...httpHeaders, Range: 'bytes=0-0' },
      signal: controller.signal,
    })
    const total = response.headers.get('Content-Range')?.split('/')[1]
    if (response.status === 206 && total && /^\d+$/.test(total)) {
      return Number(total)
    }
    const length = Number(response.headers.get('Content-Length'))
    return response.ok && Number.isFinite(length) && length > 0 ? length : null
  } catch {
    return null
  } finally {
    // Never read the body: on a server without Range support this would be the whole file.
    controller.abort()
  }
}

const fetchStageFileBlob = async (fileId: string) => {
  if (!fileId) return null
  try {
    const { data, status } = await axiosV6({
      headers: {
        ...getTenantHeaders(),
        'Accept': '*/*',
        // Instance default is application/json; omit it for binary GETs.
        'Content-Type': undefined,
      },
      method: 'GET',
      responseType: 'blob',
      // Same URL can be requested from grid + sidebar + open-file; do not
      // abort in-flight downloads when a second caller starts.
      skipCancellation: true,
      url: `/uploadAndIndex/files/${encodeURIComponent(fileId)}`,
    })
    if (status < 200 || status >= 300) return null
    const blob = data as Blob
    if (!blob || blob.size < 5) return null
    if (await looksLikeErrorPayload(blob)) return null
    return blob
  } catch (e) {
    console.error('Error fetching stage file blob:', e)
    return null
  }
}

const uploadAndClassifyDocument = async (
  file: File,
  sessionId?: string,
  includeRepositoryCatalog = true,
  pageno = '1',
) => {
  const response: {
    data: DocumentIntelligentAgentResponse | null
    error: string
  } = { data: null, error: '' }
  try {
    const formData = new FormData()
    formData.append('file', file)
    if (sessionId) formData.append('session_id', sessionId)
    formData.append('pageno', pageno)
    formData.append(
      'include_repository_catalog',
      String(includeRepositoryCatalog),
    )

    const { data, status } = await axiosV6({
      data: formData,
      headers: { ...getTenantHeaders(), 'Content-Type': 'multipart/form-data' },
      method: 'POST',
      url: '/repositories/document-intelligent-agent/upload',
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data as DocumentIntelligentAgentResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error classifying document'
  }
  return response
}

const classifyDocumentWithText = async (params: {
  filepath?: string | null
  includeRepositoryCatalog?: boolean
  ocrText: string
  pageno?: string
  sessionId?: string
}) => {
  const response: {
    data: DocumentIntelligentAgentResponse | null
    error: string
  } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: {
        filepath: params.filepath ?? null,
        includeRepositoryCatalog: params.includeRepositoryCatalog ?? true,
        ocrText: params.ocrText,
        pageno: params.pageno ?? '1',
        sessionId: params.sessionId ?? 'demo-di',
      },
      headers: { ...getTenantHeaders() },
      method: 'POST',
      url: '/repositories/document-intelligent-agent',
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data as DocumentIntelligentAgentResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error classifying document'
  }
  return response
}

const uploadAndIndexApi = {
  bulkUpload,
  classifyDocumentWithText,
  deleteStagedFiles,
  fetchStageFileBlob,
  indexStageFile,
  listStagedFiles,
  loadStageFile,
  updateStageFileFields,
  uploadAndClassifyDocument,
  uploadWithOcr,
  getBulkUploadJobStatus,
}

export default uploadAndIndexApi
export {
  bulkUpload,
  classifyDocumentWithText,
  deleteStagedFiles,
  fetchStageFileBlob,
  getBulkUploadJobStatus,
  indexStageFile,
  listStagedFiles,
  loadStageFile,
  updateStageFileFields,
  uploadAndClassifyDocument,
  uploadWithOcr,
}

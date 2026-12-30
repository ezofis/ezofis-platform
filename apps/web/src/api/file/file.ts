import { axiosV6 } from '../axios'

const viewBinary = async (
  tId: number,
  uId: string,
  rId: number,
  id: number,
  type: number,
) => {
  const response: any = { data: '', error: '' }
  try {
    const { data, status } = await axiosV6.get(
      `/file/viewBinary/${tId}/${uId}/${rId}/${id}/${type}`,
    )
    if (status != 200) return
    response.data = data
  } catch (error) {
    console.error(error)
    response.error = 'Error in fetching file binary'
  }
  return response
}

/**
 * The workflow request a file is opened from. With it, the API lets the people
 * on that request open the request's own attachments even when the repository
 * has no folder security for them (repository security is private by default).
 */
export type RequestFileContext = {
  instanceId?: null | number | string
  workflowId?: null | number | string
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * `&workflowId=…&instanceId=…` when both are V6 ids, else nothing: the API
 * reads them as GUIDs and would reject anything else (legacy numeric ids).
 */
export const requestFileQuery = (request?: RequestFileContext): string => {
  const workflowId = String(request?.workflowId ?? '').trim()
  const instanceId = String(request?.instanceId ?? '').trim()
  if (!UUID_PATTERN.test(workflowId) || !UUID_PATTERN.test(instanceId))
    return ''
  return `&workflowId=${encodeURIComponent(workflowId)}&instanceId=${encodeURIComponent(instanceId)}`
}

const viewBinaryV6 = async (
  repositoryId: string,
  itemId: string,
  disposition: string = 'inline',
  /** Bust browser/proxy cache after the signed file is rewritten server-side. */
  cacheBust?: string | number,
  /** Set when the file is opened from a workflow request. */
  request?: RequestFileContext,
) => {
  const response: any = { data: null, error: '' }
  try {
    const bust =
      cacheBust === undefined || cacheBust === null || cacheBust === ''
        ? ''
        : `&_=${encodeURIComponent(String(cacheBust))}`
    const { data, headers, status } = await axiosV6.get(
      `/repositories/${repositoryId}/items/${itemId}/file?disposition=${disposition}${bust}${requestFileQuery(request)}`,
      {
        headers: cacheBust
          ? { 'Cache-Control': 'no-cache', 'Pragma': 'no-cache' }
          : undefined,
        responseType: 'blob',
      },
    )
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
    // The API already burned the PII covers into this file.
    response.piiRedacted =
      String(headers?.['x-pii-redacted'] || '').toLowerCase() === 'true'
  } catch (error: any) {
    console.error(error)
    response.error = error?.message || 'Error in fetching file binary'
  }
  return response
}

/**
 * The stored path of a request attachment that is not in a repository: a file
 * a request got by email (`email-intake/…`) or from a monitored folder
 * (`monitor/…`). Empty when the file has no such path.
 */
export const storedFilePath = (file?: {
  filePath?: null | string
  itemId?: null | number | string
  repositoryId?: null | number | string
}): string => {
  if (
    String(file?.repositoryId ?? '').trim() ||
    String(file?.itemId ?? '').trim()
  )
    return ''
  const path = String(file?.filePath ?? '')
    .trim()
    .replace(/^\/+/, '')
  return /^(email-intake|monitor)\//i.test(path) ? path : ''
}

/** Opens a file by its stored path (see `storedFilePath`) as a blob. */
const viewByPathV6 = async (
  path: string,
  disposition: string = 'inline',
): Promise<{ data: Blob | null; error: string }> => {
  try {
    const { data, status } = await axiosV6.get<Blob>(
      `/uploadAndIndex/files/by-path?path=${encodeURIComponent(path)}&disposition=${disposition}`,
      { responseType: 'blob', skipCancellation: true },
    )
    if (status !== 200) throw new Error('invalid status code')
    return { data, error: '' }
  } catch (error) {
    console.error(error)
    return {
      data: null,
      error:
        error instanceof Error
          ? error.message
          : 'Error in fetching file binary',
    }
  }
}

/**
 * Opens an uploaded file that is not yet filed in a folder (a failed Submit's
 * draft) as a blob. Null when there is no such upload: not an error to log.
 */
const viewStagedV6 = async (fileId: string): Promise<Blob | null> => {
  try {
    const { data, status } = await axiosV6.get<Blob>(
      `/uploadAndIndex/files/${encodeURIComponent(fileId)}?disposition=inline`,
      { responseType: 'blob', skipCancellation: true },
    )
    return status === 200 ? data : null
  } catch {
    return null
  }
}

const fileApi = { viewBinary, viewBinaryV6, viewByPathV6, viewStagedV6 }

export default fileApi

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

const fileApi = { viewBinary, viewBinaryV6 }

export default fileApi

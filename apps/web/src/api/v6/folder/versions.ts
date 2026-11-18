import { axiosV6 } from '../../axios'

/**
 * Document versions in a repository folder.
 * GET /repositories/{repositoryId}/items/{itemId}/versions — the opened file's version family
 * (same folder, same base name: invoice.pdf, invoice_v2.pdf …), limited to files the user may view.
 */

export type RepositoryItemVersionDto = {
  createdAtUtc?: null | string
  createdBy?: null | string
  fileName: string
  fileSize?: null | number
  fileType?: null | string
  id: string
  repositoryId: string
  totalPages?: null | number
  versionNumber: number
  /** `fileVersion` = stored version column, `fileName` = taken from the `_vN` name suffix. */
  versionSource: 'fileName' | 'fileVersion'
}

export type RepositoryItemVersionFamilyDto = {
  baseFileName: string
  itemId: string
  versions: RepositoryItemVersionDto[]
}

export class VersionsApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const errorMessage = (error: unknown, fallback: string) => {
  const data = (error as { response?: { data?: unknown } })?.response?.data
  if (typeof data === 'string' && data.trim()) return data
  if (data && typeof data === 'object') {
    const text = (data as { error?: unknown }).error
    if (typeof text === 'string' && text.trim()) return text
  }
  return fallback
}

export const getRepositoryItemVersions = async (
  repositoryId: string,
  itemId: string,
): Promise<RepositoryItemVersionFamilyDto> => {
  try {
    const { data } = await axiosV6({
      method: 'GET',
      // Several cards may ask at once (viewer + compare page); never cancel each other.
      skipCancellation: true,
      url: `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/versions`,
    })
    const versions = Array.isArray(data?.versions) ? data.versions : []
    return {
      baseFileName: String(data?.baseFileName || ''),
      itemId: String(data?.itemId || itemId),
      versions: versions.map((row: Record<string, unknown>) => ({
        createdAtUtc: (row.createdAtUtc as string) ?? null,
        createdBy: (row.createdBy as string) ?? null,
        fileName: String(row.fileName || ''),
        fileSize: typeof row.fileSize === 'number' ? row.fileSize : null,
        fileType: (row.fileType as string) ?? null,
        id: String(row.id || ''),
        repositoryId: String(row.repositoryId || repositoryId),
        totalPages: typeof row.totalPages === 'number' ? row.totalPages : null,
        versionNumber: Number(row.versionNumber) || 1,
        versionSource:
          row.versionSource === 'fileVersion' ? 'fileVersion' : 'fileName',
      })),
    }
  } catch (error) {
    const status =
      (error as { response?: { status?: number } })?.response?.status ?? 0
    throw new VersionsApiError(
      errorMessage(error, 'Could not load document versions.'),
      status,
    )
  }
}

/** Audit entry on the document's timeline (the existing activity log for document actions). */
export const addRepositoryItemTimelineEvent = async (payload: {
  description?: string
  itemId: string
  repositoryId: string
  title: string
}) => {
  try {
    await axiosV6({
      data: {
        description: payload.description,
        eventType: 'user',
        title: payload.title,
      },
      method: 'POST',
      skipCancellation: true,
      url: `/repositories/${encodeURIComponent(payload.repositoryId)}/items/${encodeURIComponent(payload.itemId)}/timeline`,
    })
    return true
  } catch {
    // Auditing must never block the comparison itself.
    return false
  }
}

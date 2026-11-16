import authUserStore from '../../stores/authUserStore'
import { axiosV6 } from '../axios'

/**
 * "Document Edit" on a ticket attachment (the V5 Attachments edit flow).
 * The API decides who may edit (open task + uploader / step "Editable fields")
 * and saves the edited file as the next version of the same attachment.
 */
export interface AttachmentEditAccess {
  attachmentId: string
  canEdit: boolean
  fileName: string
  itemId: string
  repositoryId: string
  reason?: null | string
}

export interface AttachmentReplaceResult {
  /** The new version's attachment row. */
  attachmentId: string
  fileName: string
  fileVersion: number
  itemId: string
  previousAttachmentId: string
  previousItemId: string
  repositoryId: string
}

/** Why a save failed, so the screen can pick the right message. */
export type AttachmentSaveErrorKind =
  'conflict' | 'forbidden' | 'invalid' | 'notFound' | 'unknown'

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const basePath = (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
) =>
  `/workflows/${workflowId}/instances/${instanceId}/attachments/${attachmentId}`

const errorMessage = (e: unknown, fallback: string) => {
  const err = e as {
    message?: string
    response?: { data?: { error?: string } | string }
  }
  const data = err?.response?.data
  if (typeof data === 'string' && data.trim()) return data
  if (data && typeof data === 'object' && data.error) return data.error
  return err?.message || fallback
}

export const getAttachmentEditAccess = async (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
): Promise<AttachmentEditAccess> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `${basePath(workflowId, instanceId, attachmentId)}/edit-access`,
  })
  return data as AttachmentEditAccess
}

export const saveEditedAttachment = async (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
  file: Blob,
  fileName: string,
  expectedItemId?: string,
): Promise<
  | { data: AttachmentReplaceResult; error?: undefined }
  | {
      data?: undefined
      error: { kind: AttachmentSaveErrorKind; message: string }
    }
> => {
  const formData = new FormData()
  formData.append('file', file, fileName)
  if (expectedItemId) formData.append('expectedItemId', expectedItemId)

  try {
    const { data } = await axiosV6({
      data: formData,
      headers: { ...tenantHeaders(), 'Content-Type': undefined },
      method: 'PUT',
      // A second save of the same file must not cancel the first one.
      skipCancellation: true,
      transformRequest: [(body) => body],
      url: `${basePath(workflowId, instanceId, attachmentId)}/content`,
    })
    return { data: data as AttachmentReplaceResult }
  } catch (e: unknown) {
    const status = (e as { response?: { status?: number } })?.response?.status
    const kind: AttachmentSaveErrorKind =
      status === 409
        ? 'conflict'
        : status === 403
          ? 'forbidden'
          : status === 404
            ? 'notFound'
            : status === 400
              ? 'invalid'
              : 'unknown'
    return {
      error: { kind, message: errorMessage(e, 'Error saving the document') },
    }
  }
}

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

const errorKindOf = (e: unknown): AttachmentSaveErrorKind => {
  const status = (e as { response?: { status?: number } })?.response?.status
  return status === 409
    ? 'conflict'
    : status === 403
      ? 'forbidden'
      : status === 404
        ? 'notFound'
        : status === 400
          ? 'invalid'
          : 'unknown'
}

/**
 * Document e-Sign (step option): the chosen users/groups sign an attachment;
 * the signed PDF is saved as the newest attachment.
 */
export interface AttachmentSignAccess {
  attachmentId: string
  canSign: boolean
  /** The user already signed at their current step. */
  signed: boolean
  reason?: null | string
}

export interface AttachmentSignPlacement {
  height: number
  /** PDF page, 1-based. */
  pageNumber: number
  /** PNG data URL or base64. */
  signatureImageBase64: string
  width: number
  /** PDF points from the top-left of the page. */
  x: number
  y: number
}

export interface WorkflowSignStatus {
  /** The user is a chosen signer at their current step. */
  required: boolean
  signed: boolean
}

export const getAttachmentSignAccess = async (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
): Promise<AttachmentSignAccess> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `${basePath(workflowId, instanceId, attachmentId)}/sign-access`,
  })
  return data as AttachmentSignAccess
}

/** The attachment as a PDF to sign on (Word files are converted by the API). */
export const getAttachmentSignDocument = async (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
): Promise<Blob> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    responseType: 'blob',
    skipCancellation: true,
    url: `${basePath(workflowId, instanceId, attachmentId)}/sign-document`,
  })
  return data as Blob
}

export const signAttachment = async (
  workflowId: string,
  instanceId: string,
  attachmentId: string,
  placements: AttachmentSignPlacement[],
  expectedItemId?: string,
): Promise<
  | { data: AttachmentReplaceResult; error?: undefined }
  | {
      data?: undefined
      error: { kind: AttachmentSaveErrorKind; message: string }
    }
> => {
  try {
    const { data } = await axiosV6({
      data: { expectedItemId: expectedItemId || null, placements },
      headers: tenantHeaders(),
      method: 'POST',
      skipCancellation: true,
      url: `${basePath(workflowId, instanceId, attachmentId)}/sign`,
    })
    return { data: data as AttachmentReplaceResult }
  } catch (e: unknown) {
    return {
      error: {
        kind: errorKindOf(e),
        message: errorMessage(e, 'Error signing the document'),
      },
    }
  }
}

export const getWorkflowSignStatus = async (
  workflowId: string,
  instanceId: string,
): Promise<WorkflowSignStatus> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `/workflows/${workflowId}/instances/${instanceId}/sign-status`,
  })
  return data as WorkflowSignStatus
}

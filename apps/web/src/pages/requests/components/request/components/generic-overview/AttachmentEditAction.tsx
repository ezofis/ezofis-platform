import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { type RefObject, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AttachmentItem } from '@/pages/requests/hooks/useAttachments'
import fileApi from '@/api/file/file'
import {
  getAttachmentEditAccess,
  saveEditedAttachment,
} from '@/api/v6/workflowAttachmentEdit'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import { ONLINE_EDIT_MAX_BYTES } from '@/lib/largeUpload/constants'
import CollaboraEditor from '@/pages/folders/components/CollaboraEditor'
import AttachmentSignAction from './AttachmentSignAction'

/** File types the Collabora editor opens for editing (same list as the API). */
const EDITABLE_EXTENSIONS = new Set([
  'csv',
  'doc',
  'docx',
  'odp',
  'ods',
  'odt',
  'pdf',
  'ppt',
  'pptx',
  'rtf',
  'xls',
  'xlsx',
])

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isUuid = (value: unknown) => UUID_RE.test(String(value ?? '').trim())

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

const formatMb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`

interface Props {
  attachment: AttachmentItem | null | undefined
  instanceId?: number | string
  /** The element around the document viewer; Sign places signatures on it. */
  surfaceRef?: RefObject<HTMLDivElement | null>
  workflowId?: number | string
  /**
   * Called after a save (and after a "newer version exists" conflict) to reload
   * the attachment list. `saved` is the new version's attachment, so the screen
   * can open it.
   */
  onSaved?: (saved?: AttachmentItem) => void
}

/**
 * "Edit" for a ticket attachment (V5 "Document Edit"). Shown only when the API
 * says this user may edit the file now (only the latest version is editable).
 * Opens the Collabora editor full screen; Save adds the edited file as the next
 * version, a new attachment of its own.
 */
const AttachmentEditAction = ({
  attachment,
  instanceId,
  surfaceRef,
  workflowId,
  onSaved,
}: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()

  const attachmentId = String(attachment?.id ?? '').trim()
  const itemId = String(attachment?.itemId ?? '').trim()
  const repositoryId = String(attachment?.repositoryId ?? '').trim()
  const fileName = String(attachment?.name || attachment?.fileName || '').trim()
  const wfId = String(workflowId ?? '').trim()
  const instId = String(instanceId ?? '').trim()

  // Only real ticket attachments (row id differs from the file's item id) of an
  // editable type are worth asking the API about.
  const eligible =
    isUuid(wfId) &&
    isUuid(instId) &&
    isUuid(attachmentId) &&
    isUuid(itemId) &&
    isUuid(repositoryId) &&
    attachmentId.toLowerCase() !== itemId.toLowerCase() &&
    EDITABLE_EXTENSIONS.has(extensionOf(fileName))

  const accessKey = ['attachment-edit-access', wfId, instId, attachmentId]
  const { data: access } = useQuery({
    enabled: eligible,
    queryKey: accessKey,
    retry: false,
    staleTime: 30_000,
    queryFn: () => getAttachmentEditAccess(wfId, instId, attachmentId),
  })

  const [isOpening, setIsOpening] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [editing, setEditing] = useState<{
    blob: Blob
    fileName: string
    itemId: string
  } | null>(null)

  const handleEdit = async () => {
    if (isOpening || isSaving) return
    if (attachment?.fileSize && attachment.fileSize > ONLINE_EDIT_MAX_BYTES) {
      const size = formatMb(attachment.fileSize)
      const limit = formatMb(ONLINE_EDIT_MAX_BYTES)
      showToast({
        message: t`This file is ${size}. Files over ${limit} can't be edited online. Download it to edit.`,
        variant: 'warning',
      })
      return
    }
    setIsOpening(true)
    try {
      const response = await fileApi.viewBinaryV6(
        repositoryId,
        itemId,
        'inline',
        Date.now(),
        { instanceId: instId, workflowId: wfId },
      )
      if (!(response?.data instanceof Blob)) throw new Error('No file data')
      setEditing({ blob: response.data, fileName, itemId })
    } catch (error) {
      console.error('Could not open attachment for editing', error)
      showToast({
        message: t`Couldn't open the document for editing.`,
        variant: 'error',
      })
    } finally {
      setIsOpening(false)
    }
  }

  const handleClose = useCallback(() => setEditing(null), [])

  const handleSave = useCallback(
    async (blob: Blob) => {
      if (!editing) return
      const opened = editing
      setEditing(null)
      setIsSaving(true)
      const result = await saveEditedAttachment(
        wfId,
        instId,
        attachmentId,
        blob,
        opened.fileName,
        opened.itemId,
      )
      setIsSaving(false)
      void queryClient.invalidateQueries({
        queryKey: ['attachment-edit-access', wfId, instId, attachmentId],
      })

      if (result.error) {
        const detail = result.error.message
        showToast({
          message:
            result.error.kind === 'conflict'
              ? t`Someone else saved a newer version of this file after you opened it. Open the latest version to see their changes.`
              : t`The document couldn't be saved: ${detail}`,
          variant: 'error',
        })
        if (result.error.kind === 'conflict') onSaved?.()
        return
      }

      const saved = result.data
      const savedName = saved.fileName
      const version = saved.fileVersion
      showToast({
        message: t`Document updated successfully. ${savedName} is now version ${version}.`,
        variant: 'success',
      })
      // The new version is a new attachment; hand it back so it opens selected.
      onSaved?.({
        ...attachment,
        createdAt: new Date().toISOString(),
        fileName: savedName,
        fileSize: blob.size,
        id: saved.attachmentId,
        itemId: saved.itemId,
        name: savedName,
        repositoryId: saved.repositoryId,
      })
    },
    [attachment, attachmentId, editing, instId, onSaved, queryClient, t, wfId],
  )

  // Sign (step option Document e-Sign) sits next to Edit; it has its own rules.
  const signAction = (
    <AttachmentSignAction
      attachment={attachment}
      instanceId={instanceId}
      surfaceRef={surfaceRef}
      workflowId={workflowId}
      onSaved={onSaved}
    />
  )

  if (!eligible || !access?.canEdit) return signAction

  return (
    <>
      {signAction}
      <Button
        disabled={isOpening || isSaving}
        icon='tabler:edit'
        label={isSaving ? t`Saving...` : t`Edit`}
        loading={isOpening || isSaving}
        size='sm'
        type='button'
        variant='outline'
        onClick={handleEdit}
      />
      {editing
        ? createPortal(
            <div className='fixed inset-0 z-[100] flex min-h-0 flex-col overflow-hidden bg-surface-secondary'>
              <CollaboraEditor
                fileBlob={editing.blob}
                fileName={editing.fileName}
                fileType={extensionOf(editing.fileName)}
                onClose={handleClose}
                onSave={handleSave}
              />
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

AttachmentEditAction.displayName = 'AttachmentEditAction'
export default AttachmentEditAction

import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SignaturePlacement } from '@/pages/folders/components/DocumentSigningPage'
import type { AttachmentItem } from '@/pages/requests/hooks/useAttachments'
import {
  getAttachmentSignAccess,
  getAttachmentSignDocument,
  signAttachment,
} from '@/api/v6/workflowAttachmentEdit'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import DocumentSigningPage from '@/pages/folders/components/DocumentSigningPage'
import authUserStore from '@/stores/authUserStore'

/** File types that can be signed (same list as the API); Word is signed as PDF. */
const SIGNABLE_EXTENSIONS = new Set(['doc', 'docx', 'odt', 'pdf', 'rtf'])

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isUuid = (value: unknown) => UUID_RE.test(String(value ?? '').trim())

const extensionOf = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

interface Props {
  attachment: AttachmentItem | null | undefined
  instanceId?: number | string
  workflowId?: number | string
  /** Called after signing with the signed PDF's attachment, so the screen can open it. */
  onSaved?: (saved?: AttachmentItem) => void
}

/**
 * "Sign" for a ticket attachment (step option Document e-Sign). Shown only to
 * the step's chosen signers while the request is in their inbox. The user
 * places their signature on a PDF copy (Word is converted); the signed PDF is
 * saved as the newest attachment.
 */
const AttachmentSignAction = ({
  attachment,
  instanceId,
  workflowId,
  onSaved,
}: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()

  const attachmentId = String(attachment?.id ?? '').trim()
  const itemId = String(attachment?.itemId ?? '').trim()
  const fileName = String(attachment?.name || attachment?.fileName || '').trim()
  const wfId = String(workflowId ?? '').trim()
  const instId = String(instanceId ?? '').trim()

  const eligible =
    isUuid(wfId) &&
    isUuid(instId) &&
    isUuid(attachmentId) &&
    isUuid(itemId) &&
    attachmentId.toLowerCase() !== itemId.toLowerCase() &&
    SIGNABLE_EXTENSIONS.has(extensionOf(fileName))

  const { data: access } = useQuery({
    enabled: eligible,
    queryKey: ['attachment-sign-access', wfId, instId, attachmentId],
    retry: false,
    staleTime: 30_000,
    queryFn: () => getAttachmentSignAccess(wfId, instId, attachmentId),
  })

  const [isOpening, setIsOpening] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [signing, setSigning] = useState<{
    itemId: string
    name: string
    url: string
  } | null>(null)

  // Free the PDF copy when the signing screen closes.
  useEffect(() => {
    if (!signing) return
    const url = signing.url
    return () => URL.revokeObjectURL(url)
  }, [signing])

  const handleOpen = async () => {
    if (isOpening || isSaving) return
    setIsOpening(true)
    try {
      const pdf = await getAttachmentSignDocument(wfId, instId, attachmentId)
      if (!(pdf instanceof Blob) || pdf.size === 0) throw new Error('No PDF')
      const stem = fileName.replace(/\.[^.]+$/, '')
      setSigning({
        itemId,
        name: `${stem}.pdf`,
        url: URL.createObjectURL(
          pdf.type ? pdf : new Blob([pdf], { type: 'application/pdf' }),
        ),
      })
    } catch (error) {
      console.error('Could not open attachment for signing', error)
      showToast({
        message: t`Couldn't open the document for signing.`,
        variant: 'error',
      })
    } finally {
      setIsOpening(false)
    }
  }

  const handleClose = useCallback(() => setSigning(null), [])

  const handleComplete = useCallback(
    async (placements: SignaturePlacement[]) => {
      if (!signing) return
      const opened = signing
      setIsSaving(true)
      const result = await signAttachment(
        wfId,
        instId,
        attachmentId,
        placements.map((p) => ({
          height: p.height,
          pageNumber: p.pageNumber,
          signatureImageBase64: p.imageDataUrl,
          width: p.width,
          x: p.x,
          y: p.y,
        })),
        opened.itemId,
      )
      setIsSaving(false)
      setSigning(null)
      void queryClient.invalidateQueries({
        queryKey: ['attachment-sign-access', wfId, instId],
      })
      void queryClient.invalidateQueries({
        queryKey: ['attachment-edit-access', wfId, instId],
      })
      void queryClient.invalidateQueries({
        queryKey: ['workflow-sign-status', wfId, instId],
      })

      if (result.error) {
        const detail = result.error.message
        showToast({
          message:
            result.error.kind === 'conflict'
              ? t`Someone saved a newer version of this file. Open the latest version to sign it.`
              : t`The document couldn't be signed: ${detail}`,
          variant: 'error',
        })
        if (result.error.kind === 'conflict') onSaved?.()
        return
      }

      const saved = result.data
      const savedName = saved.fileName
      showToast({
        message: t`Document signed. ${savedName} is now the latest attachment.`,
        variant: 'success',
      })
      onSaved?.({
        ...attachment,
        createdAt: new Date().toISOString(),
        fileName: savedName,
        id: saved.attachmentId,
        itemId: saved.itemId,
        name: savedName,
        repositoryId: saved.repositoryId,
      })
    },
    [attachment, attachmentId, instId, onSaved, queryClient, signing, t, wfId],
  )

  if (!eligible || !access?.canSign) return null

  const session = authUserStore.getState().session as {
    displayName?: string
    email?: string
  } | null

  return (
    <>
      <Button
        disabled={isOpening || isSaving}
        icon='tabler:signature'
        loading={isOpening || isSaving}
        size='sm'
        type='button'
        variant='outline'
        label={
          isSaving ? t`Signing...` : access.signed ? t`Sign again` : t`Sign`
        }
        onClick={handleOpen}
      />
      {signing
        ? createPortal(
            <div className='fixed inset-0 z-[100] flex min-h-0 flex-col overflow-hidden bg-surface-secondary'>
              <DocumentSigningPage
                documentName={signing.name}
                documentUrl={signing.url}
                mode='page'
                signerEmail={session?.email}
                signerName={session?.displayName}
                isPdf
                onBack={handleClose}
                onCompleteSigning={handleComplete}
              />
            </div>,
            document.body,
          )
        : null}
    </>
  )
}

AttachmentSignAction.displayName = 'AttachmentSignAction'
export default AttachmentSignAction

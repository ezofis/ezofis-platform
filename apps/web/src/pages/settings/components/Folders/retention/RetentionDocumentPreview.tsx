import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { retentionErrorMessage } from '@/api/v6/folder/retention'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Drawer from '@/components/base/Drawer'
import Icon from '@/components/base/icon/Icon'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import { getFileIcon } from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import cn from '@/utils/cn'
import { useRetentionItemDetails, useRetentionItemFile } from './queries'

/** What the admin is about to do; `view` just looks. */
export type PreviewIntent = 'delete' | 'restore' | 'unarchive' | 'view'

const formatDateTime = (iso: null | string | undefined) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const formatSize = (bytes: null | number | undefined) => {
  if (!bytes || bytes <= 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

/**
 * Side panel to check exactly which document an action is about: its file, who uploaded it and when, and its own
 * values (supplier, invoice number, …). Two files can share a name, so Unarchive, Restore and Delete permanently
 * are confirmed here, with the document in front of the admin.
 */
export default function RetentionDocumentPreview({
  busy = false,
  intent,
  itemId,
  repositoryId,
  onClose,
  onConfirm,
}: {
  busy?: boolean
  intent: PreviewIntent
  itemId: null | string
  repositoryId: string
  onClose: () => void
  onConfirm: (intent: Exclude<PreviewIntent, 'view'>) => void
}) {
  const { t } = useLingui()
  const details = useRetentionItemDetails(repositoryId, itemId)
  const d = details.data
  const file = useRetentionItemFile(repositoryId, itemId, Boolean(d?.hasFile))

  // One object URL per loaded file, released when it changes or the panel closes.
  const [fileUrl, setFileUrl] = useState<null | string>(null)
  useEffect(() => {
    if (!file.data) {
      setFileUrl(null)
      return
    }
    const url = URL.createObjectURL(file.data)
    setFileUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file.data])

  const kind = useMemo(() => {
    const name = (d?.fileName ?? '').toLowerCase()
    const type = (d?.fileType ?? file.data?.type ?? '').toLowerCase()
    if (type.includes('pdf') || name.endsWith('.pdf')) return 'pdf'
    if (
      type.startsWith('image/') ||
      /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(name)
    )
      return 'image'
    return 'other'
  }, [d?.fileName, d?.fileType, file.data?.type])

  const stateLabel =
    d?.state === 'bin'
      ? t`In the bin`
      : d?.state === 'archived'
        ? t`Archived`
        : t`In the folder`
  const daysLeftText = (days: number) =>
    days === 1 ? t`1 day` : t`${days} days`

  const confirm =
    intent === 'unarchive'
      ? {
          button: t`Unarchive`,
          danger: false,
          text: t`Unarchive this document? It goes back to the folder and retention leaves it alone from now on.`,
        }
      : intent === 'restore'
        ? {
            button: t`Restore`,
            danger: false,
            text: t`Restore this document from the bin? It goes back to the folder and retention leaves it alone from now on.`,
          }
        : intent === 'delete'
          ? {
              button: t`Delete permanently`,
              danger: true,
              text: t`Delete this document permanently? The file and its record are removed for good. This cannot be undone.`,
            }
          : null

  return (
    <Drawer
      opened={Boolean(itemId)}
      position='right'
      width='min(1080px, 94vw)'
      onClose={onClose}
    >
      <div className='flex h-dvh min-h-0 flex-col'>
        <div className='flex items-center gap-3 border-b border-[var(--border-default)] px-5 py-3'>
          <Icon
            className='size-6 shrink-0'
            name={getFileIcon(d?.fileName ?? '')}
          />
          <div className='min-w-0 flex-1'>
            <div className='truncate text-sm font-semibold text-[var(--gray-13)]'>
              {d?.fileName || (details.isLoading ? '…' : t`(no name)`)}
            </div>
            {d && (
              <div className='truncate text-xs text-[var(--gray-10)]'>
                {stateLabel}
                {d.policyName ? ` · ${d.policyName}` : ''}
              </div>
            )}
          </div>
          <IconButton
            ariaLabel={t`Close`}
            color='gray'
            icon='lucide:x'
            size='md'
            variant='ghost'
            onClick={onClose}
          />
        </div>

        {confirm && d && (
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3',
              confirm.danger
                ? 'border-[var(--red-5)] bg-[var(--red-2)]'
                : 'border-[var(--primary-5)] bg-[var(--primary-2)]',
            )}
          >
            <span
              className={cn(
                'text-xs font-medium',
                confirm.danger
                  ? 'text-[var(--red-11)]'
                  : 'text-[var(--primary-11)]',
              )}
            >
              {confirm.text}
            </span>
            <div className='flex items-center gap-2'>
              <Button
                color='gray'
                disabled={busy}
                label={t`Cancel`}
                size='xs'
                variant='outline'
                onClick={onClose}
              />
              <Button
                color={confirm.danger ? 'red' : 'primary'}
                label={confirm.button}
                loading={busy}
                size='xs'
                onClick={() => intent !== 'view' && onConfirm(intent)}
              />
            </div>
          </div>
        )}

        <div className='flex min-h-0 flex-1'>
          <div className='min-h-0 min-w-0 flex-1 bg-[var(--gray-2)]'>
            {details.isError ? (
              <div className='p-6 text-xs text-[var(--red-11)]'>
                {retentionErrorMessage(
                  details.error,
                  t`This document no longer exists.`,
                )}
              </div>
            ) : !d ? null : !d.hasFile ? (
              <div className='flex h-full flex-col items-center justify-center gap-2 p-6 text-center'>
                <Icon
                  className='size-10 text-[var(--gray-8)]'
                  name='tabler:file-off'
                />
                <span className='text-sm font-medium text-[var(--gray-12)]'>
                  {t`No file is stored for this document`}
                </span>
                <span className='max-w-sm text-xs text-[var(--gray-10)]'>
                  {t`Use the details on the right to check it is the document you mean.`}
                </span>
              </div>
            ) : file.isError ? (
              <div className='p-6 text-xs text-[var(--red-11)]'>
                {retentionErrorMessage(
                  file.error,
                  t`The file could not be opened.`,
                )}
              </div>
            ) : (
              <DocumentPreviewViewer
                className='h-full min-h-full'
                fileBlob={file.data ?? null}
                fileName={d.fileName ?? undefined}
                fileUrl={fileUrl}
                isImage={kind === 'image'}
                isLoading={file.isLoading || !fileUrl}
                isPdf={kind === 'pdf'}
              />
            )}
          </div>

          <aside className='w-80 shrink-0 overflow-y-auto border-l border-[var(--border-default)] bg-surface px-5 py-4'>
            <div className='mb-1 text-xs font-semibold tracking-wide text-[var(--gray-11)] uppercase'>
              {t`Document`}
            </div>
            {details.isLoading ? (
              <div className='py-4 text-xs text-[var(--gray-10)]'>…</div>
            ) : d ? (
              <>
                <div className='divide-y divide-[var(--border-default)]'>
                  <DetailRow label={t`State`} value={stateLabel} />
                  {d.since && (
                    <DetailRow
                      value={formatDateTime(d.since)}
                      label={
                        d.state === 'bin'
                          ? t`In the bin since`
                          : t`Archived since`
                      }
                    />
                  )}
                  {d.state === 'bin' && d.daysLeft != null && (
                    <DetailRow
                      label={t`Removed in`}
                      value={daysLeftText(d.daysLeft)}
                    />
                  )}
                  <DetailRow
                    label={t`Uploaded`}
                    value={formatDateTime(d.uploadedAtUtc)}
                  />
                  <DetailRow
                    label={t`Uploaded by`}
                    value={d.uploadedBy || '—'}
                  />
                  <DetailRow label={t`Size`} value={formatSize(d.fileSize)} />
                  {d.legalHold && (
                    <DetailRow label={t`Legal hold`} value={t`On`} />
                  )}
                </div>
                {d.fields.length > 0 && (
                  <>
                    <div className='mt-5 mb-1 text-xs font-semibold tracking-wide text-[var(--gray-11)] uppercase'>
                      {t`Details`}
                    </div>
                    <div className='divide-y divide-[var(--border-default)]'>
                      {d.fields.map((f) => (
                        <DetailRow
                          key={f.label}
                          label={f.label}
                          value={f.value}
                        />
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : null}
          </aside>
        </div>
      </div>
    </Drawer>
  )
}

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className='flex items-start justify-between gap-4 py-1.5 text-xs'>
      <span className='shrink-0 text-[var(--gray-10)]'>{label}</span>
      <span className='min-w-0 text-right font-medium break-words text-[var(--gray-13)]'>
        {value}
      </span>
    </div>
  )
}

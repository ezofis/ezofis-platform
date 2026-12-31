import { useEffect, useState } from 'react'
import fileApi from '@/api/file/file'
import Icon from '@/components/base/icon/Icon'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import {
  getFileIcon,
  getFileIconClasses,
} from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import { useAttachmentPreviewUrl } from '@/pages/requests/hooks/useAttachmentPreviewUrl'
import { getSharedObjectUrl } from '@/pages/requests/utils/sharedObjectUrl'
import { getFileExtension } from '../utils/fieldRendering'

export interface PreviewableFile {
  fileName: string
  key: string
  // A file already stored (a reopened draft): fetched to preview it
  fileId?: string
  rawFile?: File
  repositoryId?: number | string
}

interface Props {
  activeKey: string | null
  files: PreviewableFile[]
  // Set when a repository field is clicked — highlights and scrolls to that
  // value's text in the preview. focusRequestId is bumped on every click
  // (even re-clicking the same field) so the viewer re-scrolls each time.
  activeHighlightTerm?: string | null
  focusRequestId?: number
  onSelectKey: (key: string) => void
}

const isPdfFile = (file?: File, fileName?: string): boolean =>
  file?.type === 'application/pdf' || getFileExtension(fileName || '') === 'pdf'

const isImageFile = (file?: File, fileName?: string): boolean => {
  if (file?.type.startsWith('image/')) return true
  return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(
    getFileExtension(fileName || ''),
  )
}

// Left-pane preview for a locally-selected (not-yet-persisted) file, wired
// the same way src/pages/folders/components/Upload/Upload.tsx does for its
// own dropzone preview: an object URL built off the raw File, revoked on
// change/unmount. rawFile stays populated on attachments/field values even
// after staging (stagePendingFiles spreads the existing entry rather than
// clearing it), so this keeps working before and after upload completes.
const useStagedFileUrl = (fileId?: string) => {
  const [result, setResult] = useState<{ id: string; url: string }>({
    id: '',
    url: '',
  })

  useEffect(() => {
    if (!fileId) return
    let cancelled = false
    let url = ''
    void fileApi.viewStagedV6(fileId).then((blob) => {
      if (cancelled) return
      url = blob ? URL.createObjectURL(blob) : ''
      setResult({ id: fileId, url })
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [fileId])

  const done = Boolean(fileId) && result.id === fileId
  return { done, url: done ? result.url : '' }
}

const UploadedFilePreview = ({
  activeHighlightTerm,
  activeKey,
  files,
  focusRequestId,
  onSelectKey,
}: Props) => {
  const activeFile = files.find((f) => f.key === activeKey) ?? files[0]
  const [localUrl, setLocalUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!activeFile?.rawFile) {
      setLocalUrl(null)
      return
    }
    setLocalUrl(getSharedObjectUrl(activeFile.rawFile))
  }, [activeFile?.rawFile])

  // A stored file is still a temporary upload until the request is created;
  // after that it is read from its folder.
  const storedId =
    activeFile && !activeFile.rawFile ? activeFile.fileId : undefined
  const staged = useStagedFileUrl(storedId)

  const stored =
    activeFile && storedId && staged.done && !staged.url
      ? {
          fileName: activeFile.fileName,
          itemId: storedId,
          repositoryId: activeFile.repositoryId,
        }
      : null
  const { isLoading, previewUrl: storedUrl } = useAttachmentPreviewUrl(
    stored as Parameters<typeof useAttachmentPreviewUrl>[0],
    activeFile?.repositoryId,
  )
  const previewUrl = localUrl || staged.url || storedUrl || null
  const isFetching =
    Boolean(storedId) && (!staged.done || (Boolean(stored) && isLoading))

  return (
    <div className='flex h-full min-h-0 flex-col gap-2.5'>
      {files.length > 1 && (
        <div className='flex flex-wrap gap-2 p-2.5'>
          {files.map((file) => {
            const ext = getFileExtension(file.fileName)
            const icon = getFileIcon(ext)
            const styles = getFileIconClasses(ext)
            const isActive = file.key === (activeFile?.key ?? null)
            return (
              <button
                key={file.key}
                type='button'
                className={`flex items-center gap-1.5 rounded-lg border px-2 py-1 text-11 font-medium transition-colors ${
                  isActive
                    ? 'border-primary-6 bg-primary-1 text-primary-9'
                    : 'border-gray-3 bg-surface text-gray-9 hover:border-gray-4'
                }`}
                onClick={() => onSelectKey(file.key)}
              >
                <span
                  className={`flex size-4 items-center justify-center rounded ${styles.wrap}`}
                >
                  <Icon className='size-3' name={icon} />
                </span>
                <span className='max-w-[120px] truncate'>{file.fileName}</span>
              </button>
            )
          })}
        </div>
      )}
      <div className='min-h-0 flex-1 overflow-hidden rounded-xl border border-gray-3 bg-surface shadow-2xs'>
        <DocumentPreviewViewer
          activeHighlightTerm={activeHighlightTerm}
          enableHighlight={Boolean(activeHighlightTerm)}
          fileName={activeFile?.fileName}
          fileUrl={previewUrl}
          focusRequestId={focusRequestId}
          highlightTerms={activeHighlightTerm ? [activeHighlightTerm] : []}
          isImage={isImageFile(activeFile?.rawFile, activeFile?.fileName)}
          isLoading={isFetching}
          isPdf={isPdfFile(activeFile?.rawFile, activeFile?.fileName)}
        />
      </div>
    </div>
  )
}

UploadedFilePreview.displayName = 'UploadedFilePreview'
export default UploadedFilePreview

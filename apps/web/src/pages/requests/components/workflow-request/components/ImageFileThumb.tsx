import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import fileApi from '@/api/file/file'

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']

export const isImageExtension = (ext: string) =>
  IMAGE_EXTENSIONS.includes(String(ext || '').toLowerCase())

const isPdfName = (name: string) => /\.pdf$/i.test(String(name || ''))

/** Files that get a thumbnail: images, and PDFs (their first page). */
export const isThumbnailExtension = (ext: string) =>
  isImageExtension(ext) || String(ext || '').toLowerCase() === 'pdf'

let pdfjsPromise: null | Promise<typeof import('pdfjs-dist')> = null
const loadPdfJs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((pdfjs) => {
      if (pdfjs.GlobalWorkerOptions) {
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          'pdfjs-dist/build/pdf.worker.min.js',
          import.meta.url,
        ).toString()
      }
      return pdfjs
    })
  }
  return pdfjsPromise
}

/** Page 1 of a PDF as a PNG, big enough for the large hover preview. */
const renderPdfFirstPage = async (file: Blob): Promise<Blob | null> => {
  const pdfjs = await loadPdfJs()
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() })
    .promise
  try {
    const page = await doc.getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({
      scale: Math.min(2, 1400 / Math.max(base.width, base.height)),
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const context = canvas.getContext('2d')
    if (!context) return null
    await page.render({ canvasContext: context, viewport }).promise
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
  } finally {
    doc.destroy()
  }
}

/** An image as is; a PDF as a picture of its first page. */
const toPreviewBlob = async (file: Blob, name: string) =>
  isPdfName(name) || file.type === 'application/pdf'
    ? renderPdfFirstPage(file)
    : file

// Images picked in this session, by field id + file name. A new request's
// upload is only staged (not yet a repository item), so the server can't
// serve it back; the thumbnail shows the picked file instead.
const pickedImages = new Map<string, Blob>()

export const rememberPickedImage = (fieldId: string, file: File) => {
  if (isThumbnailExtension(file.name.split('.').pop() || '')) {
    pickedImages.set(`${fieldId}:${file.name}`, file)
  }
}

export const getPickedImage = (fieldId: string, name: string) =>
  pickedImages.get(`${fieldId}:${name}`)

type Props = {
  fallback: React.ReactNode
  itemId: string
  localFile?: Blob
  name: string
  repositoryId?: string
}

/**
 * Small preview of an image or a PDF's first page for a file upload field
 * (field setting "Show image and PDF thumbnails"); hovering shows a large preview in the middle of the screen. Falls back to the
 * file icon while loading or when the image can't be read.
 */
const ImageFileThumb = ({
  fallback,
  itemId,
  localFile,
  name,
  repositoryId,
}: Props) => {
  const [url, setUrl] = useState<string | null>(null)
  const [hovered, setHovered] = useState(false)

  useEffect(() => {
    if (!localFile) return
    let objectUrl: null | string = null
    let cancelled = false
    toPreviewBlob(localFile, name)
      .then((blob) => {
        if (cancelled || !blob) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [localFile, name])

  useEffect(() => {
    if (localFile || !repositoryId || !itemId) return
    let objectUrl: string | null = null
    let cancelled = false
    fileApi
      .viewBinaryV6(repositoryId, itemId, 'inline')
      .then(async (response) => {
        if (cancelled || !(response?.data instanceof Blob)) return
        const blob = await toPreviewBlob(response.data, name)
        if (cancelled || !blob) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [localFile, repositoryId, itemId, name])

  if (!url) return <>{fallback}</>
  return (
    <div
      className='relative size-8 shrink-0'
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <img
        alt={name}
        className='animate-in fade-in size-8 cursor-zoom-in rounded-lg border border-gray-3 bg-surface object-cover object-top'
        src={url}
      />
      {/* Large preview in the middle of the screen, outside the form's scroll
          box so nothing clips it. */}
      {hovered &&
        createPortal(
          <div className='pointer-events-none fixed inset-0 z-[1000] flex items-center justify-center bg-black/30 p-6'>
            <div className='animate-in fade-in zoom-in-95 rounded-xl border border-gray-3 bg-surface p-2 shadow-xl'>
              <img
                alt={name}
                className='max-h-[80vh] max-w-[80vw] min-w-80 rounded-lg bg-white object-contain'
                src={url}
              />
              <p className='truncate px-1 pt-1.5 text-xs text-gray-11'>
                {name}
              </p>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

export default ImageFileThumb

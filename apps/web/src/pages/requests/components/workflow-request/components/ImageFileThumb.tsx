import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import fileApi from '@/api/file/file'

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']

export const isImageExtension = (ext: string) =>
  IMAGE_EXTENSIONS.includes(String(ext || '').toLowerCase())

// Images picked in this session, by field id + file name. A new request's
// upload is only staged (not yet a repository item), so the server can't
// serve it back; the thumbnail shows the picked file instead.
const pickedImages = new Map<string, Blob>()

export const rememberPickedImage = (fieldId: string, file: File) => {
  if (isImageExtension(file.name.split('.').pop() || '')) {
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
 * Small image preview for a file upload field (field setting
 * "Show image thumbnails"); hovering shows a large preview in the middle of the screen. Falls back to the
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
    const objectUrl = URL.createObjectURL(localFile)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [localFile])

  useEffect(() => {
    if (localFile || !repositoryId || !itemId) return
    let objectUrl: string | null = null
    let cancelled = false
    fileApi
      .viewBinaryV6(repositoryId, itemId, 'inline')
      .then((response) => {
        if (cancelled || !(response?.data instanceof Blob)) return
        objectUrl = URL.createObjectURL(response.data)
        setUrl(objectUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [localFile, repositoryId, itemId])

  if (!url) return <>{fallback}</>
  return (
    <div
      className='relative size-8 shrink-0'
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <img
        alt={name}
        className='animate-in fade-in size-8 cursor-zoom-in rounded-lg border border-gray-3 object-cover'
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
                className='max-h-[80vh] max-w-[80vw] min-w-80 rounded-lg object-contain'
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

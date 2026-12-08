import { useEffect, useState } from 'react'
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
 * "Show image thumbnails"); hovering shows a larger preview. Falls back to the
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
    <div className='group relative size-8 shrink-0'>
      <img
        alt={name}
        className='animate-in fade-in size-8 rounded-lg border border-gray-3 object-cover'
        src={url}
      />
      <div className='pointer-events-none absolute top-0 left-10 z-30 hidden rounded-lg border border-gray-3 bg-surface p-1 shadow-md group-hover:block'>
        <img alt={name} className='max-h-64 max-w-64 rounded-md' src={url} />
      </div>
    </div>
  )
}

export default ImageFileThumb

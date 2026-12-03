import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Modal from '@/components/base/Modal'

/** Size of the round frame on screen, in CSS pixels. */
const FRAME = 280
/** Size of the saved square photo, in pixels (shown round everywhere). */
const OUTPUT = 512
/** Zoom 1 shows the whole image inside the circle; below 1 adds white space around it. */
const MIN_ZOOM = 0.5
const FIT_ZOOM = 1
/** How far past "fills the circle" you can zoom in. */
const MAX_ZOOM_PAST_FILL = 4

type Point = { x: number; y: number }

type Props = {
  /** The chosen file; the dialog is open while this is set. */
  file: File | null
  saving: boolean
  onCancel: () => void
  onSave: (photo: File) => void
}
type Size = { h: number; w: number }

/** A large image can't be dragged so far that an edge shows inside the frame; a small one stays inside the frame. */
const clamp = (offset: Point, size: Size, scale: number): Point => {
  const maxX = Math.abs(size.w * scale - FRAME) / 2
  const maxY = Math.abs(size.h * scale - FRAME) / 2
  return {
    x: Math.min(maxX, Math.max(-maxX, offset.x)),
    y: Math.min(maxY, Math.max(-maxY, offset.y)),
  }
}

/** Position and zoom a new profile photo inside a round frame, then save exactly what the frame shows. */
const PhotoCropDialog = ({ file, saving, onCancel, onSave }: Props) => {
  const { t } = useLingui()
  const [url, setUrl] = useState('')
  const [size, setSize] = useState<null | Size>(null)
  const [zoom, setZoom] = useState(FIT_ZOOM)
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 })
  const imageRef = useRef<HTMLImageElement>(null)
  const drag = useRef<null | { from: Point; start: Point }>(null)

  useEffect(() => {
    if (!file) return
    const next = URL.createObjectURL(file)
    setUrl(next)
    setSize(null)
    setZoom(FIT_ZOOM)
    setOffset({ x: 0, y: 0 })
    return () => URL.revokeObjectURL(next)
  }, [file])

  // At zoom 1 the whole image fits in the frame (its longer side fits).
  const baseScale = size ? FRAME / Math.max(size.w, size.h) : 1
  const scale = baseScale * zoom
  const maxZoom = size
    ? (Math.max(size.w, size.h) / Math.min(size.w, size.h)) * MAX_ZOOM_PAST_FILL
    : MAX_ZOOM_PAST_FILL

  const applyZoom = useCallback(
    (value: number) => {
      const next = Math.min(maxZoom, Math.max(MIN_ZOOM, value))
      setZoom(next)
      if (size) setOffset((o) => clamp(o, size, baseScale * next))
    },
    [baseScale, maxZoom, size],
  )

  const save = async () => {
    const image = imageRef.current
    if (!image || !size || !file) return
    const canvas = document.createElement('canvas')
    canvas.width = OUTPUT
    canvas.height = OUTPUT
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const isPng = file.type === 'image/png'
    // White behind the photo, as in the frame, where it doesn't fill the circle.
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, OUTPUT, OUTPUT)
    ctx.imageSmoothingQuality = 'high'
    // Draw the image where the frame shows it, scaled up from the frame to the saved size.
    const ratio = OUTPUT / FRAME
    ctx.drawImage(
      image,
      (FRAME / 2 - (size.w * scale) / 2 + offset.x) * ratio,
      (FRAME / 2 - (size.h * scale) / 2 + offset.y) * ratio,
      size.w * scale * ratio,
      size.h * scale * ratio,
    )
    const type = isPng ? 'image/png' : 'image/jpeg'
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, 0.92),
    )
    if (!blob) return
    onSave(
      new File([blob], isPng ? 'profile-photo.png' : 'profile-photo.jpg', {
        type,
      }),
    )
  }

  const shown = size
    ? {
        height: size.h * scale,
        left: FRAME / 2 - (size.w * scale) / 2 + offset.x,
        top: FRAME / 2 - (size.h * scale) / 2 + offset.y,
        width: size.w * scale,
      }
    : undefined

  return (
    <Modal
      closeOnInteractOutside={!saving}
      opened={Boolean(file)}
      width={400}
      onClose={onCancel}
    >
      <div className='flex flex-col gap-5 p-6'>
        <div className='text-base font-semibold text-gray-13'>
          {t`Adjust your photo`}
        </div>

        <div
          aria-label={t`Photo position. Drag to move.`}
          className='relative mx-auto cursor-grab touch-none overflow-hidden rounded-xl bg-white select-none active:cursor-grabbing'
          role='img'
          style={{ height: FRAME, width: FRAME }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = {
              from: { x: e.clientX, y: e.clientY },
              start: offset,
            }
          }}
          onPointerMove={(e) => {
            if (!drag.current || !size) return
            const { from, start } = drag.current
            setOffset(
              clamp(
                {
                  x: start.x + e.clientX - from.x,
                  y: start.y + e.clientY - from.y,
                },
                size,
                scale,
              ),
            )
          }}
          onPointerUp={() => {
            drag.current = null
          }}
          onWheel={(e) => applyZoom(zoom - e.deltaY * 0.002)}
        >
          {url ? (
            <img
              alt=''
              className='pointer-events-none absolute max-w-none'
              draggable={false}
              ref={imageRef}
              src={url}
              style={shown ?? { opacity: 0 }}
              onLoad={(e) =>
                setSize({
                  h: e.currentTarget.naturalHeight,
                  w: e.currentTarget.naturalWidth,
                })
              }
            />
          ) : null}
          {/* Dim everything outside the circle. */}
          <div className='pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgba(0,0,0,0.55)] ring-2 ring-white/90' />
        </div>

        <div className='flex items-center gap-3'>
          <button
            aria-label={t`Zoom out`}
            className='rounded-md p-1 text-gray-11 hover:bg-gray-3 active:bg-gray-4'
            type='button'
            onClick={() => applyZoom(zoom - 0.2)}
          >
            <Icon className='size-4' name='lucide:zoom-out' />
          </button>
          <input
            aria-label={t`Zoom`}
            className='h-1.5 flex-1 cursor-pointer accent-primary-9'
            max={maxZoom}
            min={MIN_ZOOM}
            step={0.01}
            type='range'
            value={zoom}
            onChange={(e) => applyZoom(Number(e.target.value))}
          />
          <button
            aria-label={t`Zoom in`}
            className='rounded-md p-1 text-gray-11 hover:bg-gray-3 active:bg-gray-4'
            type='button'
            onClick={() => applyZoom(zoom + 0.2)}
          >
            <Icon className='size-4' name='lucide:zoom-in' />
          </button>
        </div>

        <div className='flex justify-end gap-2'>
          <Button
            color='gray'
            disabled={saving}
            label={t`Cancel`}
            variant='outline'
            onClick={onCancel}
          />
          <Button
            disabled={!size}
            icon='lucide:check'
            label={t`Save Photo`}
            loading={saving}
            onClick={() => void save()}
          />
        </div>
      </div>
    </Modal>
  )
}

PhotoCropDialog.displayName = 'PhotoCropDialog'
export default PhotoCropDialog

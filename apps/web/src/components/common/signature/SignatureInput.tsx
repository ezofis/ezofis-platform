import { useLingui } from '@lingui/react/macro'
import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import SignatureCanvas from 'react-signature-canvas'
import Button from '@/components/base/button/Button'

// Draw / Type / Upload signature input (same choices as document signing).
// The parent reads the result with ref.current.toDataUrl(): a PNG data URL, or
// '' when nothing was given.

export interface SignatureInputHandle {
  toDataUrl: () => Promise<string>
}

type Tab = 'draw' | 'type' | 'upload'

export const TYPED_FONTS = [
  '"Brush Script MT", "Segoe Script", cursive',
  '"Lucida Handwriting", cursive',
  '"Apple Chancery", cursive',
  '"Segoe Print", cursive',
]

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const OUT_WIDTH = 600
const OUT_HEIGHT = 200
const INK = '#1a1a1a'

export const typedToPng = (name: string, fontFamily: string) => {
  const canvas = document.createElement('canvas')
  canvas.width = OUT_WIDTH
  canvas.height = OUT_HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  let size = 72
  ctx.font = `${size}px ${fontFamily}`
  while (size > 24 && ctx.measureText(name).width > OUT_WIDTH - 40) {
    size -= 4
    ctx.font = `${size}px ${fontFamily}`
  }
  ctx.fillStyle = INK
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(name, OUT_WIDTH / 2, OUT_HEIGHT / 2)
  return canvas.toDataURL('image/png')
}

// Any PNG/JPEG → PNG that fits 600×200, so the API's size limit is never hit.
export const imageToPng = (src: string) =>
  new Promise<string>((resolve) => {
    const img = new Image()
    img.onload = () => {
      const scale = Math.min(1, OUT_WIDTH / img.width, OUT_HEIGHT / img.height)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(img.width * scale))
      canvas.height = Math.max(1, Math.round(img.height * scale))
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => resolve('')
    img.src = src
  })

interface Props {
  defaultName?: string
  error?: string
}

const SignatureInput = forwardRef<SignatureInputHandle, Props>(
  ({ defaultName = '', error }, ref) => {
    const { t } = useLingui()
    const [tab, setTab] = useState<Tab>('draw')
    const [typedName, setTypedName] = useState(defaultName)
    const [fontIndex, setFontIndex] = useState(0)
    const [uploaded, setUploaded] = useState('')
    const [uploadError, setUploadError] = useState('')
    const padRef = useRef<null | SignatureCanvas>(null)
    const fileRef = useRef<HTMLInputElement | null>(null)

    useImperativeHandle(ref, () => ({
      toDataUrl: async () => {
        if (tab === 'draw') {
          const pad = padRef.current
          return !pad || pad.isEmpty()
            ? ''
            : pad.getTrimmedCanvas().toDataURL('image/png')
        }
        if (tab === 'type') {
          const name = typedName.trim()
          return name ? typedToPng(name, TYPED_FONTS[fontIndex]) : ''
        }
        return uploaded ? imageToPng(uploaded) : ''
      },
    }))

    const onFile = (file?: File) => {
      setUploadError('')
      if (!file) return
      if (!['image/jpeg', 'image/jpg', 'image/png'].includes(file.type)) {
        setUploadError(t`Upload a PNG or JPG image.`)
        return
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        setUploadError(t`The image must be 5 MB or smaller.`)
        return
      }
      const reader = new FileReader()
      reader.onload = () => setUploaded(String(reader.result || ''))
      reader.readAsDataURL(file)
    }

    const tabs: { id: Tab; label: string }[] = [
      { id: 'draw', label: t`Draw` },
      { id: 'type', label: t`Type` },
      { id: 'upload', label: t`Upload` },
    ]

    return (
      <div className='flex flex-col gap-3'>
        <div className='flex gap-4 border-b border-gray-3' role='tablist'>
          {tabs.map((item) => (
            <button
              aria-selected={tab === item.id}
              key={item.id}
              role='tab'
              type='button'
              className={`-mb-px border-b-2 px-0.5 py-2 text-13 font-semibold transition-colors ${
                tab === item.id
                  ? 'border-primary-9 text-gray-13'
                  : 'border-transparent text-gray-9 hover:text-gray-11'
              }`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'draw' && (
          <div className='flex flex-col gap-1'>
            <div className='rounded-lg border border-gray-4 bg-surface'>
              <SignatureCanvas
                canvasProps={{ className: 'h-40 w-full rounded-lg' }}
                penColor={INK}
                ref={padRef}
              />
            </div>
            <div className='flex justify-end'>
              <Button
                label={t`Clear`}
                size='sm'
                variant='ghost'
                onClick={() => padRef.current?.clear()}
              />
            </div>
          </div>
        )}

        {tab === 'type' && (
          <div className='flex flex-col gap-3'>
            <input
              className='h-9 w-full rounded-lg border border-gray-3 bg-surface-primary px-3 text-13 text-gray-13 outline-none placeholder:text-gray-8 focus:border-blue-8 focus:ring-2 focus:ring-blue-3'
              placeholder={t`Type your name`}
              value={typedName}
              onChange={(e) => setTypedName(e.target.value)}
            />
            <div className='grid grid-cols-2 gap-2'>
              {TYPED_FONTS.map((font, i) => (
                <button
                  aria-pressed={fontIndex === i}
                  key={font}
                  style={{ fontFamily: font }}
                  type='button'
                  className={`text-24 flex h-16 items-center justify-center truncate rounded-lg border px-2 text-gray-13 transition-all active:scale-95 ${
                    fontIndex === i
                      ? 'border-blue-8 bg-blue-2'
                      : 'border-gray-3 bg-surface-primary hover:border-gray-5 hover:bg-gray-2'
                  }`}
                  onClick={() => setFontIndex(i)}
                >
                  {typedName.trim() || t`Your signature`}
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'upload' && (
          <div className='flex flex-col gap-2'>
            <input
              accept='image/png,image/jpeg'
              className='hidden'
              ref={fileRef}
              type='file'
              onChange={(e) => onFile(e.target.files?.[0])}
            />
            <button
              className='flex h-40 w-full items-center justify-center rounded-lg border border-dashed border-gray-4 bg-gray-1 transition-colors hover:border-gray-6 hover:bg-gray-2'
              type='button'
              onClick={() => fileRef.current?.click()}
            >
              {uploaded ? (
                <img
                  alt={t`Uploaded signature`}
                  className='max-h-36 max-w-full object-contain'
                  src={uploaded}
                />
              ) : (
                <span className='text-13 text-gray-10'>
                  {t`Click to upload a PNG or JPG of your signature`}
                </span>
              )}
            </button>
            {uploadError && (
              <span className='text-12 text-red-9'>{uploadError}</span>
            )}
          </div>
        )}

        {error && <span className='text-12 text-red-9'>{error}</span>}
      </div>
    )
  },
)

SignatureInput.displayName = 'SignatureInput'

export default SignatureInput

import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import SignatureCanvas from 'react-signature-canvas'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import {
  imageToPng,
  MAX_UPLOAD_BYTES,
  TYPED_FONTS,
  typedToPng,
} from './SignatureInput'

type Mode = 'draw' | 'type' | 'upload'

// Signature field for forms: draw, type (pick a style) or upload an image.
// The value is a PNG data URL.
interface SignaturePadFieldProps {
  disabled?: boolean
  value?: string
  onChange: (value: string) => void
}

// Pencil cursor over the pad (hotspot at the tip, bottom left).
const PENCIL_CURSOR =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%231a1a1a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z'/></svg>\") 2 22, crosshair"

// The drawing as a PNG data URL, cropped to the ink. If cropping fails the whole canvas is used,
// so a drawn signature is never lost.
const padToPng = (pad: SignatureCanvas) => {
  try {
    return pad.getTrimmedCanvas().toDataURL('image/png')
  } catch {
    return pad.getCanvas().toDataURL('image/png')
  }
}

const SignaturePadField = ({
  disabled,
  value,
  onChange,
}: SignaturePadFieldProps) => {
  const { t } = useLingui()
  const padRef = useRef<null | SignatureCanvas>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [mode, setMode] = useState<Mode>('draw')
  const [drawing, setDrawing] = useState(false)
  const [typed, setTyped] = useState('')
  const [fontIndex, setFontIndex] = useState(0)
  const [uploadError, setUploadError] = useState('')
  const hasValue = typeof value === 'string' && value.startsWith('data:image')

  if (disabled) {
    return (
      <div className='flex h-28 w-full items-center justify-center overflow-hidden rounded-lg border border-gray-4 bg-surface'>
        {hasValue ? (
          <img
            alt={t`Signature`}
            className='h-full w-full object-contain'
            src={value}
          />
        ) : (
          <span className='text-14 text-gray-8'>{t`No signature`}</span>
        )}
      </div>
    )
  }

  const switchMode = (next: Mode) => {
    if (next === mode) return
    setMode(next)
    setUploadError('')
    setDrawing(false)
    setTyped('')
    onChange('')
  }

  const emitTyped = (name: string, font: number) =>
    onChange(name.trim() ? typedToPng(name.trim(), TYPED_FONTS[font]) : '')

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
    reader.onload = async () =>
      onChange(await imageToPng(String(reader.result)))
    reader.readAsDataURL(file)
  }

  const modes: { icon: string; id: Mode; label: string }[] = [
    { icon: 'lucide:pen-line', id: 'draw', label: t`Draw` },
    { icon: 'lucide:type', id: 'type', label: t`Type` },
    { icon: 'lucide:upload', id: 'upload', label: t`Upload` },
  ]

  const clearButton = (onClear: () => void) => (
    <button
      aria-label={t`Clear`}
      className='inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-gray-9 transition-colors hover:bg-gray-3 hover:text-gray-12 active:bg-gray-4'
      title={t`Clear`}
      type='button'
      onClick={onClear}
    >
      <Icon height={14} name='lucide:rotate-ccw' width={14} />
    </button>
  )

  const showClear =
    (mode === 'draw' && drawing) ||
    (mode === 'type' && Boolean(typed)) ||
    (mode === 'upload' && hasValue)

  const onClear = () => {
    padRef.current?.clear()
    if (fileRef.current) fileRef.current.value = ''
    setDrawing(false)
    setTyped('')
    onChange('')
  }

  return (
    <div className='relative h-32 w-full overflow-hidden rounded-lg border border-gray-4 bg-surface transition-colors focus-within:border-primary-9 hover:border-gray-6'>
      {mode === 'draw' && (
        <>
          <SignatureCanvas
            penColor='#1a1a1a'
            ref={padRef}
            canvasProps={{
              className: 'h-full w-full',
              style: { cursor: PENCIL_CURSOR },
            }}
            onBegin={() => setDrawing(true)}
            onEnd={() => {
              const pad = padRef.current
              if (!pad) return
              const empty = pad.isEmpty()
              setDrawing(!empty)
              onChange(empty ? '' : padToPng(pad))
            }}
          />
          {!drawing && (
            <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 text-gray-8'>
              <Icon height={20} name='lucide:pen-line' width={20} />
              <span className='text-13'>{t`Sign here`}</span>
            </div>
          )}
          <span className='pointer-events-none absolute inset-x-4 bottom-5 h-px bg-gray-4' />
        </>
      )}

      {mode === 'type' && (
        <>
          <input
            aria-label={t`Type your name`}
            autoComplete='off'
            className='absolute inset-x-4 top-5 h-12 bg-transparent text-center text-[32px] text-gray-13 outline-none placeholder:font-sans placeholder:text-14 placeholder:text-gray-8'
            placeholder={t`Type your name`}
            spellCheck={false}
            style={{ fontFamily: TYPED_FONTS[fontIndex] }}
            type='text'
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              emitTyped(e.target.value, fontIndex)
            }}
          />
          <span className='pointer-events-none absolute inset-x-4 bottom-10 h-px bg-gray-4' />
          <div className='absolute inset-x-3 bottom-1.5 flex items-center justify-center gap-1.5'>
            {TYPED_FONTS.map((font, index) => (
              <button
                aria-label={t`Signature style`}
                aria-pressed={index === fontIndex}
                key={font}
                style={{ fontFamily: font }}
                type='button'
                className={cn(
                  'h-6 min-w-10 cursor-pointer rounded-md border px-2 text-16 leading-none transition-colors',
                  index === fontIndex
                    ? 'border-primary-9 bg-primary-3 text-gray-13'
                    : 'border-gray-4 text-gray-10 hover:border-gray-6 hover:bg-gray-2',
                )}
                onClick={() => {
                  setFontIndex(index)
                  emitTyped(typed, index)
                }}
              >
                Aa
              </button>
            ))}
          </div>
        </>
      )}

      {mode === 'upload' &&
        (hasValue ? (
          <img
            alt={t`Signature`}
            className='h-full w-full object-contain p-3'
            src={value}
          />
        ) : (
          <button
            className='flex h-full w-full cursor-pointer flex-col items-center justify-center gap-1 text-gray-9 transition-colors hover:bg-gray-2 hover:text-gray-11 active:bg-gray-3'
            type='button'
            onClick={() => fileRef.current?.click()}
          >
            <Icon height={20} name='lucide:upload' width={20} />
            <span className='text-13 font-medium'>{t`Upload signature`}</span>
            <span className='text-12 text-gray-8'>
              {uploadError || t`PNG or JPG, up to 5 MB`}
            </span>
          </button>
        ))}
      <input
        accept='image/png,image/jpeg'
        className='hidden'
        ref={fileRef}
        type='file'
        onChange={(e) => onFile(e.target.files?.[0])}
      />

      <div className='absolute top-1.5 right-1.5 z-10 flex items-center gap-1'>
        {showClear && clearButton(onClear)}
        <div
          className='inline-flex gap-0.5 rounded-md bg-gray-3 p-0.5'
          role='tablist'
        >
          {modes.map((item) => (
            <button
              aria-label={item.label}
              aria-selected={mode === item.id}
              key={item.id}
              role='tab'
              title={item.label}
              type='button'
              className={cn(
                'inline-flex size-6 cursor-pointer items-center justify-center rounded transition-colors',
                mode === item.id
                  ? 'bg-surface text-primary-11 shadow-2xs'
                  : 'text-gray-9 hover:text-gray-12',
              )}
              onClick={() => switchMode(item.id)}
            >
              <Icon height={14} name={item.icon} width={14} />
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export default SignaturePadField

import { useLingui } from '@lingui/react/macro'
import { type ChangeEvent, useRef } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import { isPortalHeaderColor } from '@/pages/portal/helpers/portalHeaderTheme'

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
// The logo is kept inside the portal settings, so it is shrunk to header size
const LOGO_MAX_HEIGHT = 96
const LOGO_MAX_WIDTH = 480

type Props = {
  headerColor?: string
  headerLogo?: string
  headerTextColor?: string
  // Only the changed values; the page merges them into the portal branding
  onChange: (next: {
    headerColor?: string
    headerLogo?: string
    headerTextColor?: string
  }) => void
}

// One color swatch + hex, opening the system color picker; Reset clears it
const ColorPick = ({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (hex: string) => void
}) => {
  const { t } = useLingui()
  return (
    <div className='flex min-h-14 items-center gap-3 rounded-xl border border-gray-3 bg-surface px-3 py-2.5 transition hover:border-primary-6'>
      <label className='relative flex min-w-0 flex-1 cursor-pointer items-center gap-3'>
        <span
          className='size-8 shrink-0 rounded-md border border-gray-4 bg-surface shadow-sm'
          style={value ? { backgroundColor: value } : undefined}
        />
        <span className='min-w-0 flex-1'>
          <span className='block text-13/5 font-semibold text-gray-12'>
            {label}
          </span>
          <span className='block font-mono text-12/5 text-gray-10'>
            {value || t`Default`}
          </span>
        </span>
        <input
          aria-label={label}
          className='absolute inset-0 cursor-pointer opacity-0'
          type='color'
          value={value || '#ffffff'}
          onChange={(event) => onChange(event.currentTarget.value)}
        />
      </label>
      {value ? (
        <Button
          className='shrink-0'
          color='gray'
          label={t`Reset`}
          size='sm'
          variant='ghost'
          onClick={() => onChange('')}
        />
      ) : null}
    </div>
  )
}

const shrinkLogo = (dataUrl: string) =>
  new Promise<string>((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const scale = Math.min(
        1,
        LOGO_MAX_HEIGHT / image.height,
        LOGO_MAX_WIDTH / image.width,
      )
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(image.width * scale))
      canvas.height = Math.max(1, Math.round(image.height * scale))
      const context = canvas.getContext('2d')
      if (!context) {
        reject(new Error('Canvas is not available'))
        return
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      resolve(canvas.toDataURL('image/png'))
    }
    image.onerror = () => reject(new Error('Unreadable image'))
    image.src = dataUrl
  })

// Portal Configuration → banner color and logo shown on this portal only
const PortalBrandingFields = ({
  headerColor,
  headerLogo,
  headerTextColor,
  onChange,
}: Props) => {
  const { t } = useLingui()
  const inputRef = useRef<HTMLInputElement>(null)
  const color = isPortalHeaderColor(headerColor) ? headerColor : ''
  const textColor = isPortalHeaderColor(headerTextColor) ? headerTextColor : ''

  const readFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      showToast({
        message: t`Please upload an image file such as PNG or JPG.`,
        variant: 'error',
      })
      return
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast({
        message: t`This file is too large. Please upload a file smaller than 5 MB.`,
        variant: 'error',
      })
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') return
      shrinkLogo(reader.result)
        .then((logo) => onChange({ headerLogo: logo }))
        .catch(() =>
          showToast({
            message: t`This image could not be read. Try another file.`,
            variant: 'error',
          }),
        )
    }
    reader.readAsDataURL(file)
  }

  return (
    <div className='flex flex-col gap-3'>
      <div>
        <p className='text-13 font-semibold text-gray-12'>{t`Branding`}</p>
        <p className='text-12 text-gray-10'>
          {t`Shown in the portal's top bar with the portal name. Leave empty to use your company branding.`}
        </p>
      </div>
      <div className='grid gap-3 md:grid-cols-2'>
        <ColorPick
          label={t`Banner color`}
          value={color}
          onChange={(hex) => onChange({ headerColor: hex })}
        />
        <ColorPick
          label={t`Banner text color`}
          value={textColor}
          onChange={(hex) => onChange({ headerTextColor: hex })}
        />

        <div className='flex min-h-14 items-center gap-3 rounded-xl border border-gray-3 bg-surface px-3 py-2.5 transition hover:border-primary-6 md:col-span-2'>
          <span className='flex h-8 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border border-gray-4 bg-gray-2'>
            {headerLogo ? (
              <img
                alt={t`Portal logo`}
                className='max-h-full max-w-full object-contain'
                src={headerLogo}
              />
            ) : (
              <Icon className='size-4 text-gray-9' name='lucide:image' />
            )}
          </span>
          <span className='min-w-0 flex-1 text-13/5 font-semibold text-gray-12'>
            {t`Logo`}
          </span>
          <Button
            className='shrink-0'
            color='gray'
            label={headerLogo ? t`Replace` : t`Upload`}
            size='sm'
            variant='outline'
            onClick={() => inputRef.current?.click()}
          />
          {headerLogo ? (
            <Button
              className='shrink-0'
              color='gray'
              label={t`Remove`}
              size='sm'
              variant='ghost'
              onClick={() => onChange({ headerLogo: '' })}
            />
          ) : null}
          <input
            accept='image/*'
            className='hidden'
            ref={inputRef}
            type='file'
            onChange={readFile}
          />
        </div>
      </div>
    </div>
  )
}

export default PortalBrandingFields

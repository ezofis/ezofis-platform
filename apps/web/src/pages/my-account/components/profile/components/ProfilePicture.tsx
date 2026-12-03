import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { removeProfilePhoto, uploadProfilePhoto } from '@/api/v6/profilePhoto'
import Avatar from '@/components/base/Avatar'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import useProfileImage, { profilePhotoKey } from '@/hooks/useProfileImage'
import authUserStore from '@/stores/authUserStore'
import PhotoCropDialog from './PhotoCropDialog'

const MAX_PHOTO_BYTES = 5 * 1024 * 1024
const PHOTO_TYPES = ['image/jpeg', 'image/png']

const getInitials = (name: string) =>
  name
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .join('')
    .toUpperCase()
    .slice(0, 2) || 'U'

const ProfilePicture = () => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const session = authUserStore((state) => state.session)
  const imageUrl = useProfileImage()
  const fileInput = useRef<HTMLInputElement>(null)
  // Which button is waiting on the server, so only that one shows a spinner.
  const [busy, setBusy] = useState<'remove' | 'upload' | null>(null)
  // The photo being positioned in the crop dialog before it is uploaded.
  const [cropping, setCropping] = useState<File | null>(null)
  const name =
    session?.name ||
    (session?.firstName
      ? `${session.firstName} ${session.lastName || ''}`.trim()
      : '')

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: profilePhotoKey(session?.id) })

  const onFileChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // Clear it so choosing the same file again still fires a change.
    event.target.value = ''
    if (!file) return
    if (!PHOTO_TYPES.includes(file.type)) {
      showToast({ message: t`Use a PNG or JPEG image.`, variant: 'error' })
      return
    }
    if (file.size > MAX_PHOTO_BYTES) {
      showToast({
        message: t`The photo must be 5 MB or smaller.`,
        variant: 'error',
      })
      return
    }
    setCropping(file)
  }

  const onCropped = async (photo: File) => {
    setBusy('upload')
    const result = await uploadProfilePhoto(photo)
    if (!result.error) await refresh()
    setBusy(null)
    if (!result.error) setCropping(null)
    showToast(
      result.error
        ? { message: result.error, variant: 'error' }
        : { message: t`Your profile photo is updated.`, variant: 'success' },
    )
  }

  const onRemove = async () => {
    setBusy('remove')
    const result = await removeProfilePhoto()
    if (!result.error) await refresh()
    setBusy(null)
    showToast(
      result.error
        ? { message: result.error, variant: 'error' }
        : { message: t`Your profile photo is removed.`, variant: 'success' },
    )
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='text-sm font-medium text-gray-13'>{t`Profile Picture`}</div>
      <div className='flex items-center gap-5 rounded-[14px] border border-[var(--border-default)] bg-surface p-4'>
        <Avatar
          className='rounded-full border border-gray-4'
          image={imageUrl}
          imageLabel='user picture'
          initials={getInitials(name)}
          size={60}
        />
        <div className='flex min-h-15 flex-col justify-between gap-2'>
          <div className='flex items-center gap-2'>
            <input
              accept='image/png,image/jpeg'
              className='hidden'
              ref={fileInput}
              type='file'
              onChange={onFileChosen}
            />
            <Button
              color='gray'
              disabled={busy !== null}
              icon='lucide:upload'
              label={imageUrl ? t`Change` : t`Upload`}
              loading={busy === 'upload'}
              variant='outline'
              onClick={() => fileInput.current?.click()}
            />
            {imageUrl ? (
              <Button
                color='red'
                disabled={busy !== null}
                icon='lucide:trash-2'
                label={t`Remove`}
                loading={busy === 'remove'}
                variant='outline'
                onClick={() => void onRemove()}
              />
            ) : null}
          </div>
          <div className='text-xs text-gray-10'>
            {t`We support PNGs and JPEGs under 5MB`}
          </div>
        </div>
      </div>
      <PhotoCropDialog
        file={cropping}
        saving={busy === 'upload'}
        onCancel={() => setCropping(null)}
        onSave={(photo) => void onCropped(photo)}
      />
    </div>
  )
}

ProfilePicture.displayName = 'ProfilePicture'
export default ProfilePicture

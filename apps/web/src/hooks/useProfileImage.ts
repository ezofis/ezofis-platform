import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { getProfilePhoto } from '@/api/v6/profilePhoto'
import authUserStore from '@/stores/authUserStore'

export const profilePhotoKey = (userId?: string) => ['profile-photo', userId]

/**
 * The signed-in user's profile photo as an address an <img> can show, or ''
 * when there is none (initials are shown then). The photo is stored by the
 * API, so it is the same on every device.
 */
export default function useProfileImage() {
  const userId = authUserStore((state) => state.session?.id)
  const { data } = useQuery({
    enabled: Boolean(userId),
    queryFn: getProfilePhoto,
    queryKey: profilePhotoKey(userId),
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  const [imageUrl, setImageUrl] = useState('')
  useEffect(() => {
    if (!data) {
      setImageUrl('')
      return
    }
    const url = URL.createObjectURL(data)
    setImageUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [data])

  return imageUrl
}

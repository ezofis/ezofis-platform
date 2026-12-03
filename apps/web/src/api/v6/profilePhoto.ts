import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

const errorOf = (e: unknown, fallback: string) =>
  getV6ApiErrorMessage(
    (e as { response?: { data?: unknown } })?.response?.data,
    fallback,
  )

/** GET /user/avatar: the signed-in user's photo, or null when there is none. */
export const getProfilePhoto = async (): Promise<Blob | null> => {
  try {
    const { data } = await axiosV6.get<Blob>('/user/avatar', {
      responseType: 'blob',
      skipCancellation: true,
    })
    return data && data.size > 0 ? data : null
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404)
      return null
    throw e
  }
}

/** POST /user/avatar: replace the photo (PNG or JPEG, up to 5 MB). */
export const uploadProfilePhoto = async (file: File) => {
  const form = new FormData()
  form.append('file', file)
  try {
    await axiosV6.post('/user/avatar', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, "We couldn't upload the photo. Try again.") }
  }
}

/** DELETE /user/avatar: remove the photo. */
export const removeProfilePhoto = async () => {
  try {
    await axiosV6.delete('/user/avatar')
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, "We couldn't remove the photo. Try again.") }
  }
}

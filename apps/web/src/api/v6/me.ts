import { axiosV6 } from '../axios'

export type ShareGuestStatus = {
  /** True when the user only belongs to tenants through shares (no organization of their own). */
  isExternal: boolean
}

/** GET /me/share-guest: whether the signed-in user is only a share guest. */
export const getShareGuestStatus = async (): Promise<ShareGuestStatus> => {
  const { data } = await axiosV6({
    method: 'GET',
    skipCancellation: true,
    url: '/me/share-guest',
  })
  return { isExternal: Boolean((data as ShareGuestStatus | null)?.isExternal) }
}

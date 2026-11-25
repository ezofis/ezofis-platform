import authUserStore from '@/stores/authUserStore'
import { dismissKey } from './guideModel'

/** The key under which "Don't show again" is remembered for this person. */
export const useGuideDismissKey = () =>
  authUserStore((s) => dismissKey(s.session?.tenantId, s.session?.id))

export default useGuideDismissKey

import authUserStore from '@/stores/authUserStore'
import { isAdminRole } from '@/utils/sessionPermissions'

/**
 * Only admins choose and pay for a plan (the API's billing and license endpoints are admin only). Everyone else
 * sees that the workspace is view only and is asked to have their admin upgrade, without an Upgrade button.
 */
export const canUpgradeNow = () =>
  isAdminRole(authUserStore.getState().session?.role)

const useCanUpgrade = () => authUserStore((s) => isAdminRole(s.session?.role))

export default useCanUpgrade

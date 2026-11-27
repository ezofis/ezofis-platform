import { useCurrentLicense } from '@/features/license/api'
import PlanBilling from '../plan-billing/PlanBilling'
import LicenseSettings from './LicenseSettings'

/**
 * Settings → License & Subscription. A paid workspace sees its license (usage, plan, Manage billing); a trial picks a
 * plan and pays (Plan → Billing details → Review).
 */
export default function LicenseSubscription({
  onBack,
}: {
  onBack: () => void
}) {
  const { data, isLoading } = useCurrentLicense()
  if (isLoading) return null
  return data?.isPaid && !data.isTrial ? (
    <LicenseSettings onBack={onBack} />
  ) : (
    <PlanBilling onBack={onBack} />
  )
}

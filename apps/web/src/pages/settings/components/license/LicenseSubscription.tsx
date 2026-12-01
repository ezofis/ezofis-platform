import { useBillingConfig, useCurrentLicense } from '@/features/license/api'
import PlanBilling from '../plan-billing/PlanBilling'
import SubscribedBilling from '../plan-billing/SubscribedBilling'
import LicenseSettings from './LicenseSettings'

/**
 * Settings → License & Subscription. A workspace that pays online sees Plan → Billing details → Invoices; another
 * paid workspace sees its license; a trial picks a plan and pays.
 */
export default function LicenseSubscription({
  onBack,
}: {
  onBack: () => void
}) {
  const { data, isLoading } = useCurrentLicense()
  const billing = useBillingConfig()
  if (isLoading || billing.isLoading) return null
  if (!data?.isPaid || data.isTrial) return <PlanBilling onBack={onBack} />
  if (billing.data?.hasSubscription)
    return <SubscribedBilling license={data} onBack={onBack} />
  return <LicenseSettings onBack={onBack} />
}

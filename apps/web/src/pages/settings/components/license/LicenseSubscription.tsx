import { useState } from 'react'
import { useBillingConfig, useCurrentLicense } from '@/features/license/api'
import PlanBilling from '../plan-billing/PlanBilling'
import SubscribedBilling from '../plan-billing/SubscribedBilling'
import LicenseSettings from './LicenseSettings'

/**
 * Settings → License & Subscription. A workspace that pays online sees Plan → Billing details → Invoices (usage is
 * one click away); another paid workspace sees its license; a trial picks a plan and pays.
 */
export default function LicenseSubscription({
  onBack,
}: {
  onBack: () => void
}) {
  const { data, isLoading } = useCurrentLicense()
  const billing = useBillingConfig()
  const [showUsage, setShowUsage] = useState(false)
  if (isLoading || billing.isLoading) return null
  if (!data?.isPaid || data.isTrial) return <PlanBilling onBack={onBack} />
  if (billing.data?.hasSubscription && !showUsage)
    return (
      <SubscribedBilling
        license={data}
        onBack={onBack}
        onViewUsage={() => setShowUsage(true)}
      />
    )
  return (
    <LicenseSettings onBack={showUsage ? () => setShowUsage(false) : onBack} />
  )
}

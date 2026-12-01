import { useEffect } from 'react'
import { useCurrentLicense } from '@/features/license/api'
import useSandboxStore from '@/features/sandbox/useSandboxStore'
import PlanBilling from '../plan-billing/PlanBilling'
import SubscribedBilling from '../plan-billing/SubscribedBilling'

/**
 * Settings → License & Subscription. A paid workspace sees Plan → Billing details → Invoices; a trial picks a plan
 * and pays. (The older license overview, LicenseSettings, is no longer shown.)
 */
export default function LicenseSubscription({
  onBack,
}: {
  onBack: () => void
}) {
  const { data, isLoading } = useCurrentLicense()
  const paid = Boolean(data?.isPaid && !data.isTrial)
  // The top bar's trial chip comes from the sandbox status, loaded once at sign-in. A payment confirmed after that
  // (Stripe webhook, another tab, the Customer Portal) leaves it on "Trial · N days"; reload it once the plan is paid.
  const chipSaysTrial = useSandboxStore((s) => Boolean(s.status?.isTrial))
  const loadSandbox = useSandboxStore((s) => s.load)
  const setSandboxOpen = useSandboxStore((s) => s.setOpen)
  useEffect(() => {
    if (!paid || !chipSaysTrial) return
    setSandboxOpen({ viewOnly: false })
    void loadSandbox()
  }, [paid, chipSaysTrial, loadSandbox, setSandboxOpen])

  if (isLoading) return null
  if (!paid || !data) return <PlanBilling onBack={onBack} />
  return <SubscribedBilling license={data} onBack={onBack} />
}

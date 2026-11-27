import { useNavigate, useRouter } from '@tanstack/react-router'
import PlanBilling from '@/pages/settings/components/plan-billing/PlanBilling'

/**
 * /upgrade: where every Upgrade button lands (trial chip, user menu, trial-ended screen). Shows the same Plan →
 * Billing details → Review screen as Settings → License & Subscription. Kept as its own route because it stays
 * reachable while the trial is view only.
 */
const UpgradePage = () => {
  const navigate = useNavigate()
  const router = useRouter()

  const leave = () => {
    if (globalThis.history.length > 1) router.history.back()
    else void navigate({ to: '/' })
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <PlanBilling onBack={leave} />
    </div>
  )
}

export default UpgradePage

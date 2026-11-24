import { useNavigate, useRouter } from '@tanstack/react-router'
import UpgradePlans from '@/features/license/UpgradePlans'
import useSandboxStore from '@/features/sandbox/useSandboxStore'

/**
 * /upgrade: the plan page (Starter / Business / Enterprise). Upgrading issues and applies the license key at once,
 * so nothing has to be typed in. Reachable while the trial is view only.
 */
const UpgradePage = () => {
  const navigate = useNavigate()
  const router = useRouter()
  const load = useSandboxStore((s) => s.load)
  const setOpen = useSandboxStore((s) => s.setOpen)

  const leave = () => {
    if (globalThis.history.length > 1) router.history.back()
    else void navigate({ to: '/' })
  }

  return (
    <div className='h-full overflow-auto p-4 md:p-8'>
      <UpgradePlans
        onClose={leave}
        onUpgraded={() => {
          // Paid now: the trial chip, lock and view-only mode go away; Create sandbox may appear.
          setOpen({ viewOnly: false })
          void load()
        }}
      />
    </div>
  )
}

export default UpgradePage

import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import useSandboxStore from './useSandboxStore'

/**
 * A thin progress bar across the top while the app switches between the App and the Sandbox,
 * so the person can see the switch is running until the page reloads.
 */
export default function SwitchingBar() {
  const { t } = useLingui()
  const switching = useSandboxStore((s) => s.switching)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    if (!switching) {
      setWidth(0)
      return
    }
    // Start next frame so the width change animates; it slows down and waits near the end for the reload.
    const id = requestAnimationFrame(() => setWidth(90))
    return () => cancelAnimationFrame(id)
  }, [switching])

  if (!switching) return null
  return (
    <div
      aria-label={t`Switching workspace`}
      aria-valuemax={100}
      aria-valuemin={0}
      className='pointer-events-none fixed inset-x-0 top-0 z-[2000] h-1 bg-primary-2'
      role='progressbar'
    >
      <div
        className='h-full rounded-r-full bg-primary-6 transition-[width] duration-[8000ms] ease-out'
        style={{ width: `${width}%` }}
      />
    </div>
  )
}

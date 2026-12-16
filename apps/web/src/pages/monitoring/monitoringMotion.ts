import { createContext, useContext, useEffect, useState } from 'react'

/** True on the live view ("Last hour"): charts mark their newest point as it moves. */
export const LiveContext = createContext(false)

/**
 * How the Live Monitoring charts move: `animate` glides lines and bars to new values on each refresh,
 * `pulse` marks the newest point on the live view. Both are off when the system asks for less motion.
 */
export function useChartMotion() {
  const live = useContext(LiveContext)
  const [reduced, setReduced] = useState(prefersReducedMotion)
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    )
      return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = () => setReduced(query.matches)
    query.addEventListener?.('change', onChange)
    return () => query.removeEventListener?.('change', onChange)
  }, [])
  return { animate: !reduced, pulse: live && !reduced }
}

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** Recharts animation settings: a short ease-out glide to the new values. */
export const GLIDE = {
  animationDuration: 700,
  animationEasing: 'ease-out' as const,
}

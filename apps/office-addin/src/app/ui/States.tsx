import { useEffect, useState } from 'react'

import { Icon } from './icons'

// One look for "working on it" and "that didn't work" in every screen, so the pane never just sits there: a spinner
// with what is happening (and, if it takes long, a word that it is still going), or the problem with a way forward.

/** After this long, a loading state says it is still working. */
export const SLOW_AFTER_MS = 8_000

/** True once `active` has lasted `ms`. */
export function useSlow(active = true, ms = SLOW_AFTER_MS): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!active) return
    const t = window.setTimeout(() => setSlow(true), ms)
    return () => window.clearTimeout(t)
  }, [active, ms])
  return slow
}

/** "Still working…" once a wait has gone on for a while; nothing before. */
export function SlowHint({ active = true, text = 'Still working… this can take a moment.' }: { active?: boolean; text?: string }) {
  const slow = useSlow(active)
  return slow ? <span className="slow-hint">{text}</span> : null
}

/** A spinner with what is loading. `compact`: a single line inside a sheet or list. */
export function Loading({ text, compact = false }: { text: string; compact?: boolean }) {
  return (
    <div className={compact ? 'state compact' : 'state'} role="status" aria-live="polite">
      <span className={compact ? 'spin sm' : 'spin'} aria-hidden="true" />
      <span className="state-text">{text}</span>
      <SlowHint />
    </div>
  )
}

/** What went wrong, and a button to try again when there is one. */
export function ErrorState({ message, onRetry, retryLabel = 'Try again', compact = false }: { message: string; onRetry?: () => void; retryLabel?: string; compact?: boolean }) {
  return (
    <div className={compact ? 'state compact err' : 'state err'} role="alert">
      <span className="state-ic" aria-hidden="true">
        <Icon name="info" size={compact ? 16 : 20} />
      </span>
      <span className="state-text">{message}</span>
      {onRetry && (
        <button className={compact ? 'clr' : 'btn'} onClick={onRetry}>
          <Icon name="refresh" size={compact ? 14 : 16} />
          {retryLabel}
        </button>
      )}
    </div>
  )
}

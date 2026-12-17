import { useState } from 'react'

import type { SessionTenant } from '../auth/session'
import { SilentSignInError } from '../auth/silent'
import { logIssue } from '../log'
import { Icon } from '../ui/icons'
import { usePaged } from '../ui/Pager'
import { Notice } from './SaveParts'
import { Sheet } from '../ui/Sheet'

interface Props {
  tenants: SessionTenant[]
  currentId: string
  /** Signs in to that organisation; throws a SilentSignInError (one plain sentence) when it can't. */
  onSwitch: (tenantId: string) => Promise<void>
  onClose: () => void
}

/**
 * "Switch organisation": for an account that belongs to more than one organisation (EZOFIS testers; live users have one).
 * Choosing one signs in to it with the same Microsoft account; if it can't, the sheet stays and says why, and the
 * current organisation keeps working.
 */
export function OrganisationSheet({ tenants, currentId, onSwitch, onClose }: Props) {
  const [picked, setPicked] = useState(currentId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const paged = usePaged(tenants, 8)

  async function choose() {
    if (picked === currentId || busy) return
    setBusy(true)
    setError(null)
    try {
      await onSwitch(picked)
      // The panel starts again in the new organisation: nothing more to do here.
    } catch (e) {
      if (!(e instanceof SilentSignInError)) logIssue('Sign-in', 'Switching organisation stopped unexpectedly', e)
      setError(e instanceof SilentSignInError ? e.message : "EZOFIS couldn't switch organisation. Please try again.")
      setBusy(false)
    }
  }

  return (
    <Sheet
      title="Switch organisation"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button className="btn full" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn pri full" onClick={() => void choose()} disabled={busy || picked === currentId}>
            {busy ? 'Switching…' : 'Switch'}
          </button>
        </>
      }
    >
      {error && <Notice alert>{error}</Notice>}
      {paged.shown.map((t) => (
        <label key={t.tenantId} className="opt">
          <input type="radio" name="org" checked={picked === t.tenantId} disabled={busy} onChange={() => setPicked(t.tenantId)} />
          <span className="v">
            <Icon name="folder" size={16} stroke={1.8} />
          </span>
          <span className="fname">
            {t.name}
            {t.tenantId === currentId && <span className="meta"> · current</span>}
          </span>
        </label>
      ))}
      {paged.pager}
    </Sheet>
  )
}

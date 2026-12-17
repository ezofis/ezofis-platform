import { useLingui } from '@lingui/react/macro'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useMcpTopbarStore from '@/stores/useMcpTopbarStore'
import { flag, START_IN_SANDBOX_KEY } from './startInSandbox'
import useSandboxStore from './useSandboxStore'
import './sandbox.css'

const seenKey = (tenantId: string) => `ezofis.sandboxTip.${tenantId}`

const wasSeen = (tenantId: string) => {
  try {
    return localStorage.getItem(seenKey(tenantId)) === '1'
  } catch {
    return true
  }
}

/**
 * One-time tip for an App without a sandbox (trial or paid), pointing at the profile menu (like a game's first-run hint): the
 * workspace can have a sandbox to practise in. Shown once per workspace while it has no sandbox yet, as a small
 * tooltip under the profile menu trigger (in <body>, measured from the trigger, so no page toolbar covers it).
 */
const SandboxTip = () => {
  const { t } = useLingui()
  const isGuestShare = useIsGuestShare()
  const status = useSandboxStore((s) => s.status)
  // Creates the sandbox if needed and opens it (no confirm screen).
  const askCreateSandbox = useSandboxStore((s) => s.askCreateSandbox)
  // Not while a sandbox screen is up (confirm, progress, running in the background).
  const busy = useSandboxStore(
    (s) => s.confirmCreateOpen || s.progressOpen || s.bgCreating,
  )
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)
  // The "Connect AI" pop-up covers the same corner: this tip steps aside while it is open, and the "Connect AI" tip waits for this one.
  const mcpOpened = useMcpTopbarStore((s) => s.opened)
  const setSandboxTipPending = useMcpTopbarStore((s) => s.setSandboxTipPending)

  // Any App without a sandbox (trial or paid), unless onboarding already chose to start in the Sandbox.
  const eligible =
    !isGuestShare &&
    !busy &&
    !!status &&
    status.environment === 'live' &&
    !status.locked &&
    status.canCreateSandbox &&
    flag.get(START_IN_SANDBOX_KEY) !== '1'
  const pending = eligible && !!status && !open && !wasSeen(status.tenantId)
  const showing = eligible && open

  useEffect(() => {
    setSandboxTipPending(pending || showing)
    return () => setSandboxTipPending(false)
  }, [pending, showing, setSandboxTipPending])

  useEffect(() => {
    if (!eligible || !status) return
    if (wasSeen(status.tenantId)) return
    // Let the page settle first, so the tip does not flash during the upgrade celebration.
    const timer = setTimeout(() => setOpen(true), 1200)
    return () => clearTimeout(timer)
  }, [eligible, status])

  useLayoutEffect(() => {
    if (!open) return
    // The anchor sits inside the profile trigger's box; measure that box.
    const measure = () =>
      setRect(anchor.current?.parentElement?.getBoundingClientRect() ?? null)
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [open])

  if (!eligible || !status) return null
  if (!open || mcpOpened) return <span ref={anchor} hidden />

  const dismiss = () => {
    try {
      localStorage.setItem(seenKey(status.tenantId), '1')
    } catch {
      // ignore: the tip just shows again next time
    }
    setOpen(false)
  }

  const right = rect ? Math.max(8, window.innerWidth - rect.right - 4) : 16
  // A small tooltip like the sandbox banner's (i): one short text and Open Sandbox under the profile menu.
  // A click anywhere closes it for good.
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <>
          <div aria-hidden='true' className='sbx-tip-catch' onClick={dismiss} />
          <div
            className='sbx-tip sbx-tip-simple'
            role='tooltip'
            style={{ right, top: (rect?.bottom ?? 56) + 12 }}
          >
            <button
              aria-label={t`Close`}
              className='sbx-tip-x'
              type='button'
              onClick={dismiss}
            >
              <Icon name='lucide:x' />
            </button>
            <p>
              {t`Practise first in your Sandbox: try your workflow with demo data and sample invoices. Nothing there changes your live App.`}
            </p>
            <div className='sbx-tip-simple-act'>
              <Button
                icon='lucide:flask-conical'
                label={t`Open Sandbox`}
                size='sm'
                onClick={() => {
                  dismiss()
                  askCreateSandbox()
                }}
              />
            </div>
          </div>
        </>,
        document.body,
      )}
    </>
  )
}

SandboxTip.displayName = 'SandboxTip'
export default SandboxTip

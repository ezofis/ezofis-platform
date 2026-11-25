import { useLingui } from '@lingui/react/macro'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import {
  AUTO_OPEN_SANDBOX_KEY,
  flag,
  START_IN_SANDBOX_KEY,
} from './startInSandbox'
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
 * workspace can now have a sandbox to practise in. Shown once per workspace while it has no sandbox yet; "Create
 * sandbox" opens the usual confirm dialog. Placed next to the profile menu trigger in the top bar; the dim layer,
 * ring and card go to <body> (fixed, measured from the trigger) so no page toolbar can cover them.
 */
const SandboxTip = () => {
  const { t } = useLingui()
  const isGuestShare = useIsGuestShare()
  const status = useSandboxStore((s) => s.status)
  const askCreateSandbox = useSandboxStore((s) => s.askCreateSandbox)
  // Not while a sandbox screen is up (confirm, progress, running in the background).
  const busy = useSandboxStore(
    (s) => s.confirmCreateOpen || s.progressOpen || s.bgCreating,
  )
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const [rect, setRect] = useState<DOMRect | null>(null)

  // Any App without a sandbox (trial or paid), unless onboarding already chose to start in the Sandbox.
  const eligible =
    !isGuestShare &&
    !busy &&
    !!status &&
    status.environment === 'live' &&
    !status.locked &&
    status.canCreateSandbox &&
    flag.get(START_IN_SANDBOX_KEY) !== '1'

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
  if (!open) return <span ref={anchor} hidden />

  const dismiss = () => {
    try {
      localStorage.setItem(seenKey(status.tenantId), '1')
    } catch {
      // ignore: the tip just shows again next time
    }
    setOpen(false)
  }

  const right = rect ? Math.max(8, window.innerWidth - rect.right - 4) : 16
  return (
    <>
      <span ref={anchor} hidden />
      {createPortal(
        <>
          <div aria-hidden='true' className='sbx-tip-dim' onClick={dismiss} />
          {rect && (
            <span
              aria-hidden='true'
              className='sbx-tip-ring'
              style={{
                height: rect.height + 8,
                left: rect.left - 4,
                top: rect.top - 4,
                width: rect.width + 8,
              }}
            />
          )}
          <div
            aria-labelledby='sbx-tip-title'
            className='sbx-tip'
            role='dialog'
            style={{ right, top: (rect?.bottom ?? 56) + 14 }}
          >
            <button
              aria-label={t`Close`}
              className='sbx-tip-x'
              type='button'
              onClick={dismiss}
            >
              <Icon name='lucide:x' />
            </button>
            <div className='sbx-tip-hd'>
              <span className='sbx-tip-ic'>
                <Icon name='lucide:flask-conical' />
              </span>
              <div>
                <span className='sbx-tip-new'>{t`Tip`}</span>
                <b id='sbx-tip-title'>{t`Practise safely in a sandbox`}</b>
              </div>
            </div>
            <p>
              {t`A sandbox is a private copy of your setup: try new folders, forms and workflows there before your team sees them. Your real documents stay untouched.`}
            </p>
            <p className='sbx-tip-where'>
              <Icon name='lucide:circle-user-round' />
              {t`Find it any time in your profile menu → Switch to Sandbox / Switch to App. When you're ready, Push to App moves your setup to live.`}
            </p>
            <div className='sbx-tip-acts'>
              <Button
                label={t`Got it`}
                size='sm'
                variant='outline'
                onClick={dismiss}
              />
              <Button
                icon='lucide:flask-conical'
                label={t`Switch to Sandbox`}
                size='sm'
                onClick={() => {
                  dismiss()
                  flag.set(AUTO_OPEN_SANDBOX_KEY, '1')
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

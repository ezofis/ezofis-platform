import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useCanUpgrade from './useCanUpgrade'
import useSandboxStore from './useSandboxStore'

/** Marks an element disabled because the trial ended: hovering it shows the View only card. */
export const VIEW_ONLY_MARK = 'data-view-only'

type Spot = {
  below: boolean
  // Lined up with the hovered button's left or right edge (right half of the window: right edge).
  side: 'left' | 'right'
  x: number
  y: number
}

const GAP = 8
// Card size, for choosing above or below and keeping it in the window.
const CARD_WIDTH = 280
const CARD_HEIGHT = 150
// The mouse may leave the button and the card for this long (crossing the gap) before the card closes.
const CLOSE_DELAY = 200

const inside = (r: DOMRect | null, x: number, y: number, pad = 0) =>
  Boolean(
    r &&
    r.width > 0 &&
    x >= r.left - pad &&
    x <= r.right + pad &&
    y >= r.top - pad &&
    y <= r.bottom + pad,
  )

/**
 * One card for the whole app while the trial has ended: hovering a create or change button that is disabled for
 * that reason (marked with data-view-only) says why, with an Upgrade button. Found by position, not by mouse
 * events: disabled buttons take no mouse events (pointer-events: none), so the mouse never "enters" them. The card
 * stays open while the mouse is on the button, on the card, or crossing the gap between them.
 */
const ViewOnlyHint = () => {
  const { t } = useLingui()
  const openUpgrade = useSandboxStore((s) => s.openUpgrade)
  // Only an admin upgrades: everyone else is told to ask their admin, without a button.
  const canUpgrade = useCanUpgrade()
  const [spot, setSpot] = useState<null | Spot>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const anchor = useRef<DOMRect | null>(null)

  useEffect(() => {
    let frame = 0
    let closeTimer = 0
    const close = () => {
      anchor.current = null
      setSpot(null)
    }
    const onMove = (event: PointerEvent) => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const { clientX: x, clientY: y } = event
        // Still on the open card, its button, or the gap between them: keep it.
        const card = cardRef.current?.getBoundingClientRect() ?? null
        if (inside(card, x, y, GAP) || inside(anchor.current, x, y)) {
          clearTimeout(closeTimer)
          closeTimer = 0
          return
        }
        const hit = [
          ...document.querySelectorAll<HTMLElement>(`[${VIEW_ONLY_MARK}]`),
        ]
          .map((el) => el.getBoundingClientRect())
          .find((r) => inside(r, x, y))
        if (!hit) {
          if (anchor.current && !closeTimer)
            closeTimer = window.setTimeout(() => {
              closeTimer = 0
              close()
            }, CLOSE_DELAY)
          return
        }
        clearTimeout(closeTimer)
        closeTimer = 0
        anchor.current = hit
        const below = hit.bottom + GAP + CARD_HEIGHT <= window.innerHeight
        const side =
          hit.left + hit.width / 2 > window.innerWidth / 2 ? 'right' : 'left'
        setSpot({
          below,
          side,
          x:
            side === 'right'
              ? Math.max(GAP, window.innerWidth - hit.right)
              : Math.max(
                  GAP,
                  Math.min(hit.left, window.innerWidth - CARD_WIDTH - GAP),
                ),
          y: below ? hit.bottom + GAP : hit.top - GAP,
        })
      })
    }
    document.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('scroll', close, true)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(closeTimer)
      document.removeEventListener('pointermove', onMove)
      document.removeEventListener('scroll', close, true)
    }
  }, [])

  if (!spot) return null
  return (
    <div
      className='sbx-view-only-card animate-in fade-in zoom-in-95 fixed z-[1000000] w-[280px] overflow-hidden rounded-xl border border-gray-3 bg-surface shadow-2xl duration-150'
      ref={cardRef}
      role='dialog'
      // Position comes from the hovered button, so it cannot be a fixed class.
      style={{
        ...(spot.side === 'right' ? { right: spot.x } : { left: spot.x }),
        top: spot.y,
        transform: spot.below ? undefined : 'translateY(-100%)',
      }}
    >
      {/* Eyebrow ("View only · Trial ended"), then the one thing to do: quiet, so the button stays the strong part.
          Sizes are set on purpose: icon 12px (lucide's lock fills its box) with the 11/20 label, title 14/24 semibold, text 12/18, 10px above the button. */}
      <div className='p-3.5'>
        <div className='flex items-center gap-1.5 text-11 leading-5 font-medium text-primary-11'>
          <Icon className='size-3' name='lucide:lock' />
          {t`View only · Trial ended`}
        </div>
        <div className='mt-1 text-14 leading-6 font-semibold text-text-primary'>
          {canUpgrade
            ? t`Upgrade to make changes`
            : t`Ask your admin to upgrade`}
        </div>
        <p className='mt-1 text-12 leading-4.5 text-text-secondary'>
          {t`Everything you built is safe and kept.`}
        </p>
        {canUpgrade && (
          <Button
            className='mt-2.5 w-full justify-center'
            label={t`Upgrade now`}
            size='md'
            suffixIcon='lucide:arrow-right'
            onClick={() => {
              anchor.current = null
              setSpot(null)
              openUpgrade()
            }}
          />
        )}
      </div>
    </div>
  )
}

export default ViewOnlyHint

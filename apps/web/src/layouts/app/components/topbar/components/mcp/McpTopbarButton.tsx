import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import authUserStore from '@/stores/authUserStore'
import useMcpTopbarStore from '@/stores/useMcpTopbarStore'
import cn from '@/utils/cn'
import McpPanel from './McpPanel'
import useMcpConnections from './useMcpConnections'

const seenKey = (tenantId: string | undefined, userId: string | undefined) =>
  `ezofis.mcpTip.${tenantId ?? 'none'}.${userId ?? 'none'}`

const readSeen = (key: string) => {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return true
  }
}

/**
 * "Connect AI" in the top bar: opens the AI tools (MCP) pop-up. Shows "New" and a one-time tip
 * until the person opens it, and a green dot once a tool is connected. It stays bright while MCP is off, since an Admin can switch it on from the pop-up.
 * Hidden where MCP is not available on this EZOFIS environment at all.
 */
export default function McpTopbarButton() {
  const { t } = useLingui()
  const session = authUserStore((s) => s.session)
  const status = useQuery({
    queryFn: mcpApi.status,
    queryKey: mcpKeys.status,
    retry: false,
    staleTime: 5 * 60_000,
  })
  const connections = useMcpConnections(status.data)
  const opened = useMcpTopbarStore((s) => s.opened)
  const open = useMcpTopbarStore((s) => s.open)
  const close = useMcpTopbarStore((s) => s.close)
  // The Sandbox tip is drawn in the same corner: this tip waits until it has been answered.
  const sandboxTipPending = useMcpTopbarStore((s) => s.sandboxTipPending)
  const key = seenKey(session?.tenantId, session?.id)
  const [seen, setSeen] = useState(() => readSeen(key))
  const anchorRef = useRef<HTMLDivElement>(null)

  const data = status.data
  if (!data?.platformEnabled) return null

  const markSeen = () => {
    if (seen) return
    setSeen(true)
    try {
      localStorage.setItem(key, '1')
    } catch {
      // ignore: the tip shows again next time
    }
  }

  const toggle = () => {
    markSeen()
    if (opened) close()
    else open(connections.used.length ? 'connected' : 'connect')
  }

  const off = !data.organizationEnabled
  const connected = !off && connections.used.length > 0
  const usedCount = connections.used.length
  const label = connected
    ? t`AI tools: ${usedCount} connected`
    : off
      ? t`AI tools: off`
      : t`Connect AI`

  const target = (
    <div className='relative' ref={anchorRef}>
      <button
        aria-expanded={opened}
        aria-haspopup='dialog'
        aria-label={label}
        data-testid='mcp-topbar-button'
        title={label}
        type='button'
        className={cn(
          'animate-in fade-in relative inline-flex h-7 items-center gap-1.5 rounded-full border border-primary-6 bg-primary-2 pr-2 pl-[9px] text-13 font-medium text-primary-11 transition-all duration-150 hover:-translate-y-px hover:border-primary-9 hover:bg-primary-3 active:translate-y-0 active:scale-[0.97] max-md:size-8 max-md:justify-center max-md:rounded-lg max-md:p-0',
          opened && 'border-primary-9 bg-primary-3',
        )}
        onClick={toggle}
      >
        <McpLogo />
        {off ? (
          <span className='max-md:hidden'>
            {t`AI tools`} <span className='text-gray-10'>{t`· off`}</span>
          </span>
        ) : connected ? (
          <>
            <span className='max-md:hidden'>{t`AI tools`}</span>
            <span className='size-[7px] rounded-full bg-green-9 shadow-[0_0_0_2px_var(--green-2)] max-md:absolute max-md:top-1 max-md:right-1' />
            <span className='text-gray-11 max-md:hidden'>{usedCount}</span>
          </>
        ) : (
          <>
            <span className='max-md:hidden'>{t`Connect AI`}</span>
            {!seen ? (
              <span className='rounded-full bg-primary-9 px-1.5 text-[10.5px] leading-4 font-semibold text-white max-md:hidden'>
                {t`New`}
              </span>
            ) : null}
            <span className='absolute top-1 right-1 hidden size-[7px] rounded-full bg-primary-9 shadow-[0_0_0_2px_var(--primary-2)] max-md:block' />
          </>
        )}
      </button>
      {!seen && !opened && !sandboxTipPending ? (
        <McpTip anchor={anchorRef}>
          <p className='text-13 font-semibold text-gray-12'>
            {t`Use EZOFIS from your AI tool`}
          </p>
          <p className='mt-1 text-12 text-gray-11'>
            {t`Connect Claude, Cursor or Copilot and ask it about your requests, documents and workflows.`}
          </p>
          <div className='mt-2 flex justify-end gap-2'>
            <button
              className='rounded-md px-2 py-1 text-12 text-gray-11 transition-colors hover:bg-gray-3 active:scale-[0.97]'
              type='button'
              onClick={markSeen}
            >
              {t`Later`}
            </button>
            <button
              className='rounded-md bg-primary-9 px-2 py-1 text-12 font-medium text-white transition-colors hover:bg-primary-10 active:scale-[0.97]'
              type='button'
              onClick={toggle}
            >
              {t`Show me`}
            </button>
          </div>
        </McpTip>
      ) : null}
    </div>
  )

  return (
    <div className='mr-2.5 inline-flex max-md:mr-0.5' data-mcp-toggle>
      {target}
      {opened ? (
        <McpFloatingPanel onClose={close}>
          <McpPanel status={data} onClose={close} />
        </McpFloatingPanel>
      ) : null}
    </div>
  )
}

/**
 * The pop-up sits against the right edge of the screen, just under the top bar (like a side panel),
 * so it has room whatever the screen size: up to 540px wide, full width less a small margin on phones,
 * and as tall as the space under the top bar allows. Closes on Escape or a click outside it; clicks on
 * anything marked data-mcp-toggle (the button, the Playground icon) toggle it themselves.
 */
function McpFloatingPanel({
  children,
  onClose,
}: {
  children: React.ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(64)
  // Middle of the "AI tools" button: the pointer on the pop-up's top edge aims at it.
  const [pointerX, setPointerX] = useState<null | number>(null)

  useEffect(() => {
    const place = () => {
      const bar = document.querySelector('.sbx-topbar')
      setTop(Math.round((bar?.getBoundingClientRect().bottom ?? 56) + 8))
      const button = document
        .querySelector('[data-testid=mcp-topbar-button]')
        ?.getBoundingClientRect()
      setPointerX(button ? Math.round(button.left + button.width / 2) : null)
    }
    place()
    const onDown = (e: MouseEvent) => {
      const el = e.target as Element | null
      if (!el || ref.current?.contains(el)) return
      if (el.closest('[data-mcp-toggle]')) return
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('resize', place)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return createPortal(
    <>
      {/* A light dim behind the pop-up. It lets clicks through: the button and the page still answer. */}
      <div
        className='animate-in fade-in pointer-events-none fixed inset-0 z-[299] bg-[var(--overlay-backdrop)] opacity-60 duration-150'
        data-testid='mcp-topbar-backdrop'
        aria-hidden
      />
      {pointerX !== null ? (
        <div
          className='fixed z-[301] size-4 rotate-45 border-t border-l border-primary-7 bg-surface-raised'
          data-testid='mcp-topbar-pointer'
          style={{ left: pointerX - 8, top: top - 8 }}
          aria-hidden
        />
      ) : null}
      <div
        className='animate-in fade-in slide-in-from-top-1 fixed top-[var(--mcp-top)] right-3 z-[300] w-[min(540px,calc(100vw-24px))] overflow-hidden rounded-lg border border-gray-3 bg-surface-raised shadow-lg duration-150 max-sm:right-2 max-sm:w-[calc(100vw-16px)] [&_[data-testid=mcp-topbar-panel]]:max-h-[min(calc(100dvh-var(--mcp-top)-12px),840px)]'
        ref={ref}
        style={{ '--mcp-top': `${top}px` } as React.CSSProperties}
      >
        {children}
      </div>
    </>,
    document.body,
  )
}

/** The Model Context Protocol logo (the same mark as in the design). */
function McpLogo() {
  return (
    <svg
      className='size-[15px] shrink-0'
      fill='currentColor'
      fillRule='evenodd'
      viewBox='0 0 24 24'
      aria-hidden
    >
      <path d='M15.688 2.343a2.588 2.588 0 00-3.61 0l-9.626 9.44a.863.863 0 01-1.203 0 .823.823 0 010-1.18l9.626-9.44a4.313 4.313 0 016.016 0 4.116 4.116 0 011.204 3.54 4.3 4.3 0 013.609 1.18l.05.05a4.115 4.115 0 010 5.9l-8.706 8.537a.274.274 0 000 .393l1.788 1.754a.823.823 0 010 1.18.863.863 0 01-1.203 0l-1.788-1.753a1.92 1.92 0 010-2.754l8.706-8.538a2.47 2.47 0 000-3.54l-.05-.049a2.588 2.588 0 00-3.607-.003l-7.172 7.034-.002.002-.098.097a.863.863 0 01-1.204 0 .823.823 0 010-1.18l7.273-7.133a2.47 2.47 0 00-.003-3.537z' />
      <path d='M14.485 4.703a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a4.115 4.115 0 000 5.9 4.314 4.314 0 006.016 0l7.12-6.982a.823.823 0 000-1.18.863.863 0 00-1.204 0l-7.119 6.982a2.588 2.588 0 01-3.61 0 2.47 2.47 0 010-3.54l7.12-6.982z' />
    </svg>
  )
}

/**
 * The one-time tip under the button. It renders on the page itself (a portal), placed from the button's
 * position, so the page content below the top bar (the filter toolbar, tables) can never cover it.
 */
function McpTip({
  anchor,
  children,
}: {
  anchor: React.RefObject<HTMLDivElement | null>
  children: React.ReactNode
}) {
  const [pos, setPos] = useState<{ right: number; top: number } | null>(null)

  useEffect(() => {
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      setPos({
        right: Math.max(8, Math.round(window.innerWidth - rect.right)),
        top: Math.round(rect.bottom + 8),
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [anchor])

  if (!pos) return null

  return createPortal(
    <div
      className='animate-in fade-in slide-in-from-top-1 fixed z-[300] w-64 max-w-[calc(100vw-16px)] rounded-lg border border-primary-5 bg-surface-raised p-3 shadow-md'
      data-testid='mcp-topbar-tip'
      role='note'
      style={{ right: pos.right, top: pos.top }}
    >
      {children}
    </div>,
    document.body,
  )
}

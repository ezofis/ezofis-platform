import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import IconButton from '@/components/base/button/IconButton'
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
 * Icon-only "AI tools" plug button in the top bar, next to Quick Help: opens the AI tools (MCP) pop-up. Shows "New" and a one-time tip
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
      <IconButton
        aria-expanded={opened}
        aria-haspopup='dialog'
        ariaLabel={label}
        color='gray'
        data-testid='mcp-topbar-button'
        icon='lucide:plug'
        tooltip={label}
        variant='ghost'
        className={cn(
          'relative',
          opened || connected
            ? 'text-primary-11 hover:text-primary-12'
            : 'text-gray-11 hover:text-gray-13',
          off && 'opacity-60',
        )}
        onClick={toggle}
      >
        {off ? null : (
          <span className='absolute top-1 right-1 size-2 rounded-full bg-primary-9 shadow-[0_0_0_2px_var(--gray-1)]' />
        )}
      </IconButton>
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
    <div className='inline-flex' data-mcp-toggle>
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
 * anything marked data-mcp-toggle (the button) toggle it themselves.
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

  useEffect(() => {
    const place = () => {
      const bar = document.querySelector('.sbx-topbar')
      setTop(Math.round((bar?.getBoundingClientRect().bottom ?? 56) + 8))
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

import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { mcpApi, mcpKeys } from '@/api/v6/mcp'
import IconButton from '@/components/base/button/IconButton'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import authUserStore from '@/stores/authUserStore'
import useMcpTopbarStore from '@/stores/useMcpTopbarStore'

const hiddenKey = (tenantId?: string, userId?: string) =>
  `ezofis.mcpStrip.${tenantId ?? 'none'}.${userId ?? 'none'}`

/**
 * "Ask your own AI about this dashboard": a quiet strip under the dashboard charts that opens the
 * top bar's AI tools (MCP) pop-up. Only when this person can connect a tool; can be hidden.
 */
export default function McpAskStrip() {
  const { t } = useLingui()
  const session = authUserStore((s) => s.session)
  const open = useMcpTopbarStore((s) => s.open)
  const key = hiddenKey(session?.tenantId, session?.id)
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  // The same query as the top-bar button, so no extra call.
  const status = useQuery({
    queryFn: mcpApi.status,
    queryKey: mcpKeys.status,
    retry: false,
    staleTime: 5 * 60_000,
  })

  if (hidden || !status.data?.ready) return null

  const hide = () => {
    setHidden(true)
    try {
      localStorage.setItem(key, '1')
    } catch {
      // ignore: it shows again next time
    }
  }

  return (
    <div
      className='animate-in fade-in slide-in-from-top-1 mx-4 mt-3 flex items-center gap-3 rounded-xl border border-primary-4 bg-primary-2 px-3 py-2'
      data-testid='mcp-ask-strip'
    >
      <AiBrandIcon className='size-4 shrink-0' />
      <p className='min-w-0 flex-1 text-13 text-gray-11'>
        <span className='font-medium text-gray-12'>{t`Ask your own AI about this dashboard.`}</span>{' '}
        <span className='max-sm:hidden'>
          {t`Claude, Cursor or Copilot can read these numbers for you.`}
        </span>
      </p>
      <button
        className='shrink-0 rounded-md px-2 py-1 text-13 font-medium text-primary-11 transition-colors hover:bg-primary-3 active:scale-[0.97]'
        type='button'
        onClick={() => open('connect')}
      >
        {t`Connect AI`}
      </button>
      <IconButton
        ariaLabel={t`Hide`}
        color='gray'
        icon='lucide:x'
        size='xs'
        variant='ghost'
        onClick={hide}
      />
    </div>
  )
}

import type { ReactNode } from 'react'
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLiveRun } from '@/api/v6/agentRuns'
import useAgentLive, {
  LIVE_POLL_MS,
  liveRefetchInterval,
  MAX_IDLE_POLLS,
} from './useAgentLive'

const api = vi.hoisted(() => ({ getAgentRunLive: vi.fn() }))
vi.mock('@/api/v6/agentRuns', () => api)

const live: AgentLiveRun = {
  runId: 'r1',
  status: 'running',
  steps: [{ kind: 'current', label: 'Starting' }],
}

const wrap = () => {
  const client = new QueryClient()
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

afterEach(() => vi.clearAllMocks())

describe('liveRefetchInterval', () => {
  it('polls every 2.5 s while a run is running', () => {
    expect(liveRefetchInterval(live, 1)).toBe(LIVE_POLL_MS)
    expect(LIVE_POLL_MS).toBeGreaterThanOrEqual(2000)
    expect(LIVE_POLL_MS).toBeLessThanOrEqual(3000)
  })
  it('keeps asking, more slowly, for a while when nothing runs yet, then stops', () => {
    expect(liveRefetchInterval(null, 1)).toBeGreaterThan(LIVE_POLL_MS)
    expect(liveRefetchInterval(null, MAX_IDLE_POLLS)).toBe(false)
  })
})

describe('useAgentLive', () => {
  it('requests nothing while the node is not running', async () => {
    const { result } = renderHook(
      () => useAgentLive('wf', 'inst', 'act', false),
      { wrapper: wrap() },
    )
    await new Promise((r) => setTimeout(r, 30))
    expect(api.getAgentRunLive).not.toHaveBeenCalled()
    expect(result.current.live).toBeNull()
  })

  it('requests nothing without a ticket or a node', async () => {
    renderHook(() => useAgentLive('wf', null, 'act', true), { wrapper: wrap() })
    renderHook(() => useAgentLive('wf', 'inst', '', true), { wrapper: wrap() })
    await new Promise((r) => setTimeout(r, 30))
    expect(api.getAgentRunLive).not.toHaveBeenCalled()
  })

  it('reads the progress of the node while it runs', async () => {
    api.getAgentRunLive.mockResolvedValue(live)
    const { result } = renderHook(
      () => useAgentLive('wf', 'inst', 'act', true),
      { wrapper: wrap() },
    )
    await waitFor(() => expect(result.current.live).toEqual(live))
    expect(api.getAgentRunLive).toHaveBeenCalledWith('wf', 'inst', 'act')
  })

  it('stops showing progress when the node stops running', async () => {
    api.getAgentRunLive.mockResolvedValue(live)
    const { rerender, result } = renderHook(
      ({ on }) => useAgentLive('wf', 'inst', 'act', on),
      { initialProps: { on: true }, wrapper: wrap() },
    )
    await waitFor(() => expect(result.current.live).toEqual(live))
    rerender({ on: false })
    expect(result.current.live).toBeNull()
  })

  it('a failing request means no live list, not an error', async () => {
    api.getAgentRunLive.mockRejectedValue(new Error('404'))
    const { result } = renderHook(
      () => useAgentLive('wf', 'inst', 'act', true),
      { wrapper: wrap() },
    )
    await waitFor(() => expect(api.getAgentRunLive).toHaveBeenCalled())
    expect(result.current.live).toBeNull()
  })
})

import type { ReactNode } from 'react'
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import installed from '@/api/v6/__fixtures__/installedAgentDraft.json'
import {
  AgentConflictError,
  agentDraftApi,
  AgentValidationError,
  normalizeDraft,
} from '@/api/v6/agentDraft'
import useAgentDraftEditor from './useAgentDraftEditor'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentDraft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/v6/agentDraft')>()
  return {
    ...real,
    agentDraftApi: {
      rollback: vi.fn(),
      saveSection: vi.fn(),
      getDiff: vi.fn(),
      getDraft: vi.fn(),
      getHistory: vi.fn(),
    },
  }
})

const draft = () => normalizeDraft(installed, 'demo')

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
)

const ready = async () => {
  const hook = renderHook(() => useAgentDraftEditor('demo'), { wrapper })
  await waitFor(() => expect(hook.result.current.content).not.toBeNull())
  return hook
}

beforeEach(() => {
  vi.mocked(agentDraftApi.getDraft).mockResolvedValue(draft())
  vi.mocked(agentDraftApi.getHistory).mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const ok = (etag: string, state: 'draft' | 'live' = 'live', version = 6) => ({
  etag,
  state,
  unchanged: false,
  version,
})

describe('useAgentDraftEditor', () => {
  it('loads the real content and starts clean', async () => {
    const { result } = await ready()
    expect(result.current.content?.skills).toHaveLength(11)
    expect(result.current.content?.rules).toHaveLength(6)
    expect(result.current.dirty).toBe(false)
  })

  it('saves only the changed section with the ETag it read', async () => {
    vi.mocked(agentDraftApi.saveSection).mockResolvedValue(ok('v6-aa'))
    const { result } = await ready()
    act(() =>
      result.current.edit((p) => ({ ...p, instructions: 'Be very careful' })),
    )
    expect(result.current.dirty).toBe(true)
    await act(async () => {
      await result.current.saveNow()
    })
    expect(agentDraftApi.saveSection).toHaveBeenCalledTimes(1)
    expect(agentDraftApi.saveSection).toHaveBeenCalledWith(
      'demo',
      'instructions',
      'Be very careful',
      'v5-0123456789abcdef',
    )
    expect(result.current.save).toMatchObject({
      kind: 'saved',
      result: { state: 'live', version: 6 },
    })
  })

  it('chains the new ETag across sections and reports the last result', async () => {
    vi.mocked(agentDraftApi.saveSection)
      .mockResolvedValueOnce(ok('v6-aa', 'live', 6))
      .mockResolvedValueOnce(ok('v7-bb', 'draft', 7))
    const { result } = await ready()
    act(() =>
      result.current.edit((p) => ({
        ...p,
        instructions: 'new',
        rules: p.rules.slice(1),
      })),
    )
    await act(async () => {
      await result.current.saveNow()
    })
    const calls = vi.mocked(agentDraftApi.saveSection).mock.calls
    expect(calls.map((c) => c[1])).toEqual(['instructions', 'rules'])
    expect(calls[1][3]).toBe('v6-aa')
    expect(result.current.save).toMatchObject({
      result: { state: 'draft', version: 7 },
    })
  })

  it('shows nothing saved when the server found no change', async () => {
    vi.mocked(agentDraftApi.saveSection).mockResolvedValue({
      ...ok('v5-x'),
      unchanged: true,
    })
    const { result } = await ready()
    act(() => result.current.edit((p) => ({ ...p, instructions: 'x' })))
    await act(async () => {
      await result.current.saveNow()
    })
    expect(result.current.save).toEqual({ kind: 'idle' })
  })

  it('keeps the edits and shows a conflict on a stale ETag; reload drops them', async () => {
    vi.mocked(agentDraftApi.saveSection).mockRejectedValue(
      new AgentConflictError(),
    )
    const { result } = await ready()
    act(() => result.current.edit((p) => ({ ...p, instructions: 'mine' })))
    await act(async () => {
      await result.current.saveNow()
    })
    expect(result.current.save).toEqual({ kind: 'conflict' })
    expect(result.current.content?.instructions).toBe('mine')
    vi.mocked(agentDraftApi.getDraft).mockResolvedValue({
      ...draft(),
      etag: 'v9-z',
      instructions: 'theirs',
    })
    await act(async () => {
      await result.current.reload()
    })
    await waitFor(() =>
      expect(result.current.content?.instructions).toBe('theirs'),
    )
    expect(result.current.dirty).toBe(false)
  })

  it('surfaces server validation messages', async () => {
    vi.mocked(agentDraftApi.saveSection).mockRejectedValue(
      new AgentValidationError([{ message: 'Skill name is not allowed' }]),
    )
    const { result } = await ready()
    act(() => result.current.edit((p) => ({ ...p, instructions: 'x' })))
    await act(async () => {
      await result.current.saveNow()
    })
    expect(result.current.save).toEqual({
      issues: [{ message: 'Skill name is not allowed' }],
      kind: 'invalid',
    })
  })

  it('does not call the API while a name is invalid', async () => {
    const { result } = await ready()
    act(() =>
      result.current.edit((p) => ({
        ...p,
        skills: [{ ...p.skills[0], name: 'bad`name' }, ...p.skills.slice(1)],
      })),
    )
    expect(result.current.problems.length).toBeGreaterThan(0)
    await act(async () => {
      await result.current.saveNow()
    })
    expect(agentDraftApi.saveSection).not.toHaveBeenCalled()
  })

  it('rolls back with the ETag and the pending-draft flag', async () => {
    vi.mocked(agentDraftApi.rollback).mockResolvedValue({
      etag: 'v8',
      state: 'live',
      version: 8,
    })
    const { result } = await ready()
    await act(async () => {
      await result.current.rollbackTo(3)
    })
    expect(agentDraftApi.rollback).toHaveBeenCalledWith(
      'demo',
      3,
      'v5-0123456789abcdef',
      false,
    )
    expect(result.current.save).toMatchObject({
      kind: 'saved',
      result: { version: 8 },
    })
  })

  it('reports a failed load as an error, with no content', async () => {
    vi.mocked(agentDraftApi.getDraft).mockRejectedValue(new Error('404'))
    const hook = renderHook(() => useAgentDraftEditor('demo'), { wrapper })
    await waitFor(() => expect(hook.result.current.isError).toBe(true))
    expect(hook.result.current.content).toBeNull()
  })
})

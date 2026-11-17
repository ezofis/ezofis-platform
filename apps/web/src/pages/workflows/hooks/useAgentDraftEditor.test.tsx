import type { ReactNode } from 'react'
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentConflictError,
  type AgentDraft,
  agentDraftApi,
  AgentValidationError,
} from '@/api/v6/agentDraft'
import useAgentDraftEditor from './useAgentDraftEditor'

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentDraft', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/v6/agentDraft')>()
  return {
    ...real,
    agentDraftApi: {
      improveInstructions: vi.fn(),
      rollback: vi.fn(),
      save: vi.fn(),
      getDraft: vi.fn(),
      getVersion: vi.fn(),
    },
  }
})

const draft = (over: Partial<AgentDraft> = {}): AgentDraft => ({
  etag: 'e1',
  gated: false,
  improveAvailable: false,
  instructions: 'Be careful',
  knowledge: [],
  liveVersion: 11,
  rules: [],
  skills: [],
  slug: 'demo',
  tables: [],
  usedByWorkflows: 2,
  version: 11,
  ...over,
})

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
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
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('useAgentDraftEditor', () => {
  it('starts clean, becomes dirty on edit, and saves with the ETag', async () => {
    vi.mocked(agentDraftApi.save).mockResolvedValue({
      etag: 'e2',
      state: 'live',
      version: 12,
    })
    const { result } = await ready()
    expect(result.current.dirty).toBe(false)
    act(() =>
      result.current.edit((p) => ({ ...p, instructions: 'Be very careful' })),
    )
    expect(result.current.dirty).toBe(true)
    await act(async () => {
      await result.current.saveNow()
    })
    expect(agentDraftApi.save).toHaveBeenCalledWith(
      'demo',
      'e1',
      expect.objectContaining({ instructions: 'Be very careful' }),
    )
    expect(result.current.save).toEqual({
      kind: 'saved',
      result: { etag: 'e2', state: 'live', version: 12 },
    })
  })

  it('reports a gated save as a draft', async () => {
    vi.mocked(agentDraftApi.save).mockResolvedValue({
      etag: 'e2',
      state: 'draft',
      version: 12,
    })
    const { result } = await ready()
    act(() => result.current.edit((p) => ({ ...p, instructions: 'x' })))
    await act(async () => {
      await result.current.saveNow()
    })
    expect(result.current.save).toMatchObject({
      kind: 'saved',
      result: { state: 'draft', version: 12 },
    })
  })

  it('keeps the edits and shows a conflict when the ETag is stale; reload drops them', async () => {
    vi.mocked(agentDraftApi.save).mockRejectedValue(new AgentConflictError())
    const { result } = await ready()
    act(() => result.current.edit((p) => ({ ...p, instructions: 'mine' })))
    await act(async () => {
      await result.current.saveNow()
    })
    expect(result.current.save).toEqual({ kind: 'conflict' })
    expect(result.current.content?.instructions).toBe('mine')
    vi.mocked(agentDraftApi.getDraft).mockResolvedValue(
      draft({ etag: 'e9', instructions: 'theirs' }),
    )
    await act(async () => {
      await result.current.reload()
    })
    await waitFor(() =>
      expect(result.current.content?.instructions).toBe('theirs'),
    )
    expect(result.current.save).toEqual({ kind: 'idle' })
    expect(result.current.dirty).toBe(false)
  })

  it('surfaces server validation messages', async () => {
    vi.mocked(agentDraftApi.save).mockRejectedValue(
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

  it('does not call the API while something is invalid', async () => {
    const { result } = await ready()
    act(() =>
      result.current.edit((p) => ({
        ...p,
        skills: [
          {
            body: '',
            description: '',
            enabled: true,
            id: 'a',
            mode: 'always',
            name: 'a',
          },
        ],
      })),
    )
    expect(result.current.problems.length).toBeGreaterThan(0)
    await act(async () => {
      await result.current.saveNow()
    })
    expect(agentDraftApi.save).not.toHaveBeenCalled()
  })

  it('rolls back through the API as a new save', async () => {
    vi.mocked(agentDraftApi.rollback).mockResolvedValue({
      etag: 'e3',
      state: 'live',
      version: 13,
    })
    const { result } = await ready()
    await act(async () => {
      await result.current.rollbackTo('v9')
    })
    expect(agentDraftApi.rollback).toHaveBeenCalledWith('demo', 'v9')
    expect(result.current.save).toMatchObject({
      kind: 'saved',
      result: { version: 13 },
    })
  })

  it('reports an unavailable draft API without throwing', async () => {
    vi.mocked(agentDraftApi.getDraft).mockRejectedValue(new Error('404'))
    const hook = renderHook(() => useAgentDraftEditor('demo'), { wrapper })
    await waitFor(() => expect(hook.result.current.isError).toBe(true))
    expect(hook.result.current.content).toBeNull()
  })
})

// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteWorkflowRequestDraft,
  saveWorkflowRequestDraft,
} from '@/api/v6/workflowRequestDrafts'
import { usePortalDraftAutoSave } from './usePortalDraftAutoSave'

vi.mock('@/api/v6/workflowRequestDrafts', () => ({
  deleteWorkflowRequestDraft: vi.fn(),
  markWorkflowRequestDraftSubmitted: vi.fn(),
  saveWorkflowRequestDraft: vi.fn(),
}))

const save = vi.mocked(saveWorkflowRequestDraft)
const remove = vi.mocked(deleteWorkflowRequestDraft)

const renderDraft = () =>
  renderHook(
    ({ values }) =>
      usePortalDraftAutoSave({
        draftId: 'draft-1',
        enabled: true,
        initialVersion: 0,
        userEdited: true,
        values,
        workflowId: 'workflow-1',
      }),
    { initialProps: { values: { name: '' } } },
  )

// Types a value and lets the delayed save start
const type = async (
  hook: ReturnType<typeof renderDraft>,
  name: string,
): Promise<void> => {
  hook.rerender({ values: { name } })
  await act(() => vi.advanceTimersByTimeAsync(2000))
}

describe('usePortalDraftAutoSave discard', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    save.mockReset()
    remove.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for a running save before deleting, then saves no more', async () => {
    let finishSave = () => {}
    save.mockReturnValue(
      new Promise((resolve) => {
        finishSave = () => resolve({ kind: 'saved', version: 1 })
      }),
    )
    remove.mockResolvedValue({ error: '' })
    const hook = renderDraft()
    await type(hook, 'a')

    let discarded: Promise<string> | undefined
    act(() => {
      discarded = hook.result.current.discard()
    })
    expect(remove).not.toHaveBeenCalled()

    await act(async () => {
      finishSave()
      await discarded
    })
    expect(remove).toHaveBeenCalledWith('draft-1')

    await type(hook, 'ab')
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('keeps saving when the delete fails', async () => {
    save.mockResolvedValue({ kind: 'saved', version: 1 })
    remove.mockResolvedValue({ error: 'Something went wrong' })
    const hook = renderDraft()
    await type(hook, 'a')

    let error = ''
    await act(async () => {
      error = await hook.result.current.discard()
    })
    expect(error).toBe('Something went wrong')

    await type(hook, 'ab')
    expect(save).toHaveBeenCalledTimes(2)
  })
})

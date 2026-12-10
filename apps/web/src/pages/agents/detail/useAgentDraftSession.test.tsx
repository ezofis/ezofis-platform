import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentConflictError,
  type AgentDraft,
  agentDraftApi,
  normalizeDraft,
} from '@/api/v6/agentDraft'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

import { DraftBanners, DraftSaveState } from './DraftStatus'
import useAgentDraftSession from './useAgentDraftSession'

// Built at runtime from the contract's editor view.
const baseDraft = (): AgentDraft =>
  normalizeDraft(
    JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          '../../contracts/agent-builder/fixtures/draft/draft.get.web.json',
        ),
        'utf8',
      ),
    ),
    'toy',
  )
const version = (n: number, instructions: string): AgentDraft => ({
  ...baseDraft(),
  etag: `v${n}-test`,
  headVersion: n,
  instructions,
})

const onSaved = vi.fn()
function Harness() {
  const session = useAgentDraftSession('toy', { delayMs: 20, onSaved })
  return (
    <div>
      <textarea
        aria-label='Instructions'
        value={session.editor.content?.instructions ?? ''}
        onChange={(e) =>
          session.editor.edit((p) => ({ ...p, instructions: e.target.value }))
        }
      />
      <DraftSaveState session={session} />
      <DraftBanners session={session} />
    </div>
  )
}

const type = async (text: string) => {
  const box = await screen.findByLabelText('Instructions')
  await waitFor(() => expect((box as HTMLTextAreaElement).value).not.toBe(''))
  fireEvent.change(box, { target: { value: text } })
}

let server: AgentDraft
beforeEach(() => {
  vi.restoreAllMocks()
  onSaved.mockReset()
  server = version(1, 'Original text.')
  vi.spyOn(agentDraftApi, 'getDraft').mockImplementation(async () => server)
  vi.spyOn(agentDraftApi, 'getHistory').mockResolvedValue([])
})
afterEach(cleanup)

describe('useAgentDraftSession (autosave and conflicts)', () => {
  it('saves once after a pause, with the ETag it read', async () => {
    const save = vi
      .spyOn(agentDraftApi, 'saveSection')
      .mockImplementation(async (_s, _sec, value) => {
        server = version(2, String(value))
        return { etag: 'v2-test', state: 'live', unchanged: false, version: 2 }
      })
    renderWithProviders(<Harness />)
    await type('New text.')
    expect(screen.getByTestId('agent-save-state').textContent).toBe(
      'Unsaved changes',
    )
    await waitFor(() =>
      expect(screen.getByTestId('agent-save-state').textContent).toBe(
        'Saved and live (version 2)',
      ),
    )
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(
      'toy',
      'instructions',
      'New text.',
      'v1-test',
    )
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('keeps what is typed while a save is running', async () => {
    let finish = () => {}
    const save = vi
      .spyOn(agentDraftApi, 'saveSection')
      .mockImplementationOnce(async (_s, _sec, value) => {
        await new Promise<void>((resolve) => (finish = resolve))
        server = version(2, String(value))
        return { etag: 'v2-test', state: 'live', unchanged: false, version: 2 }
      })
      .mockImplementation(async (_s, _sec, value) => {
        server = version(3, String(value))
        return { etag: 'v3-test', state: 'live', unchanged: false, version: 3 }
      })
    renderWithProviders(<Harness />)
    await type('First.')
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    await type('First. And more.')
    finish()
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1][2]).toBe('First. And more.')
    expect(
      (screen.getByLabelText('Instructions') as HTMLTextAreaElement).value,
    ).toBe('First. And more.')
  })

  it('a gated save reads "Saved just now (draft)"', async () => {
    vi.spyOn(agentDraftApi, 'saveSection').mockImplementation(
      async (_s, _sec, value) => {
        server = { ...version(2, String(value)), pendingDraft: true }
        return { etag: 'v2-test', state: 'draft', unchanged: false, version: 2 }
      },
    )
    renderWithProviders(<Harness />)
    await type('Gated text.')
    expect(
      await screen.findByText('Saved just now (draft, version 2)'),
    ).toBeTruthy()
  })

  it('on a conflict: stops, keeps the text, and "Keep mine" saves on top of the newer version', async () => {
    const save = vi
      .spyOn(agentDraftApi, 'saveSection')
      .mockImplementationOnce(async () => {
        // Someone else saved version 2 meanwhile.
        server = version(2, 'Their text.')
        throw new AgentConflictError()
      })
      .mockImplementation(async (_s, _sec, value) => {
        server = version(3, String(value))
        return { etag: 'v3-test', state: 'live', unchanged: false, version: 3 }
      })
    renderWithProviders(<Harness />)
    await type('My text.')
    expect(await screen.findByTestId('agent-conflict-banner')).toBeTruthy()
    // The newer version is read; the person's text stays.
    await waitFor(() => expect(agentDraftApi.getDraft).toHaveBeenCalledTimes(2))
    expect(
      (screen.getByLabelText('Instructions') as HTMLTextAreaElement).value,
    ).toBe('My text.')
    // No autosave while the conflict is open.
    await new Promise((r) => setTimeout(r, 80))
    expect(save).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'See differences' }))
    expect(screen.getByTestId('agent-conflict-diff')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save).toHaveBeenLastCalledWith(
      'toy',
      'instructions',
      'My text.',
      'v2-test',
    )
    await waitFor(() =>
      expect(screen.queryByTestId('agent-conflict-banner')).toBeNull(),
    )
  })

  it('"Use theirs" drops the person\'s text and shows the newer version', async () => {
    vi.spyOn(agentDraftApi, 'saveSection').mockImplementation(async () => {
      server = version(2, 'Their text.')
      throw new AgentConflictError()
    })
    renderWithProviders(<Harness />)
    await type('My text.')
    fireEvent.click(await screen.findByRole('button', { name: 'Use theirs' }))
    await waitFor(() =>
      expect(
        (screen.getByLabelText('Instructions') as HTMLTextAreaElement).value,
      ).toBe('Their text.'),
    )
    expect(screen.queryByTestId('agent-conflict-banner')).toBeNull()
  })

  it('a failed save is not repeated with the same text; Retry sends it again', async () => {
    const save = vi
      .spyOn(agentDraftApi, 'saveSection')
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementation(async (_s, _sec, value) => {
        server = version(2, String(value))
        return { etag: 'v2-test', state: 'live', unchanged: false, version: 2 }
      })
    renderWithProviders(<Harness />)
    await type('Text.')
    expect(await screen.findByText('Not saved.')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 80))
    expect(save).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Saved and live (version 2)')).toBeTruthy()
    expect(save).toHaveBeenCalledTimes(2)
  })
})

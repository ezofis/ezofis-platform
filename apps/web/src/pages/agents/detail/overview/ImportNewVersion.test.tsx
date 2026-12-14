import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const http = vi.hoisted(() => vi.fn())
const reload = vi.hoisted(() => vi.fn())
const editor = vi.hoisted(() => ({
  dirty: false,
  reload,
  server: { etag: 'v3-abc' },
}))

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
vi.mock('@/api/axios', () => ({ axiosV6: http }))
vi.mock('../AgentDetailContext', () => ({
  useAgentDetail: () => ({ session: { editor }, slug: 'enquiries-quote' }),
}))

import ImportNewVersion from './ImportNewVersion'

const checked = {
  changes: {
    changed: true,
    instructions_changed: false,
    rule_sets: { added: [], removed: [] },
    skills: { added: [], removed: [] },
    tables: { added: ['ftl-freight'], removed: [] },
    tools: { added: ['lookup_many'], removed: [] },
  },
  issues: [],
  ok: true,
  warnings: ["Table 'ftl-freight' has no data yet."],
}

const paste = (text: string) =>
  fireEvent.change(screen.getByLabelText('Definition (YAML or JSON)'), {
    target: { value: text },
  })

describe('ImportNewVersion', () => {
  beforeEach(() => {
    http.mockReset()
    reload.mockReset()
    editor.dirty = false
  })
  afterEach(cleanup)

  it('checks the file first, shows what changes, then saves it into this agent with the ETag', async () => {
    const onClose = vi.fn()
    http
      .mockResolvedValueOnce({ data: checked })
      .mockResolvedValueOnce({ data: { live: false } })
    renderWithProviders(<ImportNewVersion onClose={onClose} />)

    paste('agent: ftl-quote')
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))

    expect(await screen.findByText('Ready to save.')).toBeTruthy()
    expect(screen.getByText('Tools added: lookup_many')).toBeTruthy()
    expect(screen.getByText('Tables added: ftl-freight')).toBeTruthy()
    expect(
      screen.getByText("Table 'ftl-freight' has no data yet."),
    ).toBeTruthy()
    expect(http.mock.calls[0][0]).toMatchObject({
      data: { adopt: true, definition: 'agent: ftl-quote' },
      method: 'PUT',
      params: { check: true },
      url: '/agent-builder/agents/enquiries-quote/definition',
    })

    fireEvent.click(
      screen.getByRole('button', { name: 'Save as the new version' }),
    )
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(http.mock.calls[1][0]).toMatchObject({
      data: { adopt: true, definition: 'agent: ftl-quote', etag: 'v3-abc' },
      method: 'PUT',
    })
    expect(http.mock.calls[1][0].params).toBeUndefined()
    expect(reload).toHaveBeenCalled()
  })

  it('lists the problems and offers no save when the file is not valid', async () => {
    http.mockResolvedValueOnce({
      data: {
        changes: null,
        issues: [{ message: 'must be an object', path: 'output' }],
        ok: false,
        warnings: [],
      },
    })
    renderWithProviders(<ImportNewVersion onClose={vi.fn()} />)

    paste('nonsense')
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))

    expect(
      await screen.findByText('This file has problems. Nothing was changed.'),
    ).toBeTruthy()
    expect(screen.getByText('output: must be an object')).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: 'Save as the new version' }),
    ).toBeNull()
  })

  it('will not save over open edits', async () => {
    editor.dirty = true
    http.mockResolvedValueOnce({ data: checked })
    renderWithProviders(<ImportNewVersion onClose={vi.fn()} />)

    paste('agent: ftl-quote')
    fireEvent.click(screen.getByRole('button', { name: 'Check' }))

    expect(
      screen.getByText(
        'Save or undo your open edits first. Importing replaces the whole definition.',
      ),
    ).toBeTruthy()
    const save = await screen.findByRole('button', {
      name: 'Save as the new version',
    })
    expect((save as HTMLButtonElement).disabled).toBe(true)
  })
})

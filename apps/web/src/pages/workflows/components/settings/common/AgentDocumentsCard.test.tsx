// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type DocumentItem, DocumentUploadError } from '@/api/v6/agentData'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const api = vi.hoisted(() => ({
  publishDocument: vi.fn(),
  removeDocument: vi.fn(),
  uploadDocument: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/api/v6/agentData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/v6/agentData')>()),
  agentDataApi: api,
}))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))

import AgentDocumentsCard from './AgentDocumentsCard'

const doc = (
  name: string,
  newest: Partial<DocumentItem['newest']> = {},
  over: Partial<DocumentItem> = {},
): DocumentItem => ({
  declared: true,
  editable: false,
  kind: 'document',
  live_revision: 1,
  name,
  newest: {
    chunks: 2,
    kind: 'document',
    revision: 1,
    rows: 0,
    saved_at: null,
    saved_by: null,
    source: 'upload',
    state: 'live',
    warnings: 0,
    ...newest,
  },
  revisions: 1,
  ...over,
})

const show = (documents: DocumentItem[], onChanged = vi.fn()) => {
  renderWithProviders(
    <AgentDocumentsCard
      disabled={false}
      documents={documents}
      slug='toy'
      onChanged={onChanged}
    />,
  )
  fireEvent.click(screen.getByText('Uploaded documents'))
  return onChanged
}

const choose = (...names: string[]) =>
  fireEvent.change(screen.getByTestId('agent-doc-input'), {
    target: { files: names.map((n) => new File(['x'], n)) },
  })

describe('AgentDocumentsCard', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(cleanup)

  it('uploads the chosen files and reloads the list', async () => {
    api.uploadDocument.mockResolvedValue(undefined)
    const onChanged = show([])
    choose('manual.pdf', 'policy.docx')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(api.uploadDocument.mock.calls.map((c) => c[1].name)).toEqual([
      'manual.pdf',
      'policy.docx',
    ])
  })

  it('says why a file was refused', async () => {
    api.uploadDocument.mockRejectedValue(new DocumentUploadError('too_large'))
    show([])
    choose('big.pdf')
    expect((await screen.findByRole('alert')).textContent).toContain(
      'big.pdf is larger than 50 MB.',
    )
  })

  it('shows processing, failures and the warnings of a scan', () => {
    show([
      doc('a.pdf', { state: 'processing' }),
      doc('b.pdf', { error: 'Not a readable PDF.', state: 'failed' }),
      doc('c.pdf', {
        notices: [{ code: 'ocr_used', message: 'x', pages: [2, 3] }],
      }),
    ])
    expect(screen.getByTestId('agent-doc-a.pdf').textContent).toContain(
      'processing',
    )
    expect(screen.getByTestId('agent-doc-b.pdf').textContent).toContain(
      'Not a readable PDF.',
    )
    expect(screen.getByTestId('agent-doc-c.pdf').textContent).toContain(
      'Read from a scan (pages 2, 3).',
    )
    expect(screen.queryByTestId('agent-doc-remove-a.pdf')).toBeNull()
  })

  it('publishes a draft revision', async () => {
    api.publishDocument.mockResolvedValue({ live: true })
    show([doc('a.pdf', { revision: 3, state: 'draft' }, { declared: false })])
    fireEvent.click(screen.getByTestId('agent-doc-publish-a.pdf'))
    await waitFor(() =>
      expect(api.publishDocument).toHaveBeenCalledWith('toy', 'a.pdf', 3),
    )
  })

  it('asks before removing a document', async () => {
    api.removeDocument.mockResolvedValue({ removed: true })
    show([doc('a.pdf')])
    fireEvent.click(screen.getByTestId('agent-doc-remove-a.pdf'))
    expect(api.removeDocument).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() =>
      expect(api.removeDocument).toHaveBeenCalledWith('toy', 'a.pdf'),
    )
  })
})

// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentRerunDialog from './AgentRerunDialog'

afterEach(() => cleanup())

const base = {
  nodeIsCurrent: false,
  nodeName: 'FTL Quote',
  opened: true,
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
}

describe('AgentRerunDialog documents', () => {
  it('lists the documents the run will use and flags ones added since the last run', () => {
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        lastRunAt='2026-11-20T10:00:00Z'
        attachments={[
          {
            createdAt: '2026-11-20T09:00:00Z',
            id: 'a',
            name: 'old-survey.pdf',
          },
          {
            createdAt: '2026-11-20T12:00:00Z',
            id: 'b',
            name: 'new-survey.pdf',
          },
        ]}
      />,
    )
    expect(screen.getByText('old-survey.pdf')).toBeTruthy()
    expect(screen.getByText('new-survey.pdf')).toBeTruthy()
    // one "New" badge (only the later document)
    expect(screen.getAllByText('New')).toHaveLength(1)
    expect(screen.getByText(/added since the last run/i)).toBeTruthy()
  })

  it('warns and offers to add a document when none are attached', () => {
    const onOpenAttachments = vi.fn()
    const onCancel = vi.fn()
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        attachments={[]}
        onCancel={onCancel}
        onOpenAttachments={onOpenAttachments}
      />,
    )
    expect(screen.getByText(/No documents are attached/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add a document' }))
    expect(onOpenAttachments).toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalled()
  })

  it('confirms the re-run', () => {
    const onConfirm = vi.fn()
    renderWithProviders(
      <AgentRerunDialog {...base} attachments={[]} onConfirm={onConfirm} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Re-run' }))
    expect(onConfirm).toHaveBeenCalledWith(false, {
      excludeDocIds: [],
      newDocIds: [],
    })
  })

  it('labels the action "Run" when the node has no prior result', () => {
    const onConfirm = vi.fn()
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        attachments={[]}
        firstRun
        onConfirm={onConfirm}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Run FTL Quote?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(onConfirm).toHaveBeenCalledWith(false, {
      excludeDocIds: [],
      newDocIds: [],
    })
  })

  const twoDocs = [
    { createdAt: '2026-11-20T09:00:00Z', id: 'a', name: 'old.pdf' },
    { createdAt: '2026-11-20T12:00:00Z', id: 'b', name: 'new.pdf' },
  ]

  it('includes a newly added document by default', () => {
    const onConfirm = vi.fn()
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        attachments={twoDocs}
        lastRunAt='2026-11-20T10:00:00Z'
        onConfirm={onConfirm}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Re-run' }))
    expect(onConfirm).toHaveBeenCalledWith(false, {
      excludeDocIds: [],
      newDocIds: ['b'],
    })
  })

  it('excludes a newly added document when it is unticked', () => {
    const onConfirm = vi.fn()
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        attachments={twoDocs}
        lastRunAt='2026-11-20T10:00:00Z'
        onConfirm={onConfirm}
      />,
    )
    // every document is tickable; untick the new one
    fireEvent.click(screen.getByRole('checkbox', { name: 'new.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Re-run' }))
    expect(onConfirm).toHaveBeenCalledWith(false, {
      excludeDocIds: ['b'],
      newDocIds: ['b'],
    })
  })

  it('every document has a checkbox and an existing one can be excluded too', () => {
    const onConfirm = vi.fn()
    renderWithProviders(
      <AgentRerunDialog
        {...base}
        attachments={twoDocs}
        lastRunAt='2026-11-20T10:00:00Z'
        onConfirm={onConfirm}
      />,
    )
    // both the existing and the newly added document are tickable
    expect(screen.getByRole('checkbox', { name: 'old.pdf' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'new.pdf' })).toBeTruthy()
    // untick the existing (non-new) document
    fireEvent.click(screen.getByRole('checkbox', { name: 'old.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Re-run' }))
    expect(onConfirm).toHaveBeenCalledWith(false, {
      excludeDocIds: ['a'],
      newDocIds: ['b'],
    })
  })
})

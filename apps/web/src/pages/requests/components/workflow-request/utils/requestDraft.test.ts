import { describe, expect, it } from 'vitest'
import { readDraftValues, toDraftValues } from './requestDraft'

describe('request draft', () => {
  const snapshot = {
    attachments: [
      { fileId: 'f1', fileName: 'a.pdf', ocrJson: '{}', rawFile: {} },
      { fileName: 'not-uploaded.pdf', rawFile: {} },
    ],
    comments: [{ createdAt: '2026-12-30', id: 'c1', text: 'note' }],
    formModel: { doc: { fileId: 'f2', rawFile: {} }, name: 'Asha' },
  }

  it('keeps the values and only the files already stored on the server', () => {
    const draft = readDraftValues(toDraftValues(snapshot))

    expect(draft?.attachments).toEqual([{ fileId: 'f1', fileName: 'a.pdf' }])
    expect(draft?.model).toEqual({ doc: { fileId: 'f2' }, name: 'Asha' })
    expect(draft?.comments).toHaveLength(1)
  })

  it('ignores drafts of another kind', () => {
    expect(readDraftValues({ name: 'portal draft' })).toBeNull()
    expect(readDraftValues(null)).toBeNull()
  })
})

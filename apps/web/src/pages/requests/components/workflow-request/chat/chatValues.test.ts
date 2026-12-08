import { describe, expect, it } from 'vitest'
import { chatPatch, editedFieldIds, screenValues } from './chatValues'

const panels = [
  {
    fields: [
      { id: 'title', type: 'SHORT_TEXT' },
      {
        id: 'kind',
        type: 'SINGLE_SELECT',
        settings: {
          specific: {
            options: [{ id: '7', name: 'Hardware' }],
            optionsType: 'DYNAMIC',
          },
        },
      },
      {
        id: 'lines',
        type: 'TABLE',
        settings: {
          specific: { tableColumns: [{ id: 'qty', type: 'NUMBER' }] },
        },
      },
      { id: 'file', type: 'FILE_UPLOAD' },
    ],
  },
]

describe('chatValues', () => {
  it('stores the option value and keeps table row ids', () => {
    const patch = chatPatch(
      panels,
      { lines: [{ _rowId: 'r1', qty: 1 }] },
      { kind: 'hardware', lines: [{ qty: 2 }], unknown: 'x' },
      [],
    )
    expect(patch).toEqual({ kind: '7', lines: [{ _rowId: 'r1', qty: 2 }] })
  })

  it('never overwrites a field the person changed', () => {
    const start = { title: '' }
    const edited = editedFieldIds(panels, { kind: '7', title: 'Mine' }, start, {
      kind: '7',
      title: 'From chat',
    })
    expect(edited).toEqual(['title'])
    expect(chatPatch(panels, {}, { title: 'New' }, edited)).toEqual({})
  })

  it('sends only filled fields and no files', () => {
    expect(
      screenValues(panels, { file: { fileName: 'a' }, kind: '', title: 'T' }),
    ).toEqual({ title: 'T' })
  })
})

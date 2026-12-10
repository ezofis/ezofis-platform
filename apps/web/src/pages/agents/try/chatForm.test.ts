import { describe, expect, it } from 'vitest'
import { toChatForm } from './chatForm'

const field = (id: string, type: string, extra: object = {}) => ({
  id,
  label: id,
  type,
  ...extra,
})

describe('toChatForm', () => {
  it('keeps what chat can fill, with choices, required and table columns', () => {
    const form = toChatForm({
      panels: [
        {
          fields: [
            field('department', 'SINGLE_SELECT', {
              settings: {
                specific: {
                  customOptions: 'Engineering,Design',
                  separateOptionsUsing: 'COMMA',
                },
                validation: { fieldRule: 'REQUIRED' },
              },
            }),
            field('secret', 'SHORT_TEXT', {
              settings: { general: { visibility: 'HIDDEN' } },
            }),
            field('total', 'CALCULATED'),
            field('upload', 'FILE_UPLOAD'),
            field('items', 'TABLE', {
              settings: {
                specific: { tableColumns: [field('qty', 'NUMBER')] },
              },
            }),
          ],
        },
      ],
    })

    expect(form).toEqual([
      {
        id: 'department',
        label: 'department',
        options: ['Engineering', 'Design'],
        required: true,
        type: 'choice',
      },
      {
        columns: [{ id: 'qty', label: 'qty', required: false, type: 'number' }],
        id: 'items',
        label: 'items',
        required: false,
        type: 'table',
      },
    ])
  })
})

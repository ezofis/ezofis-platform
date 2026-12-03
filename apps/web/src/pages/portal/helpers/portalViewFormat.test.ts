import { describe, expect, it } from 'vitest'
import {
  getPortalDocumentField,
  resolvePortalViewParts,
  startsWithUploadScreen,
} from './portalViewFormat'

const documentForm = (showFormOnInitiate: boolean) => ({
  settings: {
    general: {
      initiateUsing: { type: 'DOCUMENT_FORM' },
      showFormOnInitiate,
    },
  },
})

const file = (id: string, settings: Record<string, unknown> = {}) => ({
  id,
  label: id,
  type: 'FILE_UPLOAD',
  settings,
})

const logic = [
  { action: 'SHOW', fieldId: 'product', id: 'rule', value: 'Door' },
]

describe('startsWithUploadScreen', () => {
  const formOnly = {
    settings: { general: { initiateUsing: { type: 'FORM' } } },
  }

  it('starts Document & Form with the upload screen', () => {
    for (const workflow of [documentForm(true), documentForm(false)]) {
      expect(startsWithUploadScreen(undefined, workflow, false)).toBe(true)
      expect(startsWithUploadScreen('WORKFLOW', workflow, false)).toBe(true)
    }
    expect(startsWithUploadScreen('DOCUMENT_FORM', formOnly, false)).toBe(true)
  })

  it('does not for other formats, form workflows or Accounts Payable', () => {
    const workflow = documentForm(true)
    expect(startsWithUploadScreen('FORM', workflow, false)).toBe(false)
    expect(startsWithUploadScreen('DOCUMENT', workflow, false)).toBe(false)
    expect(startsWithUploadScreen('WORKFLOW', formOnly, false)).toBe(false)
    expect(startsWithUploadScreen('DOCUMENT_FORM', workflow, true)).toBe(false)
  })
})

describe('resolvePortalViewParts', () => {
  it('draws what each format names', () => {
    const parts = (format: 'DOCUMENT_FORM' | 'FORM' | 'DOCUMENT') =>
      resolvePortalViewParts(format, documentForm(true), false)
    expect(parts('DOCUMENT_FORM')).toEqual({
      showDocument: true,
      showForm: true,
    })
    expect(parts('FORM')).toEqual({ showDocument: false, showForm: true })
    expect(parts('DOCUMENT')).toEqual({ showDocument: true, showForm: false })
  })
})

describe('getPortalDocumentField', () => {
  it('is the only file field of the form', () => {
    const panels = [{ fields: [file('resume')], settings: {} }]
    expect(getPortalDocumentField(panels)?.id).toBe('resume')
  })

  it('is none when there are several, or the field is conditional', () => {
    const none = [
      [{ fields: [file('a'), file('b')] }],
      [{ fields: [file('a', { logic })] }],
      [{ fields: [file('a')], settings: { logic } }],
      [{ fields: [file('a', { general: { visibility: 'HIDDEN' } })] }],
      [{ fields: [] }],
    ]
    for (const panels of none) {
      expect(getPortalDocumentField(panels)).toBe(null)
    }
  })
})

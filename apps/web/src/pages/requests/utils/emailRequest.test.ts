import { describe, expect, it } from 'vitest'
import { isRaisedByEmail, showsFormDataTab } from './emailRequest'

const workflow = (showFormOnInitiate: boolean) => ({
  workflowJson: {
    settings: {
      general: {
        initiateUsing: { type: 'DOCUMENT_FORM' },
        showFormOnInitiate,
      },
    },
  },
})

const email = [{ fileName: 'RFQ for pumps.EML' }, { fileName: 'quote.pdf' }]
const formOnly = [{ fileName: 'specification.pdf' }]

describe('isRaisedByEmail', () => {
  it('is true when the request carries the email', () => {
    expect(isRaisedByEmail(workflow(true), email)).toBe(true)
    expect(
      isRaisedByEmail(workflow(true), [
        { contentType: 'message/rfc822', fileName: 'message' },
      ]),
    ).toBe(true)
  })

  it('is false for a request raised with the e-form', () => {
    expect(isRaisedByEmail(workflow(true), formOnly)).toBe(false)
    expect(isRaisedByEmail(workflow(true), [])).toBe(false)
  })

  it('leaves workflows without Show form on initiate as they were', () => {
    expect(isRaisedByEmail(workflow(false), email)).toBe(false)
  })
})

describe('showsFormDataTab', () => {
  it('shows for a request raised with the e-form, with or without files', () => {
    expect(showsFormDataTab(workflow(true), formOnly, false)).toBe(true)
    expect(showsFormDataTab(workflow(true), [], false)).toBe(true)
  })

  it('is hidden for an email request and while attachments load', () => {
    expect(showsFormDataTab(workflow(true), email, false)).toBe(false)
    expect(showsFormDataTab(workflow(true), [], true)).toBe(false)
  })

  it('stays off without Show form on initiate', () => {
    expect(showsFormDataTab(workflow(false), formOnly, false)).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { offersFormOnInitiate } from './workflow.utils'

// Drives the request page's Form Data tab (before Attachments).
const workflow = (general: Record<string, unknown>) => ({
  workflowJson: { settings: { general } },
})

describe('offersFormOnInitiate', () => {
  it('is on for Document & Form with Show form on initiate', () => {
    expect(
      offersFormOnInitiate(
        workflow({
          initiateUsing: { type: 'DOCUMENT_FORM' },
          showFormOnInitiate: true,
        }),
      ),
    ).toBe(true)
  })

  it('reads the setting from a JSON string too', () => {
    expect(
      offersFormOnInitiate({
        workflowJson: JSON.stringify({
          settings: {
            general: {
              initiateUsing: { type: 'DOCUMENT_FORM' },
              showFormOnInitiate: 'true',
            },
          },
        }),
      }),
    ).toBe(true)
  })

  it('is off when the switch is off or the workflow is not Document & Form', () => {
    expect(
      offersFormOnInitiate(
        workflow({ initiateUsing: { type: 'DOCUMENT_FORM' } }),
      ),
    ).toBe(false)
    expect(
      offersFormOnInitiate(
        workflow({ initiateUsing: { type: 'FORM' }, showFormOnInitiate: true }),
      ),
    ).toBe(false)
  })
})

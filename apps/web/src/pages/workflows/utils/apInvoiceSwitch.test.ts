import type { Edge } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import { apPoSource, toApInvoiceNodeData } from './apInvoiceSwitch'

const OLD_STEP = {
  apAgent: { weights: [] },
  label: 'Check invoice',
  poMaster: { id: 'f1', name: 'PO Master' },
  poMasterSourceType: 'internal',
  toolType: 'ap_agent',
  users: ['u1'],
}
const outgoing = [
  { data: { action: 'Matched' }, id: 'e1', source: 'n', target: 'a' },
  { data: { action: 'Not Matched' }, id: 'e2', source: 'n', target: 'b' },
] as Edge[]

describe('toApInvoiceNodeData', () => {
  it('runs the AP Invoice agent on the table the purchase orders were moved to', () => {
    const before = JSON.stringify(OLD_STEP)
    const next = toApInvoiceNodeData(OLD_STEP, {
      agentSlug: 'ap-invoice-2',
      formId: 'form',
      formPayload: {},
      outgoing,
      poMaster: 'table:t1',
    }) as Record<string, unknown>

    expect(next).toMatchObject({
      agentNode: {
        agentSlug: 'ap-invoice-2',
        outcomes: { MATCHED: 'e1', NOT_MATCHED: 'e2' },
        recordSources: { po_master: 'table:t1' },
      },
      label: 'Check invoice',
      users: ['u1'],
    })
    expect(next).not.toHaveProperty('poMaster')
    expect(next).not.toHaveProperty('apAgent')
    expect(JSON.stringify(OLD_STEP)).toBe(before)
  })

  it('only offers the move to a step that reads a master form', () => {
    expect(apPoSource(OLD_STEP)).toEqual({ formId: 'f1', isForm: true })
    expect(apPoSource({ poMasterSourceType: 'sap' }).isForm).toBe(false)
  })
})

// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
vi.mock('@/api/axios', () => ({ axiosV6: {} }))

import { normalizeMasters } from '@/api/v6/agentRecords'
import {
  masterFormGuid,
  masterLabel,
  sourceTableId,
  tableSource,
} from './agentMasters'
import {
  type AgentNodeSettings,
  cleanAgentNode,
  createAgentNode,
  setRecordSource,
} from './agentNode'

const FORM = '85dc9cd7-63ef-4d19-a23e-b13159c87534'
const node = (): AgentNodeSettings => createAgentNode('ap-invoice-2')

describe('master forms of an agent step', () => {
  it('reads the agent masters and drops broken rows', () => {
    expect(
      normalizeMasters([
        {
          description: 'The PO master.',
          form: 'PO Master',
          form_id: null,
          name: 'po_master',
        },
        { form_id: FORM, name: 'vendors' },
        { name: '' },
        null,
      ]),
    ).toEqual([
      {
        description: 'The PO master.',
        form: 'PO Master',
        formId: null,
        name: 'po_master',
      },
      { description: '', form: null, formId: FORM, name: 'vendors' },
    ])
    expect(normalizeMasters(undefined)).toEqual([])
  })

  it('sets a master form per step and goes back to the agent default', () => {
    const set = setRecordSource(node(), 'po_master', FORM)
    expect(set.recordSources).toEqual({ po_master: FORM })
    const back = setRecordSource(set, 'po_master', null)
    expect(back.recordSources).toBeUndefined()
    expect(
      cleanAgentNode({ ...node(), recordSources: {} }).recordSources,
    ).toBeUndefined()
  })

  it('tells a table from a master form', () => {
    expect(sourceTableId(tableSource(FORM))).toBe(FORM)
    expect(sourceTableId(FORM)).toBeNull()
    expect(sourceTableId(undefined)).toBeNull()
  })

  it('uses the form GUID and a readable label', () => {
    expect(masterFormGuid({ formId: FORM, id: 12, name: 'x' })).toBe(FORM)
    expect(masterFormGuid({ formId: 12, id: FORM, name: 'x' })).toBe(FORM)
    expect(masterFormGuid({ formId: 12, id: 13, name: 'x' })).toBeNull()
    expect(masterLabel('po_master')).toBe('PO master')
    expect(masterLabel('gl_master')).toBe('GL master')
    expect(masterLabel('vendor_master')).toBe('Vendor master')
  })
})

import { describe, expect, it } from 'vitest'
import type { ConnectedSystemHelp } from '@/api/v6/agentTools'
import {
  actionsForMaster,
  fillableMasters,
  newConnectedTool,
  planConnectedSave,
} from './agentConnectedToolsModel'

const findPo = {
  action: 'find_purchase_order',
  entity: 'purchase_order',
  key_fields: ['PO Number'],
  label: 'Find purchase order',
  masters: ['po_master'],
}
const systems: ConnectedSystemHelp[] = [
  { actions: [findPo], code: 'QUICKBOOKS', name: 'QuickBooks' },
]

describe('actionsForMaster', () => {
  it('offers Find purchase order for the PO master', () => {
    expect(
      actionsForMaster(systems[0], 'po_master').map((a) => a.action),
    ).toEqual(['find_purchase_order'])
  })

  it('offers nothing for the vendor master (QuickBooks cannot read it yet)', () => {
    expect(actionsForMaster(systems[0], 'vendor_master')).toEqual([])
  })

  it('offers an action that names no masters for any master', () => {
    const open = { ...systems[0], actions: [{ ...findPo, masters: undefined }] }
    expect(actionsForMaster(open, 'vendor_master')).toHaveLength(1)
  })
})

describe('newConnectedTool', () => {
  it('picks the PO master even when another master comes first', () => {
    const tool = newConnectedTool(systems, ['vendor_master', 'po_master'], [])
    expect(tool.master).toBe('po_master')
    expect(tool.action).toBe('find_purchase_order')
  })
})

describe('newConnectedTool without a PO master', () => {
  it('leaves What it does empty when no master can be filled', () => {
    const tool = newConnectedTool(systems, ['vendor_master'], [])
    expect(tool.master).toBe('vendor_master')
    expect(tool.action).toBe('')
  })
})

const findVendor = {
  action: 'find_vendor',
  entity: 'vendor',
  key_fields: ['Vendor Name', 'Vendor Code'],
  label: 'Find vendor',
  masters: ['vendor_master'],
}
const qb: ConnectedSystemHelp = {
  actions: [findPo, findVendor],
  code: 'QUICKBOOKS',
  name: 'QuickBooks',
}
const CONN = 'c-1'

describe('fillableMasters', () => {
  it('lists the PO master first, then the vendor master, and leaves out the rest', () => {
    expect(
      fillableMasters(qb, ['vendor_master', 'gl_master', 'po_master']),
    ).toEqual(['po_master', 'vendor_master'])
  })
})

describe('planConnectedSave', () => {
  it('saves one tool per ticked master on the same connection', () => {
    const plan = planConnectedSave({
      connectionId: CONN,
      existing: [],
      system: qb,
      ticked: ['po_master', 'vendor_master'],
    })
    expect(plan.removes).toEqual([])
    expect(
      plan.saves.map(({ originalName, tool }) => [
        originalName,
        tool.action,
        tool.master,
        tool.connection_id,
      ]),
    ).toEqual([
      ['quickbooks_po_master', 'find_purchase_order', 'po_master', CONN],
      ['quickbooks_vendor_master', 'find_vendor', 'vendor_master', CONN],
    ])
  })

  it('keeps saved names, fixes a wrong action and deletes an unticked master', () => {
    const plan = planConnectedSave({
      connectionId: CONN,
      existing: [
        {
          action: 'find_purchase_order',
          master: 'po_master',
          name: 'quickbooks_pos',
          system: 'QUICKBOOKS',
        },
        {
          action: 'find_purchase_order',
          master: 'vendor_master',
          name: 'old_vendor',
          system: 'QUICKBOOKS',
        },
        { action: 'x', master: 'po_master', name: 'sap_pos', system: 'SAP' },
      ],
      system: qb,
      ticked: ['vendor_master'],
    })
    expect(plan.removes).toEqual(['quickbooks_pos'])
    expect(plan.saves).toHaveLength(1)
    expect(plan.saves[0].originalName).toBe('old_vendor')
    expect(plan.saves[0].tool.action).toBe('find_vendor')
  })
})

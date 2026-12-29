import { describe, expect, it } from 'vitest'
import type { AgentUsage } from '@/api/v6/agentDraft'
import { connectedTableRows, describeSource } from './connectedTables'

const PO = '11111111-1111-1111-1111-111111111111'
const GL = '22222222-2222-2222-2222-222222222222'
const names = new Map([
  [PO, 'PO Master'],
  [GL, 'GL Master'],
])

const usage = (items: AgentUsage['items']): AgentUsage => ({
  count: items.length,
  items,
})

describe('describeSource', () => {
  it('names a table of Settings > Tables, and says when it is gone', () => {
    expect(describeSource(`table:${PO}`, names)).toEqual({
      kind: 'table',
      name: 'PO Master',
    })
    expect(describeSource(`TABLE:${PO.toUpperCase()}`, names)).toEqual({
      kind: 'table',
      name: 'PO Master',
    })
    expect(
      describeSource('table:99999999-9999-9999-9999-999999999999', names),
    ).toEqual({ kind: 'missingTable' })
  })

  it('tells the other sources apart', () => {
    expect(describeSource(undefined, names)).toEqual({ kind: 'default' })
    expect(describeSource('agent:Vendors', names)).toEqual({
      kind: 'agentTable',
      name: 'Vendors',
    })
    expect(describeSource('connector:abc', names)).toEqual({
      kind: 'connector',
    })
    expect(describeSource(PO, names)).toEqual({ kind: 'form' })
  })
})

describe('connectedTableRows', () => {
  it('lists every master with what each workflow step connected', () => {
    const rows = connectedTableRows(
      ['po_master', 'vendor_master', 'gl_master'],
      usage([
        {
          nodeName: 'AP AGENT 1',
          pinned: false,
          steps: [
            {
              activityId: 'a1',
              nodeName: 'AP AGENT 1',
              ownCopy: true,
              recordSources: {
                gl_master: `table:${GL}`,
                po_master: `table:${PO}`,
              },
            },
          ],
          workflowId: 'wf-1',
          workflowName: 'Accounts Payable',
        },
      ]),
      names,
    )
    expect(rows.map((r) => r.label)).toEqual([
      'PO master',
      'Vendor master',
      'GL master',
    ])
    expect(rows[0].entries).toEqual([
      {
        activityId: 'a1',
        ownCopy: true,
        recordSources: { gl_master: `table:${GL}`, po_master: `table:${PO}` },
        source: { kind: 'table', name: 'PO Master' },
        stepName: '',
        workflowId: 'wf-1',
        workflowName: 'Accounts Payable',
      },
    ])
    expect(rows[1].entries[0].source).toEqual({ kind: 'default' })
  })

  it('names the step only when a workflow has more than one on the agent', () => {
    const rows = connectedTableRows(
      ['po_master'],
      usage([
        {
          nodeName: 'First',
          pinned: false,
          steps: [
            { nodeName: 'First', recordSources: {} },
            { nodeName: 'Second', recordSources: { po_master: `table:${PO}` } },
          ],
          workflowId: 'wf-1',
          workflowName: 'AP',
        },
      ]),
      names,
    )
    expect(rows[0].entries.map((e) => e.stepName)).toEqual(['First', 'Second'])
  })

  it('keeps a master a workflow saved that the agent no longer names', () => {
    const rows = connectedTableRows(
      ['po_master'],
      usage([
        {
          nodeName: 'AP',
          pinned: false,
          steps: [
            { nodeName: 'AP', recordSources: { matter_master: `table:${PO}` } },
          ],
          workflowId: 'wf-1',
          workflowName: 'AP',
        },
      ]),
      names,
    )
    expect(rows.map((r) => r.name)).toEqual(['po_master', 'matter_master'])
  })

  it('has no entries when no workflow uses the agent', () => {
    expect(connectedTableRows(['po_master'], null, names)[0].entries).toEqual(
      [],
    )
  })
})

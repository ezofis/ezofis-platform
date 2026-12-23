import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkPoFile, linkPoTable } from './linkPoTable'

const api = vi.hoisted(() => ({
  updateWorkflow: vi.fn(),
  getWorkflowById: vi.fn(),
}))
const links = vi.hoisted(() => ({ isDeletedTable: vi.fn() }))
vi.mock('@/pages/settings/components/tables/tableLinks', () => links)
vi.mock('@/api/v6/workflows', () => ({ default: api }))

const tables = vi.hoisted(() => ({
  createPoMasterTable: vi.fn(),
  findTableByName: vi.fn(),
  poTableColumns: vi.fn(() => []),
  poWorkbookToCsv: vi.fn(),
}))
vi.mock(
  '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable',
  () => tables,
)

const detail = (recordSources: Record<string, string> = {}) => ({
  data: {
    name: 'Accounts Payable',
    workflowJson: JSON.stringify({
      blocks: [
        {
          type: 'AGENT',
          settings: {
            agentNode: { apResult: { enabled: true }, recordSources },
          },
        },
      ],
    }),
  },
  error: '',
})

describe('linkPoTable', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getWorkflowById.mockResolvedValue(detail())
    api.updateWorkflow.mockResolvedValue({ error: '' })
    tables.createPoMasterTable.mockResolvedValue('t-1')
  })

  it('creates the PO table and saves it on the AP agent step', async () => {
    const result = await linkPoTable('wf')
    expect(result).toMatchObject({ tableId: 't-1' })
    const [, payload] = api.updateWorkflow.mock.calls[0]
    expect(payload.name).toBe('Accounts Payable')
    expect(
      payload.workflowJson.blocks[0].settings.agentNode.recordSources,
    ).toEqual({ po_master: 'table:t-1' })
  })

  it('leaves a table the step already reads', async () => {
    api.getWorkflowById.mockResolvedValue(detail({ po_master: 'table:t-9' }))
    expect(await linkPoTable('wf')).toMatchObject({ tableId: 't-9' })
    expect(tables.createPoMasterTable).not.toHaveBeenCalled()
    expect(api.updateWorkflow).not.toHaveBeenCalled()
  })

  it('rejects a file the PO table cannot take, before anything is made', async () => {
    tables.poWorkbookToCsv.mockImplementation(() => {
      throw new Error('The first sheet needs a PO Number column.')
    })
    expect(await checkPoFile(new File(['a,b'], 'x.xlsx'))).toBe(
      'The first sheet needs a PO Number column.',
    )
    expect(tables.createPoMasterTable).not.toHaveBeenCalled()
  })

  it('starts again when the linked table was deleted', async () => {
    api.getWorkflowById.mockResolvedValue({
      data: {
        name: 'Accounts Payable',
        workflowJson: {
          blocks: [
            {
              type: 'AGENT',
              settings: {
                agentNode: {
                  apResult: { enabled: true },
                  recordSources: { po_master: 'table:gone' },
                },
              },
            },
          ],
        },
      },
      error: '',
    })
    api.updateWorkflow.mockResolvedValue({ error: '' })
    links.isDeletedTable.mockResolvedValue(true)
    tables.findTableByName.mockResolvedValue(null)
    tables.createPoMasterTable.mockResolvedValue('fresh')

    expect(await linkPoTable('wf')).toMatchObject({ tableId: 'fresh' })
    expect(api.updateWorkflow).toHaveBeenCalled()
  })

  it('makes a new table under the chosen name instead of reusing one', async () => {
    api.getWorkflowById.mockResolvedValue(detail())
    api.updateWorkflow.mockResolvedValue({ error: '' })
    tables.createPoMasterTable.mockResolvedValue('t-new')

    expect(await linkPoTable('wf', 'PO Master 2')).toMatchObject({
      tableId: 't-new',
    })
    expect(tables.findTableByName).not.toHaveBeenCalled()
    expect(tables.createPoMasterTable).toHaveBeenCalledWith('PO Master 2', [])
  })

  it('reports a failed save', async () => {
    api.updateWorkflow.mockResolvedValue({ error: 'nope' })
    expect(await linkPoTable('wf')).toEqual({ error: 'nope' })
  })
})

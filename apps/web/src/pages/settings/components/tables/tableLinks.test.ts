import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tableLinkLines, unlinkTableFromWorkflows } from './tableLinks'

const api = vi.hoisted(() => ({
  updateWorkflow: vi.fn(),
  getWorkflowById: vi.fn(),
}))
vi.mock('@/api/v6/workflows', () => ({ default: api }))

const detail = (recordSources: Record<string, string>) => ({
  data: {
    name: 'Accounts Payable',
    workflowJson: {
      blocks: [{ settings: { agentNode: { recordSources } } }],
    },
  },
  error: '',
})

describe('unlinkTableFromWorkflows', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.updateWorkflow.mockResolvedValue({ error: '' })
  })

  it('removes only this table and saves the workflow', async () => {
    api.getWorkflowById.mockResolvedValue(
      detail({ po_master: 'table:T-1', vendor_master: 'table:t-2' }),
    )
    await unlinkTableFromWorkflows('t-1', ['wf', 'wf'])
    expect(api.updateWorkflow).toHaveBeenCalledTimes(1)
    const [, payload] = api.updateWorkflow.mock.calls[0]
    expect(
      payload.workflowJson.blocks[0].settings.agentNode.recordSources,
    ).toEqual({ vendor_master: 'table:t-2' })
  })

  it('leaves a workflow that only uses it elsewhere, such as an SLA', async () => {
    api.getWorkflowById.mockResolvedValue(detail({}))
    await unlinkTableFromWorkflows('t-1', ['wf'])
    expect(api.updateWorkflow).not.toHaveBeenCalled()
  })

  it('stops when a workflow cannot be saved', async () => {
    api.getWorkflowById.mockResolvedValue(detail({ po_master: 'table:t-1' }))
    api.updateWorkflow.mockResolvedValue({ error: 'nope' })
    await expect(unlinkTableFromWorkflows('t-1', ['wf'])).rejects.toThrow(
      'nope',
    )
  })
})

describe('tableLinkLines', () => {
  it('names each place once', () => {
    const usage = {
      agents: [],
      agentWriters: [],
      forms: [{ formId: 'f', formName: 'Invoice' }],
      inUse: true,
      summary: '',
      workflows: [
        {
          published: true,
          stageName: 'DR97uPaylMtwahvi3XYr_',
          workflowId: 'wf',
          workflowName: 'Accounts Payable',
        },
      ],
    }
    expect(
      tableLinkLines(usage, {
        agents: 'Agents',
        forms: 'Forms',
        workflows: 'Workflows',
      }),
    ).toBe('• Workflows: Accounts Payable\n• Forms: Invoice')
  })
})

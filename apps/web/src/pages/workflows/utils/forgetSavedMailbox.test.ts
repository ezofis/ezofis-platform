import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  updateWorkflow: vi.fn(),
  getWorkflowById: vi.fn(),
}))
vi.mock('@/api/v6/workflows', () => ({ default: api }))

import { forgetSavedMailbox, withoutMailbox } from './forgetSavedMailbox'

const json = (connectorId: string) => ({
  blocks: [
    {
      settings: {
        connectorId,
        mailInitiate: { connectorId, connectorType: 'GMAIL' },
      },
    },
    { settings: { label: 'Verifier' } },
  ],
  settings: { publish: { publishOption: 'PUBLISHED' } },
})

describe('forgetSavedMailbox', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.updateWorkflow.mockResolvedValue({ data: null, error: '' })
  })

  it('saves the workflow with only the mail step cleared', async () => {
    api.getWorkflowById.mockResolvedValue({
      data: { name: 'AP', workflowJson: JSON.stringify(json('c-1')) },
    })

    expect(await forgetSavedMailbox('wf-1', ['c-1'])).toBe(true)

    const [id, payload] = api.updateWorkflow.mock.calls[0]
    expect(id).toBe('wf-1')
    expect(payload).toMatchObject({ name: 'AP', status: 'PUBLISHED' })
    expect(payload.workflowJson.blocks[0].settings).toMatchObject({
      connectionDefaulted: true,
      connectorId: '',
      mailInitiate: { connectorId: '', connectorType: 'GMAIL' },
    })
    expect(payload.workflowJson.blocks[1]).toEqual(json('c-1').blocks[1])
  })

  it('leaves a step on another mailbox alone', async () => {
    api.getWorkflowById.mockResolvedValue({
      data: { name: 'AP', workflowJson: json('c-2') },
    })

    expect(await forgetSavedMailbox('wf-1', ['c-1'])).toBe(false)
    expect(api.updateWorkflow).not.toHaveBeenCalled()
  })

  it('clears a step on another mailbox when nothing is watched any more', async () => {
    api.getWorkflowById.mockResolvedValue({
      data: { name: 'AP', workflowJson: json('c-2') },
    })

    expect(await forgetSavedMailbox('wf-1', ['c-1'], true)).toBe(true)
    const [, payload] = api.updateWorkflow.mock.calls[0]
    expect(payload.workflowJson.blocks[0].settings).toMatchObject({
      connectionDefaulted: true,
      connectorId: '',
      mailInitiate: { connectorId: '' },
    })
  })

  it('marks a step saved with no connector, once', () => {
    const marked = withoutMailbox(json(''), ['c-1'])
    expect(marked?.blocks?.[0].settings?.connectionDefaulted).toBe(true)
    expect(withoutMailbox(marked!, ['c-1'])).toBeNull()
  })
})

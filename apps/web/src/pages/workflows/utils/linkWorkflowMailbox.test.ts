import { beforeEach, describe, expect, it, vi } from 'vitest'
import emailIngestApi from '@/api/emailIngest'
import {
  connectEmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import {
  getWorkflowEmailSettings,
  getWorkflowWatches,
  saveWorkflowEmailSettings,
} from '@/api/v6/watchFox'
import {
  linkWorkflowMailbox,
  savedHasApAgent,
  savedMailProvider,
} from './linkWorkflowMailbox'

vi.mock('@/api/emailIngest', () => ({
  default: { getMailboxes: vi.fn() },
}))
vi.mock('@/api/v6/emailIntake', () => ({
  connectEmailIntakeMailbox: vi.fn(),
  listEmailIntakeMailboxes: vi.fn(),
}))
vi.mock('@/api/v6/workflows', () => ({
  default: { getWorkflowById: vi.fn(), getWorkflows: vi.fn() },
}))
vi.mock('@/api/v6/watchFox', () => ({
  saveWorkflowEmailSettings: vi.fn(),
  getWorkflowEmailSettings: vi.fn(),
  getWorkflowWatches: vi.fn(),
}))

const olderLink = {
  isEnabled: true,
  masterSource: 'InternalForm',
  workflowId: 'wf-1',
}

const setUp = ({
  all = [] as object[],
  intake = [] as object[],
  watches = [] as object[],
} = {}) => {
  vi.mocked(listEmailIntakeMailboxes).mockResolvedValue(intake as never)
  vi.mocked(getWorkflowWatches).mockResolvedValue({ watches } as never)
  vi.mocked(emailIngestApi.getMailboxes).mockResolvedValue({
    error: '',
    payload: all,
  } as never)
  vi.mocked(connectEmailIntakeMailbox).mockResolvedValue({} as never)
  vi.mocked(getWorkflowEmailSettings).mockResolvedValue({
    isDefault: true,
  } as never)
  vi.mocked(saveWorkflowEmailSettings).mockResolvedValue({} as never)
}

const run = (isApWorkflow = false) =>
  linkWorkflowMailbox({ connectorId: 'c-1', isApWorkflow, workflowId: 'wf-1' })

describe('linkWorkflowMailbox', () => {
  beforeEach(() => vi.clearAllMocks())

  it('links a workflow with no mailbox as Email intake', async () => {
    setUp()
    expect(await run()).toBe('linked')
    expect(connectEmailIntakeMailbox).toHaveBeenCalledWith('c-1', 'wf-1')
  })

  it('starts a newly linked workflow on one ticket per PDF attachment', async () => {
    setUp()
    await run()
    expect(saveWorkflowEmailSettings).toHaveBeenCalledWith('wf-1', {
      attachmentTypes: ['.pdf'],
      noAttachmentAction: 'skip',
      ticketMode: 'attachment',
    })
  })

  it('keeps ticket settings someone already chose', async () => {
    setUp()
    vi.mocked(getWorkflowEmailSettings).mockResolvedValue({
      isDefault: false,
    } as never)
    await run()
    expect(saveWorkflowEmailSettings).not.toHaveBeenCalled()
  })

  it('links one mailbox once when asked twice at the same time', async () => {
    setUp()
    await Promise.all([run(), run()])
    expect(connectEmailIntakeMailbox).toHaveBeenCalledTimes(1)
  })

  it('keeps a workflow that already has an Email intake mailbox', async () => {
    setUp({ intake: [{ id: 'm-1' }] })
    expect(await run()).toBe('kept')
    expect(connectEmailIntakeMailbox).not.toHaveBeenCalled()
  })

  it('keeps a workflow that reads mail through WatchFox', async () => {
    setUp({ watches: [{ id: 'w-1' }] })
    expect(await run(true)).toBe('kept')
    expect(connectEmailIntakeMailbox).not.toHaveBeenCalled()
  })

  it('leaves a non-AP workflow that reads mail the older way', async () => {
    setUp({ all: [olderLink] })
    expect(await run(false)).toBe('older')
    expect(connectEmailIntakeMailbox).not.toHaveBeenCalled()
  })

  it('switches an AP workflow linked the older way to Email intake', async () => {
    setUp({ all: [olderLink] })
    expect(await run(true)).toBe('linked')
    expect(connectEmailIntakeMailbox).toHaveBeenCalledWith('c-1', 'wf-1')
  })

  it('ignores older links that belong to another workflow or are off', async () => {
    setUp({
      all: [
        { ...olderLink, workflowId: 'wf-2' },
        { ...olderLink, isEnabled: false },
      ],
    })
    expect(await run(false)).toBe('linked')
  })
})

describe('saved workflow JSON', () => {
  it('reads the mail node kind from the START block', () => {
    const gmail = {
      blocks: [{ type: 'START', settings: { toolType: 'gmail' } }],
    }
    expect(savedMailProvider(gmail)).toBe('gmail')
    expect(savedMailProvider(JSON.stringify(gmail))).toBe('gmail')
    expect(
      savedMailProvider({
        blocks: [{ settings: { mailInitiate: { connectorType: 'OUTLOOK' } } }],
      }),
    ).toBe('outlook')
    expect(savedMailProvider({ blocks: [{ type: 'START' }] })).toBeNull()
    expect(savedMailProvider('not json')).toBeNull()
  })

  it('knows an AP workflow', () => {
    expect(savedHasApAgent({ blocks: [{ type: 'AP_AGENT' }] })).toBe(true)
    expect(savedHasApAgent({ blocks: [{ type: 'START' }] })).toBe(false)
  })

  it('knows an AP Invoice workflow (agent step that writes the AP result)', () => {
    const agent = (enabled: boolean) => ({
      blocks: [
        {
          type: 'AGENT',
          settings: { agentNode: { apResult: { enabled } } },
        },
      ],
    })
    expect(savedHasApAgent(agent(true))).toBe(true)
    expect(savedHasApAgent(JSON.stringify(agent(true)))).toBe(true)
    expect(savedHasApAgent(agent(false))).toBe(false)
  })
})

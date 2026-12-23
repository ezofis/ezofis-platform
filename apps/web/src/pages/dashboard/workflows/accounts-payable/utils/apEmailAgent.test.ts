import { describe, expect, it } from 'vitest'
import apSetupPayloads from '@/pages/dashboard/workflows/accounts-payable/constants/apSetupPayloads.json'
import {
  applyEmailAgentSettings,
  buildMailboxLink,
  mailProviderOf,
} from './apEmailAgent'

type Payload = { blocks: { type: string }[] }
type StartBlock = {
  icon: string
  initiateBy: string[]
  settings: {
    account: string
    connectionLabel: string
    connectorId: string
    externalAccountEmail: string
    mailInitiate: {
      conditions: unknown
      connectorId: string
      connectorType: string
    }
    toolType: string
  }
}

const freshPayload = (): Payload =>
  JSON.parse(JSON.stringify(apSetupPayloads.workflowPayload))
const startOf = (payload: Payload) =>
  payload.blocks.find(
    (block) => block.type === 'START',
  ) as unknown as StartBlock

describe('mailProviderOf', () => {
  it('knows Gmail and Outlook, nothing else', () => {
    expect(mailProviderOf('gmail')).toBe('gmail')
    expect(mailProviderOf('Outlook')).toBe('outlook')
    expect(mailProviderOf('imap')).toBeNull()
    expect(mailProviderOf('')).toBeNull()
    expect(mailProviderOf(undefined)).toBeNull()
  })
})

describe('applyEmailAgentSettings', () => {
  it('writes a connected Outlook mailbox the way the builder saves it', () => {
    const payload = applyEmailAgentSettings(freshPayload(), {
      account: 'ap@example.com',
      connectorId: 'abc-123',
      provider: 'outlook',
    })
    const start = startOf(payload)
    expect(start.icon).toBe('vscode-icons:file-type-outlook')
    expect(start.settings.toolType).toBe('outlook')
    expect(start.settings.connectorId).toBe('abc-123')
    expect(start.settings.connectionLabel).toBe('ap@example.com')
    expect(start.settings.externalAccountEmail).toBe('ap@example.com')
    expect(start.settings.account).toBe('ap@example.com')
    expect(start.settings.mailInitiate.connectorId).toBe('')
    expect(start.settings.connectorId).toBe('abc-123')
    expect(start.settings.mailInitiate.connectorType).toBe('OUTLOOK')
  })

  it('writes a connected Gmail mailbox and keeps the template conditions', () => {
    const template = startOf(freshPayload())
    const payload = applyEmailAgentSettings(freshPayload(), {
      account: 'ap@example.com',
      connectorId: 'g-1',
      provider: 'gmail',
    })
    const start = startOf(payload)
    expect(start.icon).toBe('logos:google-gmail')
    expect(start.settings.toolType).toBe('gmail')
    expect(start.settings.mailInitiate.connectorType).toBe('GMAIL')
    expect(start.settings.mailInitiate.conditions).toEqual(
      template.settings.mailInitiate.conditions,
    )
    expect(start.initiateBy).toEqual(template.initiateBy)
  })

  it('leaves the external email empty when the account is not an address', () => {
    const payload = applyEmailAgentSettings(freshPayload(), {
      account: 'Finance mailbox',
      connectorId: 'g-1',
      provider: 'gmail',
    })
    expect(startOf(payload).settings.externalAccountEmail).toBe('')
  })

  it('leaves the START block alone for another provider', () => {
    const template = startOf(freshPayload())
    const payload = applyEmailAgentSettings(freshPayload(), {
      connectorId: '',
      provider: 'imap',
    })
    const start = startOf(payload)
    expect(start.icon).toBe(template.icon)
    expect(start.settings.toolType).toBe(template.settings.toolType)
    expect(start.settings.connectorId).toBe(template.settings.connectorId)
    expect(start.settings.mailInitiate.connectorType).toBe('')
  })

  it('makes a manual upload start a user-only start with no mail', () => {
    const payload = applyEmailAgentSettings(freshPayload(), {
      provider: 'DIRECT_UPLOAD',
    })
    const start = startOf(payload)
    expect(start.icon).toBe('lucide:user')
    expect(start.settings).toMatchObject({
      initiateBy: ['USER'],
      initiateMode: 'MANUAL',
      label: 'Manual User',
      toolType: 'manual_user',
    })
    expect(start.settings).not.toHaveProperty('mailInitiate')
  })

  it('does not link a provider that has no connector yet', () => {
    const payload = applyEmailAgentSettings(freshPayload(), {
      connectorId: '',
      provider: 'outlook',
    })
    const start = startOf(payload)
    expect(start.settings.toolType).toBe('outlook')
    expect(start.settings.mailInitiate.connectorId).toBe('')
    expect(start.settings.connectorId).toBe(0)
  })
})

describe('buildMailboxLink', () => {
  const email = { connectorId: 'm-1', provider: 'outlook' }

  it('links the mailbox to the PO master form for an internal master', () => {
    expect(buildMailboxLink(email, { system: 'Other' }, '55', 77)).toEqual({
      connectorId: 'm-1',
      isEnabled: true,
      masterConnectorId: null,
      masterFormId: 77,
      masterSource: 'InternalForm',
      pollIntervalMinutes: 0,
      workflowId: '55',
    })
  })

  it('links the mailbox to the QuickBooks connector for QuickBooks', () => {
    expect(
      buildMailboxLink(
        email,
        { connectorId: 'qb-1', system: 'QuickBooks' },
        '55',
        77,
      ),
    ).toMatchObject({
      masterConnectorId: 'qb-1',
      masterFormId: null,
      masterSource: 'QuickBooks',
    })
  })

  it('returns null without a connected Gmail or Outlook mailbox or a workflow', () => {
    expect(
      buildMailboxLink({ connectorId: 'm-1', provider: 'imap' }, {}, '55'),
    ).toBeNull()
    expect(buildMailboxLink({ provider: 'gmail' }, {}, '55')).toBeNull()
    expect(buildMailboxLink(email, {}, '')).toBeNull()
  })
})

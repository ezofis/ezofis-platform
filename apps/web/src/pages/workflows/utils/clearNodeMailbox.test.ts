import { describe, expect, it } from 'vitest'
import { clearNodeMailbox } from './clearNodeMailbox'

describe('clearNodeMailbox', () => {
  const cleared = clearNodeMailbox({
    connection: 'c-1',
    connectorId: 'c-1',
    label: 'Gmail',
    mailInitiate: { connectorId: 'c-1', connectorType: 'GMAIL' },
  })

  it('leaves no connector for Save to fall back to', () => {
    expect(cleared.connectorId).toBe('')
    expect(cleared.connection).toBe('')
    expect(cleared.mailInitiate).toEqual({
      connectorId: '',
      connectorType: 'GMAIL',
    })
  })

  it('stops the step picking a mailbox again and keeps the rest', () => {
    expect(cleared.connectionDefaulted).toBe(true)
    expect(cleared).toMatchObject({ label: 'Gmail' })
  })
})

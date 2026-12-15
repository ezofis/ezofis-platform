import { savedBarText } from './mailbox'

describe('savedBarText', () => {
  it('names the repository and the day it was saved', () => {
    const text = savedBarText('Accounts Payable', '2026-12-05T10:00:00Z')
    expect(text.startsWith('Saved in EZOFIS · Accounts Payable on ')).toBe(true)
    expect(savedBarText('', 'not a date')).toBe('Saved in EZOFIS · repository')
  })
})

describe('listAttachments', () => {
  afterEach(() => {
    delete (globalThis as { Office?: unknown }).Office
  })

  it('lists real attachments and attached emails, never inline pictures (logos, signatures) or cloud links', async () => {
    const { listAttachments } = await import('./mailbox')
    ;(globalThis as { Office?: unknown }).Office = {
      MailboxEnums: { AttachmentType: { File: 'file', Item: 'item', Cloud: 'cloud' } },
      context: {
        mailbox: {
          item: {
            attachments: [
              { id: '1', name: 'Invoice.pdf', size: 312000, contentType: 'application/pdf', isInline: false, attachmentType: 'file' },
              { id: '2', name: 'logo.png', size: 4000, contentType: 'image/png', isInline: true, attachmentType: 'file' },
              { id: '3', name: 'signature.jpg', size: 9000, contentType: 'image/jpeg', isInline: true, attachmentType: 'file' },
              { id: '4', name: 'Shared deck', size: 0, contentType: '', isInline: false, attachmentType: 'cloud' },
              { id: '5', name: 'RE: Quote', size: 21000, contentType: 'message/rfc822', isInline: false, attachmentType: 'item' },
            ],
          },
        },
      },
    }
    expect(listAttachments().map((a) => [a.name, a.size])).toEqual([
      ['Invoice.pdf', 312000],
      ['RE: Quote.eml', 21000],
    ])
  })
})

describe('onSelectedMessageChanged', () => {
  afterEach(() => {
    delete (globalThis as { Office?: unknown }).Office
  })

  it('reports each change of email once: a repeated event for the same email is ignored, no email is a change', async () => {
    vi.resetModules()
    const { onSelectedMessageChanged } = await import('./mailbox')
    let fire = () => {}
    const mailbox: { item: unknown; addHandlerAsync: (t: string, h: () => void) => void } = {
      item: { itemType: 'message', internetMessageId: '<a@example.com>' },
      addHandlerAsync: (_t, h) => (fire = h),
    }
    ;(globalThis as { Office?: unknown }).Office = {
      EventType: { ItemChanged: 'itemChanged' },
      MailboxEnums: { ItemType: { Message: 'message' } },
      context: { mailbox },
    }
    const seen: string[] = []
    onSelectedMessageChanged(() => seen.push(String((mailbox.item as { internetMessageId?: string } | null)?.internetMessageId ?? 'none')))
    fire() // the email open when the pane started: no change
    mailbox.item = { itemType: 'message', internetMessageId: '<b@example.com>' }
    fire()
    fire() // Outlook repeats the event for the same email
    mailbox.item = null
    fire()
    mailbox.item = { itemType: 'message', internetMessageId: '<b@example.com>' }
    fire()
    expect(seen).toEqual(['<b@example.com>', 'none', '<b@example.com>'])
  })
})

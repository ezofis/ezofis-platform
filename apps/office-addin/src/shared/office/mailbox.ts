/** What the task pane shows about the email open in Outlook. */
export interface CurrentMessage {
  subject: string
  fromName: string
  fromEmail: string
  attachmentCount: number
  /** The email's Internet Message-ID: later used to spot an email already saved to EZOFIS. */
  internetMessageId: string
}

function mailbox(): Office.Mailbox | null {
  try {
    return Office.context?.mailbox ?? null
  } catch {
    return null
  }
}

/** The signed-in Outlook user's email address, used as the sign-in hint. */
export function outlookUserEmail(): string {
  return mailbox()?.userProfile?.emailAddress ?? ''
}

export function currentMessage(): CurrentMessage | null {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  if (!item || item.itemType !== Office.MailboxEnums.ItemType.Message) return null
  return {
    subject: item.subject || '(no subject)',
    fromName: item.from?.displayName ?? '',
    fromEmail: item.from?.emailAddress ?? '',
    attachmentCount: (item.attachments ?? []).filter((a) => !a.isInline).length,
    internetMessageId: item.internetMessageId ?? '',
  }
}

/** With a pinned task pane, Outlook keeps it open while the user selects another email. Returns the unsubscribe function. */
export function onSelectedMessageChanged(handler: () => void): () => void {
  const mb = mailbox()
  if (!mb?.addHandlerAsync) return () => {}
  mb.addHandlerAsync(Office.EventType.ItemChanged, handler)
  return () => mb.removeHandlerAsync(Office.EventType.ItemChanged)
}

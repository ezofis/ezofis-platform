import { logIssue } from '../log'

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

function readItem(): Office.MessageRead {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  if (!item || item.itemType !== Office.MailboxEnums.ItemType.Message) throw new Error('Select an email first.')
  return item
}

/** Wraps an Office callback API in a promise. */
function officeCall<T>(start: (done: (result: Office.AsyncResult<T>) => void) => void): Promise<T> {
  return new Promise((resolve, reject) =>
    start((result) =>
      {
        if (result.status === Office.AsyncResultStatus.Succeeded) return resolve(result.value)
        logIssue('Outlook', 'Outlook refused a request from the add-in', { code: result.error?.code, message: result.error?.message })
        reject(new Error("Outlook couldn't read this email just now. Select the email again, then try again."))
      },
    ),
  )
}

/** When the email arrived (falls back to now). */
export function receivedDate(): Date {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  const created = item?.dateTimeCreated
  return created instanceof Date && !Number.isNaN(created.getTime()) ? created : new Date()
}

/** The email body as plain text, for the AI to read. */
export function emailBodyText(): Promise<string> {
  const item = readItem()
  return officeCall<string>((done) => item.body.getAsync(Office.CoercionType.Text, done))
}

/** True when this Outlook can hand over the whole email as a file (Mailbox 1.14). */
export function canSaveWholeEmail(): boolean {
  try {
    return Office.context.requirements.isSetSupported('Mailbox', '1.14')
  } catch {
    return false
  }
}

/** The whole email as an .eml file, base64 encoded. */
export function emailAsEmlBase64(): Promise<string> {
  const item = readItem() as Office.MessageRead & {
    getAsFileAsync?: (callback: (result: Office.AsyncResult<string>) => void) => void
  }
  if (!item.getAsFileAsync || !canSaveWholeEmail()) {
    return Promise.reject(new Error('This version of Outlook cannot save the whole email. Update Outlook, or save the attachments only.'))
  }
  return officeCall<string>((done) => item.getAsFileAsync!(done))
}

/** An attachment that can be saved to EZOFIS. */
export interface MailAttachment {
  id: string
  name: string
  size: number
  contentType: string
}

/** File attachments and attached emails; inline pictures (signatures, logos) and cloud links are left out. */
export function listAttachments(): MailAttachment[] {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  return (item?.attachments ?? [])
    .filter((a) => !a.isInline && a.attachmentType !== Office.MailboxEnums.AttachmentType.Cloud)
    .map((a) => ({
      id: a.id,
      name: a.attachmentType === Office.MailboxEnums.AttachmentType.Item && !/\.eml$/i.test(a.name) ? `${a.name}.eml` : a.name,
      size: a.size,
      contentType: a.contentType ?? 'application/octet-stream',
    }))
}

/** An attachment's content as base64 (attached emails come back as .eml text and are encoded here). */
export async function attachmentBase64(id: string): Promise<string> {
  const item = readItem()
  if (!item.getAttachmentContentAsync) throw new Error('This version of Outlook cannot read attachments. Update Outlook.')
  const content = await officeCall<Office.AttachmentContent>((done) => item.getAttachmentContentAsync(id, done))
  if (content.format === Office.MailboxEnums.AttachmentContentFormat.Base64) return content.content
  if (content.format === Office.MailboxEnums.AttachmentContentFormat.Eml || content.format === Office.MailboxEnums.AttachmentContentFormat.ICalendar) {
    return btoa(unescape(encodeURIComponent(content.content)))
  }
  throw new Error('This attachment is a cloud link, which cannot be saved to EZOFIS.')
}

/**
 * Shows "Saved in EZOFIS · …" as an information bar at the top of the open email (the prototype's reading-pane flag).
 * Works with read permission; failures are ignored, as the bar is only a reminder.
 */
export function showSavedBar(text: string): void {
  try {
    const item = mailbox()?.item as Office.MessageRead | null | undefined
    const messages = item?.notificationMessages
    if (!messages?.replaceAsync) return
    messages.replaceAsync('ezofisSaved', {
      type: Office.MailboxEnums.ItemNotificationMessageType.InformationalMessage,
      message: text.length > 150 ? `${text.slice(0, 147)}...` : text,
      icon: 'Icon.16',
      persistent: true,
    })
  } catch {
    // Older Outlook without notification messages: nothing to show.
  }
}

/** The bar's text for a saved email. */
export function savedBarText(repositoryName: string, savedAt: string): string {
  const day = new Date(savedAt)
  const date = Number.isNaN(day.getTime()) ? '' : ` on ${day.toLocaleDateString()}`
  return `Saved in EZOFIS · ${repositoryName || 'repository'}${date}`
}

/** Opens a new Outlook email with the file attached. Outlook downloads the file from `url` itself. */
export function newEmailWithAttachment(fileName: string, url: string): void {
  const mb = mailbox()
  if (!mb || !Office.context.requirements.isSetSupported('Mailbox', '1.6')) {
    throw new Error('This version of Outlook cannot attach files from EZOFIS. Use Open, then attach the file yourself.')
  }
  mb.displayNewMessageForm({ attachments: [{ type: 'file', name: fileName, url }] })
}

/** Opens Outlook's reply form for the open email with `text` as the reply body. */
export function replyWithText(text: string): void {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  if (!item?.displayReplyForm) throw new Error('Open an email first, then insert the answer into a reply.')
  const html = text
    .split('\n')
    .map((line) => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
    .join('<br>')
  item.displayReplyForm(html)
}

/**
 * Identifies the selected email: its Internet Message-ID (the same in every window and after Outlook restarts), else
 * Outlook's item id. '' when no email is selected.
 */
export function messageKey(): string {
  const item = mailbox()?.item as Office.MessageRead | null | undefined
  if (!item || item.itemType !== Office.MailboxEnums.ItemType.Message) return ''
  return item.internetMessageId || item.itemId || ''
}

// Outlook keeps one ItemChanged handler per add-in, so one handler fans out to every listener. Outlook can send
// ItemChanged more than once for the same email (re-selecting it, or opening and pinning the pane); listeners only
// hear about a real change, so a form being filled in is not reset by an echo.
const itemListeners = new Set<() => void>()
let itemHandlerAdded = false
let lastKey: string | null = null

/** Called by the ItemChanged handler: tells the listeners only when another email (or none) is now selected. */
export function notifySelectionChanged(): void {
  const key = messageKey()
  if (key === lastKey) return
  lastKey = key
  itemListeners.forEach((listener) => listener())
}

/**
 * With a pinned task pane, Outlook keeps it open while the user selects another email, or none (SupportsNoItemContext).
 * The handler runs once per change of email. Returns the unsubscribe function.
 */
export function onSelectedMessageChanged(handler: () => void): () => void {
  const mb = mailbox()
  if (!mb?.addHandlerAsync) return () => {}
  itemListeners.add(handler)
  if (!itemHandlerAdded) {
    itemHandlerAdded = true
    lastKey = messageKey()
    mb.addHandlerAsync(Office.EventType.ItemChanged, notifySelectionChanged)
  }
  return () => {
    itemListeners.delete(handler)
  }
}

/** The Outlook account's address, so drafts of one mailbox never show in another. */
export function outlookAccount(): string {
  return outlookUserEmail().toLowerCase()
}

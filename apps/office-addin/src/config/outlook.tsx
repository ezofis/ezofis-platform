import { useCallback, useEffect, type Dispatch, type SetStateAction } from 'react'

import type { HostConfig } from '../app/App'
import { askAssistant, answerText, summaryAnswer, type AssistantAnswer } from '../app/api/assistant'
import { fetchAiSummary } from '../app/api/summary'
import { createDownloadLink, type FoundItem } from '../app/api/items'
import {
  base64ToBlob,
  emailFileName,
  emailNameFromField,
  rememberSaved,
  valuesFromEmail,
  wasSaved,
  type SavedRecord,
} from '../app/api/save'
import type { Session } from '../app/auth/session'
import {
  attachmentBase64,
  canSaveWholeEmail,
  currentMessage,
  emailAsEmlBase64,
  emailBodyText,
  listAttachments,
  messageKey,
  newEmailWithAttachment,
  onSelectedMessageChanged,
  outlookAccount,
  outlookUserEmail,
  receivedDate,
  replyWithText,
  savedBarText,
  showSavedBar,
  type CurrentMessage,
} from '../app/office/mailbox'
import { findPassages, quote } from '../app/passages'
import { say } from '../app/screens/AskParts'
import type { AskItem, AskSource } from '../app/screens/AskScreen'
import type { OfficeAction } from '../app/screens/Find'
import { startTab as startPanelTab, type PanelTab } from '../app/screens/Panel'
import type { SaveSource, SaveTarget } from '../app/screens/SaveScreen'
import type { ShellTab } from '../app/screens/Shell'
import type { TourStep } from '../app/screens/Tour'

// Outlook's configuration of the EZOFIS add-in: everything that differs from Word, and nothing else. The screens are
// in src/app/ and are the same for every Office app.
//
// - Opens on Save email when an email is selected, otherwise Ask AI; another email selected opens Save email for it.
// - Signs in silently with the Outlook account (change request A5).
// - "This email" is the selected email; Save saves it (.eml) and its attachments, linked to it in EZOFIS.

/* ---------- Panel ---------- */

const TABS: PanelTab<ShellTab>[] = [
  { id: 'ai', icon: 'spark', label: 'Ask AI', title: 'Ask AI' },
  { id: 'find', icon: 'search', label: 'Find a document', title: 'Find' },
  { id: 'save', icon: 'upload', label: 'Archive this email', title: 'Archive' },
]

/** The first-run tour: what each tab does, then where EZOFIS lives in Outlook. Shown once per computer. */
export const TOUR: TourStep<ShellTab>[] = [
  {
    title: 'Welcome to EZOFIS for Outlook',
    tab: 'ai',
    text: <p>Save emails and attachments to EZOFIS, find documents, start workflows and ask EZOFIS AI, without leaving Outlook. Here is a quick look round.</p>,
  },
  {
    title: 'Ask AI',
    icon: 'spark',
    tab: 'ai',
    text: <p>Ask about the email you have selected, such as the amount or due date, or about all your EZOFIS files. The Home button always brings you back here.</p>,
  },
  {
    title: 'Find a document',
    icon: 'search',
    tab: 'find',
    text: <p>Search every repository you can access, add filters, then open a document in EZOFIS, attach it to a new email or ask EZOFIS AI about it.</p>,
  },
  {
    title: 'Archive',
    icon: 'upload',
    tab: 'save',
    text: <p>Opens by itself when you select an email. Choose a folder, and the folder's fields are filled in from the email and its attachments for you to check. Your changes are kept as a draft until you save.</p>,
  },
  {
    title: 'Pin EZOFIS for one-click access',
    icon: 'pin',
    text: <PinSteps />,
  },
]

/** The tab to open: `?tab=` (older manifests), else Save email when an email is selected, else Ask AI. */
export function startTab(search: string, emailSelected: boolean): ShellTab {
  return startPanelTab(TABS, search, null, emailSelected ? 'save' : 'ai')
}

/** "Saved in EZOFIS · …" on saved emails, and Save email for each newly selected email. */
function useOutlookEffects(session: Session, setTab: Dispatch<SetStateAction<ShellTab>>) {
  const markSaved = useCallback(() => {
    const message = currentMessage()
    const saved = message ? wasSaved(session.tenantId, message.internetMessageId) : null
    if (saved) showSavedBar(savedBarText(saved.repositoryName, saved.at))
  }, [session.tenantId])
  useEffect(() => markSaved(), [markSaved])

  // No email selected any more: Save has nothing to show, so Ask AI. The helper only reports real changes, so a
  // repeated event for the same email does not switch tabs.
  useEffect(
    () =>
      onSelectedMessageChanged(() => {
        markSaved()
        const selected = currentMessage() !== null
        setTab((t) => (selected ? 'save' : t === 'save' ? 'ai' : t))
      }),
    [markSaved, setTab],
  )
}

/* ---------- Pinning (the tour's last step) ---------- */

// How to keep EZOFIS one click away in each Outlook (change request 11). Outlook decides pinning, and only the user
// can do it, so the first-run tour's last step shows these steps.

export function PinSteps() {
  return (
    <ul className="pinsteps">
      <li>
        <b>1</b>
        <span>
          <strong>Outlook on the web and the new Outlook:</strong> open an email, then on the ribbon click <strong>More apps</strong> (or <strong>Apps</strong>).
        </span>
      </li>
      <li>
        <b>2</b>
        <span>
          Right-click <strong>EZOFIS</strong> (or click its <strong>…</strong>) → <strong>Pin</strong>. EZOFIS then stays on the ribbon, one click away.
        </span>
      </li>
      <li>
        <b>3</b>
        <span>
          <strong>Classic Outlook for Windows:</strong> EZOFIS is already on its own <strong>EZOFIS</strong> tab of the ribbon.
        </span>
      </li>
      <li>
        <b>4</b>
        <span>
          Click the <strong>pin</strong> at the top of this panel so it stays open as you move between emails.
        </span>
      </li>
    </ul>
  )
}

/* ---------- Find: Attach to new email ---------- */

/** Find's row menu in Outlook: a new email with the EZOFIS file attached (Outlook downloads it from a short link). */
export const attachToNewEmail: OfficeAction = {
  label: 'Attach to new email',
  icon: 'clip',
  available: () => true,
  async run(item: FoundItem) {
    const link = await createDownloadLink(item.repositoryId, item.id)
    const name = item.fileName || link.fileName
    newEmailWithAttachment(name, link.url)
    return `New email opened with ${name} attached`
  },
}

/* ---------- Ask AI: This email ---------- */

// Outlook's source for the shared Ask AI screen: "This email" is the selected email. EZOFIS AI summarises documents
// stored in EZOFIS, so an email is summarised once it is saved; other questions are answered from the email's own text,
// saved or not. Guide §6.3: "Draft a reply" is left out (EZOFIS AI cannot write email text yet).

/** Email-specific actions with no email selected (the pane can stay open with none, SupportsNoItemContext). */
export const SELECT_EMAIL = 'Select an email to use this action.'

export const NOT_IN_EMAIL = 'I couldn’t find that in this email. Try asking in a different way.'

const SAVE_FIRST: AssistantAnswer = say(
  'Save this email to EZOFIS first (the Save tab), then I can summarise it and its attachments. You can already ask what it says, for example “What is the amount?”',
)

/** The source chip of an answer taken from the open email (a label: Outlook cannot highlight text in a read email). */
const THIS_EMAIL = { label: 'This email', local: true }

interface EmailItem extends AskItem {
  message: CurrentMessage
  /** Saved from this computer: the EZOFIS items it became. */
  saved: SavedRecord | null
}

function emailItem(tenantId: string): EmailItem | null {
  const message = currentMessage()
  if (!message) return null
  const n = message.attachmentCount
  return {
    key: message.internetMessageId || messageKey() || message.subject,
    label: message.subject + (n ? ` (+${n} attachment${n > 1 ? 's' : ''})` : ''),
    title: message.subject,
    message,
    saved: wasSaved(tenantId, message.internetMessageId),
  }
}

async function answerAboutEmail(q: string, item: EmailItem, { sessionId }: { sessionId: string }): Promise<AssistantAnswer> {
  const record = item.saved
  if (/related|similar|other doc/i.test(q)) return askAssistant(`Find documents related to "${item.title}"`, sessionId)
  if (!/summar/i.test(q)) {
    const passages = findPassages(await emailBodyText(), q)
    if (!passages.length) return say(NOT_IN_EMAIL)
    return { paragraphs: ['From this email:', ...passages.map((p) => quote(p.text))], bullets: [], sources: [THIS_EMAIL] }
  }
  if (!record?.items?.length) return SAVE_FIRST
  const repo = record.repositoryId ?? ''
  const emailDoc = record.items.find((i) => i.isEmail)
  const attachments = record.items.filter((i) => !i.isEmail)
  if (/attach/i.test(q)) {
    if (!attachments.length) return { paragraphs: ['No attachments of this email were saved to EZOFIS.'], bullets: [], sources: [] }
    const parts = await Promise.all(attachments.map(async (a) => ({ title: a.name, data: await fetchAiSummary(repo, a.itemId) })))
    return summaryAnswer(parts, attachments.map((a) => ({ label: a.name })))
  }
  const target = emailDoc ?? attachments[0]
  if (!target) return SAVE_FIRST
  return summaryAnswer([{ title: target.name, data: await fetchAiSummary(repo, target.itemId) }], [{ label: target.name }])
}

export const OUTLOOK_ASK: AskSource<EmailItem> = {
  app: 'outlook',
  itemScope: 'This email',
  itemIcon: 'mail',
  suggestions: {
    item: ['Summarise this email', 'What is the amount?', 'When is it due?', 'Summarise the attachments'],
    all: ['Which invoices are waiting for approval?', 'Show documents added this week', 'Find contracts expiring this year', 'Which suppliers sent the most invoices?'],
  },
  placeholder: 'Ask about this email or your files…',
  noItem: SELECT_EMAIL,
  hasItem: () => currentMessage() !== null,
  read: (tenantId) => Promise.resolve(emailItem(tenantId)),
  onChanged: onSelectedMessageChanged,
  answer: answerAboutEmail,
  // The first question about each email checks it is in EZOFIS (saved from this computer): if not, it offers Archive.
  firstQuestion: (item) => (item.saved?.items?.length ? null : "This email hasn't been saved to EZOFIS yet."),
  notFound: NOT_IN_EMAIL,
  insert: {
    label: 'Insert into reply',
    icon: 'reply',
    run: async (answer) => {
      try {
        replyWithText(answerText(answer))
        return 'Inserted into a reply draft'
      } catch (e) {
        return e instanceof Error ? e.message : 'Could not open a reply.'
      }
    },
  },
}

/* ---------- Save email ---------- */

// Outlook's source for the shared Save screen: the selected email (.eml) and its attachments, each its own document,
// the attachments linked to the email in EZOFIS. Emails saved from this computer are remembered by Message-ID, so
// selecting one again opens on Done and shows "Saved in EZOFIS" at the top of the email.

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

interface EmailTarget extends SaveTarget {
  message: CurrentMessage
  received: Date
}

function load(tenantId: string): Promise<EmailTarget | null> {
  const message = currentMessage()
  if (!message) return Promise.resolve(null)
  const whole = canSaveWholeEmail()
  const n = message.attachmentCount
  return Promise.resolve({
    key: message.internetMessageId || messageKey() || message.subject,
    title: message.subject,
    meta: `${message.fromName || message.fromEmail} · ${n} attachment${n === 1 ? '' : 's'}`,
    icon: 'mail',
    tone: 'blu',
    message,
    received: receivedDate(),
    record: wasSaved(tenantId, message.internetMessageId),
    entries: [
      {
        key: 'email',
        name: 'Email message (.eml)',
        size: 0,
        contentType: 'message/rfc822',
        icon: 'mail',
        primary: true,
        on: whole,
        unavailable: whole ? null : 'Needs a newer version of Outlook',
      },
      ...listAttachments().map((a) => ({
        key: a.id,
        name: a.name,
        size: a.size,
        contentType: a.contentType,
        icon: 'file' as const,
        on: true,
        unavailable: a.size > MAX_UPLOAD_BYTES ? 'Over 100 MB' : null,
      })),
    ],
  })
}

export const OUTLOOK_SAVE: SaveSource<EmailTarget> = {
  noun: 'email',
  noTarget: 'Select an email to use this action.',
  account: () => outlookAccount(),
  currentKey: () => {
    const message = currentMessage()
    return message ? message.internetMessageId || messageKey() || message.subject : ''
  },
  load,
  onChanged: onSelectedMessageChanged,
  initialValues: (t, fields) => valuesFromEmail(fields, { ...t.message, received: t.received }),
  async content(_t, entry) {
    const base64 = entry.primary ? await emailAsEmlBase64() : await attachmentBase64(entry.key)
    return base64ToBlob(base64, entry.contentType)
  },
  // The names the add-in asks for: an attachment its own name, extension included; the email an .eml named from the
  // repository's naming configuration and the metadata, else "<date> <subject>.eml". The add-in never renames a file to
  // dodge a version: when a file with that name is already in the folder, the repository's own Version Strategy
  // (Incremental, Timestamp or Replace) decides, as for any upload in V6.
  fileName(t, entry, fields, values) {
    if (!entry.primary) return { name: entry.name, unique: false }
    return { name: emailNameFromField(fields, values) ?? emailFileName(t.message.subject, t.received), unique: false }
  },
  saveAgainLabel: 'Do you want to save this mail to another folder?',
  afterSave(t, outcome, tenantId) {
    const id = t.message.internetMessageId
    const before = wasSaved(tenantId, id)
    const at = new Date().toISOString()
    rememberSaved(tenantId, id, {
      at: before?.at ?? at,
      repositoryName: outcome.repositoryName,
      repositoryId: outcome.repositoryId,
      items: outcome.saved.map((x) => ({ itemId: x.itemId, name: x.name, isEmail: x.primary })),
      folder: outcome.folder,
      type: outcome.type,
      workflow: outcome.workflow ?? before?.workflow,
    })
    showSavedBar(savedBarText(outcome.repositoryName, at))
  },
  workflowKnown: (t) => ({
    Subject: t.message.subject,
    From: t.message.fromEmail || t.message.fromName,
    'Received Date': t.received.toISOString().slice(0, 10),
  }),
  afterWorkflow(t, summary, tenantId) {
    const record = wasSaved(tenantId, t.message.internetMessageId)
    if (record) rememberSaved(tenantId, t.message.internetMessageId, { ...record, workflow: summary })
  },
}

/* ---------- The configuration ---------- */

const outlook: HostConfig = {
  host: 'outlook',
  officeEmail: outlookUserEmail,
  tabs: TABS,
  tour: TOUR,
  firstTab: () => (currentMessage() ? 'save' : 'ai'),
  officeAction: () => attachToNewEmail,
  useAppEffects: useOutlookEffects,
  ask: OUTLOOK_ASK,
  save: OUTLOOK_SAVE,
}

export default outlook

import type { HostConfig } from '../app/App'
import { askAssistant, answerText, summaryAnswer, type AssistantAnswer } from '../app/api/assistant'
import { fetchAiSummary } from '../app/api/summary'
import { downloadItemFile, getItemDetail, type FoundItem } from '../app/api/items'
import { itemFieldValues, lastSavedBy } from '../app/api/itemValues'
import { fileNameField } from '../app/api/save'
import {
  documentBytes,
  documentFileName,
  documentText,
  documentUrl,
  insertIntoDocument,
  isWordFile,
  openAsNewDocument,
  readLink,
  selectInDocument,
  toBase64,
  writeLink,
  type EzofisLink,
} from '../app/office/document'
import { findPassages, quote } from '../app/passages'
import { say } from '../app/screens/AskParts'
import type { AskItem, AskSource } from '../app/screens/AskScreen'
import type { OfficeAction } from '../app/screens/Find'
import type { PanelTab } from '../app/screens/Panel'
import { sizeLabel } from '../app/screens/SaveParts'
import type { Linked, SaveSource, SaveTarget } from '../app/screens/SaveScreen'
import { shellStartTab, type ShellTab } from '../app/screens/Shell'
import type { TourStep } from '../app/screens/Tour'

// Word's configuration of the EZOFIS add-in: everything that differs from Outlook, and nothing else. The screens are
// in src/app/ and are the same for every Office app.
//
// - Opens on Ask AI: Save reads the document with EZOFIS AI only when asked (AI credits).
// - Signs in with the Microsoft account only, silently, as Outlook does (Word must be allowed in the Entra app).
// - "This document" is the open document; Save saves it as a .docx, or as a new version of the EZOFIS document it
//   came from (the link is stored in the document).

/* ---------- Panel ---------- */

export const TABS: PanelTab<ShellTab>[] = [
  { id: 'ai', icon: 'spark', label: 'Ask AI', title: 'Ask AI' },
  { id: 'find', icon: 'search', label: 'Find a document', title: 'Find' },
  { id: 'save', icon: 'upload', label: 'Save this document', title: 'Save document' },
]

/** The first-use tour: what each tab does, then where EZOFIS lives in Word. Shown once per computer. */
export const TOUR: TourStep<ShellTab>[] = [
  {
    title: 'Welcome to EZOFIS for Word',
    tab: 'ai',
    text: <p>Save this document to EZOFIS, find and open documents, start workflows and ask EZOFIS AI, without leaving Word. Here is a quick look round.</p>,
  },
  {
    title: 'Ask AI',
    icon: 'spark',
    tab: 'ai',
    text: <p>Ask about this document, such as its notice period or payment terms, or about all your EZOFIS files. The Home button always brings you back here.</p>,
  },
  {
    title: 'Find a document',
    icon: 'search',
    tab: 'find',
    text: <p>Search every repository you can access, add filters, then open a document in EZOFIS or in a new Word window, or ask EZOFIS AI about it.</p>,
  },
  {
    title: 'Save this document',
    icon: 'upload',
    tab: 'save',
    text: <p>EZOFIS AI picks the folder and fills in the fields. A document opened from EZOFIS can be saved as its next version.</p>,
  },
  {
    title: 'Keep EZOFIS at hand',
    icon: 'pin',
    text: <p>The <strong>EZOFIS</strong> button on Word’s EZOFIS tab opens this panel.</p>,
  },
]

/* ---------- Find: Open in new Office file ---------- */

/**
 * Find's row menu in Word: the EZOFIS file opens as a new Word document that remembers where it came from (for
 * "Save → New version"). Other file types are not offered here; Open in EZOFIS shows them.
 */
export function openInNewDocument(tenantId: string): OfficeAction {
  return {
    label: 'Open in new Office file',
    icon: 'file',
    available: (item) => isWordFile(item.fileName),
    unavailableHint: 'Word documents only. Use Open in EZOFIS for other files.',
    async run(item: FoundItem) {
      const fileName = item.fileName || 'document.docx'
      const bytes = await downloadItemFile(item.repositoryId, item.id)
      await openAsNewDocument(toBase64(bytes), { tenantId, repositoryId: item.repositoryId, itemId: item.id })
      return `Opening ${fileName} in a new Word window`
    },
  }
}

/* ---------- Ask AI: This document ---------- */

// Word's source for the shared Ask AI screen: "This document" is the open document. Its summary comes from the copy
// saved in EZOFIS (this organisation only); other questions are answered from its own paragraphs, which a source chip
// highlights in the document.

export const NOT_IN_DOCUMENT = 'I couldn’t find that in this document. Try asking in a different way.'
export const SAVE_FIRST =
  'Save this document to EZOFIS first (the Save tab), then I can summarise it. You can already ask what it says about something, for example "What is the notice period?"'

interface DocumentItem extends AskItem {
  /** Where it is saved in EZOFIS (this organisation only), or null. */
  link: EzofisLink | null
}

async function readDocument(tenantId: string): Promise<DocumentItem> {
  const text = await documentText().catch(() => '')
  const link = await readLink().catch(() => null)
  const name = documentFileName(documentUrl(), text.split(/[\r\n]/)[0] ?? '')
  return { key: documentUrl() || name, label: name || 'This document', title: name.replace(/\.\w+$/, ''), link: link?.tenantId === tenantId ? link : null }
}

async function answerAboutDocument(q: string, item: DocumentItem, { sessionId }: { sessionId: string }): Promise<AssistantAnswer> {
  if (/summar/i.test(q)) {
    if (!item.link) return say(SAVE_FIRST)
    return summaryAnswer([{ title: item.label, data: await fetchAiSummary(item.link.repositoryId, item.link.itemId) }], [{ label: item.label }])
  }
  if (/related|similar|other (doc|file|version|contract)/i.test(q)) {
    return askAssistant(item.title ? `Find documents related to "${item.title}"` : q, sessionId)
  }
  const passages = findPassages(await documentText(), q)
  if (!passages.length) return say(NOT_IN_DOCUMENT)
  return {
    paragraphs: ['From this document:', ...passages.map((p) => quote(p.text))],
    bullets: [],
    sources: passages.map((p) => ({ label: `Paragraph ${p.number} · this document`, find: p.text })),
  }
}

export const WORD_ASK: AskSource<DocumentItem> = {
  app: 'word',
  itemScope: 'This document',
  itemIcon: 'file',
  suggestions: {
    item: ['Summarise this document', 'What is the notice period?', 'What are the payment terms?', 'When does it expire?'],
    all: ['Find documents like this one', 'Which invoices are waiting for approval?', 'Show documents added this week', 'Find contracts expiring this year'],
  },
  placeholder: 'Ask anything about your documents…',
  // A Word pane always has a document open.
  noItem: 'Open a document to use this action.',
  hasItem: () => true,
  read: readDocument,
  answer: answerAboutDocument,
  notFound: NOT_IN_DOCUMENT,
  insert: {
    label: 'Insert into document',
    icon: 'plus',
    run: async (answer) => {
      try {
        await insertIntoDocument(answerText(answer))
        return 'Inserted into the document'
      } catch {
        return 'Could not insert into the document. Click in the document and try again.'
      }
    },
  },
  async openSource(source) {
    if (!source.find) return null
    try {
      return (await selectInDocument(source.find)) ? 'Highlighted in the document' : 'That text is no longer in the document.'
    } catch {
      return 'Could not find it in the document.'
    }
  },
}

/* ---------- Save document ---------- */

// Word's source for the shared Save screen: the open document, saved as a .docx. A document that came from EZOFIS
// (opened from Find, or saved before; the link is stored in the document) can be saved as its next version, in the
// same folder under the same name, with its stored values.

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
const today = () => new Date().toISOString().slice(0, 10).split('-').reverse().join('-')

interface DocumentTarget extends SaveTarget {
  text: string
  bytes: Uint8Array
}

async function load(tenantId: string): Promise<DocumentTarget> {
  const [text, bytes, stored] = await Promise.all([documentText(), documentBytes(), readLink().catch(() => null)])
  const name = documentFileName(documentUrl(), text.split(/\r?\n/).find((l) => l.trim()) ?? '')
  // A link from another organisation is ignored: never mix organisations.
  const link = stored && stored.tenantId === tenantId ? stored : null
  let linked: Linked | null = null
  let note: string | null = null
  if (link) {
    try {
      const detail = await getItemDetail(link.repositoryId, link.itemId)
      linked = { repositoryId: link.repositoryId, itemId: link.itemId, fileName: detail.fileName, version: detail.version, fields: detail.fields, savedBy: lastSavedBy(detail.fields) }
    } catch {
      note = 'The EZOFIS document this one came from could not be found. It will be saved as a new document.'
    }
  }
  return {
    key: documentUrl() || (link ? `ezofis:${link.itemId}` : ''),
    title: name,
    meta: [sizeLabel(bytes.length), today()].join(' · '),
    icon: 'file',
    tone: 'v',
    text,
    bytes,
    linked,
    note,
    entries: [
      {
        key: 'document',
        name,
        size: bytes.length,
        contentType: DOCX,
        icon: 'file',
        on: true,
        unavailable: bytes.length > MAX_UPLOAD_BYTES ? 'Over 100 MB' : null,
      },
    ],
  }
}

export const WORD_SAVE: SaveSource<DocumentTarget> = {
  noun: 'document',
  noTarget: 'Open a document to save it to EZOFIS.',
  showVersion: true,
  account: (session) => session.email,
  // A Word pane always has a document open.
  currentKey: () => documentUrl() || 'document',
  load,
  initialValues(t, fields, repositoryId) {
    const out: Record<string, string> = t.linked && t.linked.repositoryId === repositoryId ? itemFieldValues(fields, t.linked.fields) : {}
    const nameField = fileNameField(fields)
    if (nameField && !out[nameField.name]) out[nameField.name] = t.title.replace(/\.\w+$/, '')
    return out
  },
  // Read the document again: it may have changed since the form opened.
  content: async (t) => new Blob([(await documentBytes().catch(() => t.bytes)) as BlobPart], { type: DOCX }),
  fileName: (t) => ({ name: t.title, unique: true }),
  saveAgainLabel: 'Save Document',
  afterSave(_t, outcome, tenantId) {
    const saved = outcome.saved[0]
    if (saved) void writeLink({ tenantId, repositoryId: outcome.repositoryId, itemId: saved.itemId }).catch(() => undefined)
  },
  workflowKnown: () => ({}),
}

/* ---------- The configuration ---------- */

const word: HostConfig = {
  host: 'word',
  tabs: TABS,
  tour: TOUR,
  firstTab: () => 'ai',
  officeAction: openInNewDocument,
  ask: WORD_ASK,
  save: WORD_SAVE,
}

/** The tab to open: `?tab=` (older manifests), else Ask AI. */
export function startTab(search: string): ShellTab {
  return shellStartTab(word, search)
}

export default word

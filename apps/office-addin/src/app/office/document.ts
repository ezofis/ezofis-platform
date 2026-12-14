import { logIssue } from '../log'

// Word-only Office.js helpers: the open document and new documents. (Outlook's are in mailbox.ts.)

/** Files Word can open from bytes with `Word.createDocument`: Word documents and templates. */
export function isWordFile(fileName: string | null | undefined): boolean {
  return /\.(docx|docm|dotx|dotm)$/i.test(fileName ?? '')
}

/** Bytes → base64, in chunks (a large file would overflow `String.fromCharCode(...bytes)`). */
export function toBase64(data: ArrayBuffer | Uint8Array): string {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  return btoa(binary)
}

/**
 * Which EZOFIS document a Word document is: stored in the document (custom property "EZOFIS"), so it travels with the
 * .docx. Written when a file is opened from EZOFIS or saved to it; the next Save offers "New version". Only ids: Word
 * custom properties hold at most 255 characters, and the file name is read from EZOFIS when needed.
 */
export interface EzofisLink {
  tenantId: string
  repositoryId: string
  itemId: string
}

export const LINK_PROPERTY = 'EZOFIS'

export function linkToText(link: EzofisLink): string {
  return JSON.stringify({ v: 1, tenantId: link.tenantId, repositoryId: link.repositoryId, itemId: link.itemId })
}

/** The stored link, or null when it is missing or not ours. */
export function linkFromText(text: string | null | undefined): EzofisLink | null {
  try {
    const o = JSON.parse(text ?? '') as Partial<EzofisLink> & { v?: number }
    if (o?.v !== 1) return null
    const { tenantId, repositoryId, itemId } = o
    if (![tenantId, repositoryId, itemId].every((x) => typeof x === 'string' && x)) return null
    return { tenantId: tenantId!, repositoryId: repositoryId!, itemId: itemId! }
  } catch {
    return null
  }
}

/**
 * Opens a .docx in a new Word window (WordApi 1.3). When Word allows it (WordApiHiddenDocument 1.3), the new document
 * remembers which EZOFIS document it came from; without that, Save treats it as a new document.
 */
export async function openAsNewDocument(base64: string, link?: EzofisLink): Promise<void> {
  if (!Office.context.requirements.isSetSupported('WordApi', '1.3')) {
    throw new Error('This version of Word cannot open files from EZOFIS. Use Open in EZOFIS, then download the file.')
  }
  await Word.run(async (context) => {
    const created = context.application.createDocument(base64)
    if (link && Office.context.requirements.isSetSupported('WordApiHiddenDocument', '1.3')) {
      created.properties.customProperties.add(LINK_PROPERTY, linkToText(link))
    }
    created.open()
    await context.sync()
  })
}

/* ---------- the open document (Save, Ask AI) ---------- */

/**
 * A file name for the open document: the last part of its address (local path or OneDrive/SharePoint URL), else its
 * first line, else "Untitled document". Always a Word file name: `getFileAsync(Compressed)` returns the .docx bytes.
 */
export function documentFileName(url: string | null | undefined, firstLine = ''): string {
  let last = (url ?? '').split(/[?#]/)[0]!.split(/[\\/]/).pop() ?? ''
  try {
    last = decodeURIComponent(last)
  } catch {
    // keep it as it is
  }
  let base = last.trim()
  if (!base) base = firstLine.replace(/\s+/g, ' ').trim().slice(0, 80)
  base = base.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled document'
  if (/\.(docx|docm)$/i.test(base)) return base
  return `${base.replace(/\.(doc|dotx|dotm|rtf|odt|txt)$/i, '')}.docx`
}

/** The document's text (for EZOFIS AI): `body.text`, WordApi 1.1. */
export async function documentText(): Promise<string> {
  return Word.run(async (context) => {
    const body = context.document.body
    body.load('text')
    await context.sync()
    return body.text ?? ''
  })
}

/** The document's address as Word knows it (empty for a new document). */
export function documentUrl(): string {
  try {
    return Office.context?.document?.url ?? ''
  } catch {
    return '' // Office.js not loaded (a browser outside Office)
  }
}

/** Joins file slices into one byte array. */
export function joinSlices(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * The document as a .docx, as it is now (unsaved changes included): `getFileAsync(Compressed)`, read slice by slice.
 * The file is always closed again: Word allows only two open file handles.
 */
export function documentBytes(): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    Office.context.document.getFileAsync(Office.FileType.Compressed, { sliceSize: 4 * 1024 * 1024 }, (result) => {
      if (result.status !== Office.AsyncResultStatus.Succeeded) {
        logIssue('Word', 'Word refused to give the document file', { code: result.error?.code, message: result.error?.message })
        reject(new Error("Word couldn't read this document just now. Click in the document, then try again."))
        return
      }
      const file = result.value
      const parts: Uint8Array[] = []
      const finish = (error?: Error) => file.closeAsync(() => (error ? reject(error) : resolve(joinSlices(parts))))
      const read = (index: number) => {
        if (index >= file.sliceCount) return finish()
        file.getSliceAsync(index, (slice) => {
          if (slice.status !== Office.AsyncResultStatus.Succeeded) {
            logIssue('Word', `Word refused part ${index + 1} of ${file.sliceCount} of the document file`, { code: slice.error?.code, message: slice.error?.message })
            return finish(new Error("Word couldn't read this document just now. Click in the document, then try again."))
          }
          const data = slice.value.data as ArrayBuffer | number[]
          parts.push(data instanceof ArrayBuffer ? new Uint8Array(data) : Uint8Array.from(data))
          read(index + 1)
        })
      }
      read(0)
    })
  })
}

const canUseProperties = () => Office.context.requirements.isSetSupported('WordApi', '1.3')

/** The EZOFIS link stored in this document, or null (none, not ours, or Word too old to read it). */
export async function readLink(): Promise<EzofisLink | null> {
  if (!canUseProperties()) return null
  return Word.run(async (context) => {
    const property = context.document.properties.customProperties.getItemOrNullObject(LINK_PROPERTY)
    property.load('value')
    await context.sync()
    return property.isNullObject ? null : linkFromText(String(property.value ?? ''))
  })
}

/** Stores the EZOFIS link in this document. It is kept when the user saves the document. False: Word too old. */
export async function writeLink(link: EzofisLink): Promise<boolean> {
  if (!canUseProperties()) return false
  await Word.run(async (context) => {
    context.document.properties.customProperties.add(LINK_PROPERTY, linkToText(link))
    await context.sync()
  })
  return true
}

/** Inserts text after the cursor or selection (the selection itself is kept) and selects what was inserted. */
export async function insertIntoDocument(text: string): Promise<void> {
  await Word.run(async (context) => {
    const inserted = context.document.getSelection().insertText(text, 'After')
    inserted.select()
    await context.sync()
  })
}

/** Word search accepts at most 255 characters and treats "^" as a special character: a safe, findable start. */
export function searchableStart(text: string, max = 120): string {
  const clean = text.replace(/\^/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max)
  const space = cut.lastIndexOf(' ')
  return space > max / 2 ? cut.slice(0, space) : cut
}

/** Selects (and scrolls to) the first place `text` appears in the document. False when it is not there any more. */
export async function selectInDocument(text: string): Promise<boolean> {
  const find = searchableStart(text)
  if (!find) return false
  return Word.run(async (context) => {
    const results = context.document.body.search(find, { matchCase: true })
    results.load('items')
    await context.sync()
    const first = results.items[0]
    if (!first) return false
    first.select()
    await context.sync()
    return true
  })
}

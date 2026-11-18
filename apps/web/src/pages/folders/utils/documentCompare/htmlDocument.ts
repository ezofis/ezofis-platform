import type { ExtractedDocument, TextToken } from './types'
import { buildLines, normalizeTokenText } from './extractPdfText'
import './compareDocument.css'

/**
 * Word, Excel, CSV and plain-text versions are turned into HTML in the browser
 * (mammoth for .docx, SheetJS for spreadsheets), shown at a fixed width, and their words are
 * measured from the laid-out DOM. Those positions drive the same text diff and highlights as PDFs.
 * Nothing is sent to the API or OCR'd.
 */

/** Layout width of converted documents (CSS px, about a letter page at 96 dpi). */
export const HTML_DOC_WIDTH = 816
export const HTML_DOC_CLASS = 'ez-compare-doc'

/** Spreadsheets: rows read per sheet before stopping (keeps very large files responsive). */
export const MAX_SHEET_ROWS = 3000
const MAX_SHEET_COLUMNS = 60

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const BLOCKED_TAGS = new Set([
  'BASE',
  'EMBED',
  'FORM',
  'IFRAME',
  'LINK',
  'META',
  'OBJECT',
  'SCRIPT',
  'STYLE',
  'SVG',
])

/** Keep converter output inert: no scripts, handlers, frames or javascript: links. */
export const sanitizeHtml = (html: string) => {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
  const root = doc.body.firstElementChild as HTMLElement | null
  if (!root) return ''
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (BLOCKED_TAGS.has(element.tagName.toUpperCase())) {
      element.remove()
      continue
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase()
      const value = attribute.value.trim().toLowerCase()
      const unsafe =
        name.startsWith('on') ||
        name === 'style' ||
        name === 'srcset' ||
        // Images only from the document itself (mammoth embeds them as data URLs).
        (name === 'src' && !value.startsWith('data:image/')) ||
        (name === 'href' &&
          !value.startsWith('#') &&
          !value.startsWith('http://') &&
          !value.startsWith('https://'))
      if (unsafe) {
        element.removeAttribute(attribute.name)
      }
    }
  }
  return root.innerHTML
}

export const docxToHtml = async (buffer: ArrayBuffer) => {
  const mammoth = await import('mammoth')
  const result = await mammoth.convertToHtml({ arrayBuffer: buffer })
  return sanitizeHtml(result.value || '')
}

const columnName = (index: number) => {
  let name = ''
  let n = index + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  return name
}

export type SheetHtml = { html: string; truncated: boolean }

/** Every sheet as a table; each cell carries its address (Sheet1!C5) for the change cards. */
export const spreadsheetToHtml = async (
  buffer: ArrayBuffer,
  sheetLabel: (name: string) => string,
): Promise<SheetHtml> => {
  const XLSX = await import('xlsx')
  const workbook = XLSX.read(buffer, { cellDates: true, type: 'array' })
  let truncated = false
  const parts: string[] = []
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]
    if (!sheet) continue
    const rows = XLSX.utils.sheet_to_json<Array<unknown>>(sheet, {
      blankrows: false,
      defval: '',
      header: 1,
      raw: false,
    })
    if (rows.length > MAX_SHEET_ROWS) truncated = true
    const kept = rows.slice(0, MAX_SHEET_ROWS)
    const width = Math.min(
      MAX_SHEET_COLUMNS,
      Math.max(0, ...kept.map((row) => (Array.isArray(row) ? row.length : 0))),
    )
    if (
      kept.some((row) => Array.isArray(row) && row.length > MAX_SHEET_COLUMNS)
    )
      truncated = true
    const header = Array.from(
      { length: width },
      (_, index) => `<th>${columnName(index)}</th>`,
    ).join('')
    const body = kept
      .map((row, rowIndex) => {
        const cells = Array.from({ length: width }, (_, colIndex) => {
          const value = Array.isArray(row) ? row[colIndex] : ''
          const text = value == null ? '' : String(value)
          const ref = `${name}!${columnName(colIndex)}${rowIndex + 1}`
          return `<td data-ref="${escapeHtml(ref)}">${escapeHtml(text)}</td>`
        }).join('')
        const rowRef = `${name}!${rowIndex + 1}:${rowIndex + 1}`
        return `<tr><th data-ref="${escapeHtml(rowRef)}">${rowIndex + 1}</th>${cells}</tr>`
      })
      .join('')
    parts.push(
      `<h2>${escapeHtml(sheetLabel(name))}</h2><table><thead><tr><th></th>${header}</tr></thead><tbody>${body}</tbody></table>`,
    )
  }
  return { html: parts.join(''), truncated }
}

export const plainTextToHtml = (text: string) =>
  `<pre>${escapeHtml(text)}</pre>`

const waitForImages = async (root: HTMLElement) => {
  const images = Array.from(root.querySelectorAll('img'))
  await Promise.all(
    images.map((image) =>
      image.complete
        ? Promise.resolve()
        : image.decode().catch(() => undefined),
    ),
  )
}

/**
 * Lay the HTML out off-screen at HTML_DOC_WIDTH and read each word's box. The comparison pane
 * renders the same HTML with the same class and width, so the boxes line up with it.
 */
export const measureHtmlDocument = async (
  html: string,
): Promise<ExtractedDocument> => {
  const host = document.createElement('div')
  host.className = HTML_DOC_CLASS
  host.setAttribute('aria-hidden', 'true')
  Object.assign(host.style, {
    left: '-100000px',
    pointerEvents: 'none',
    position: 'absolute',
    top: '0',
    width: `${HTML_DOC_WIDTH}px`,
  })
  host.innerHTML = html
  document.body.appendChild(host)
  try {
    await waitForImages(host)
    const origin = host.getBoundingClientRect()
    const tokens: TextToken[] = []
    const styles = new Map<
      Element,
      { bold: boolean; font: string; fontSize: number; italic: boolean }
    >()
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let node = walker.nextNode() as null | Text
    while (node) {
      const value = node.nodeValue || ''
      const parent = node.parentElement
      if (parent && value.trim()) {
        let style = styles.get(parent)
        if (!style) {
          const computed = getComputedStyle(parent)
          style = {
            bold: (parseInt(computed.fontWeight, 10) || 400) >= 600,
            font: (computed.fontFamily.split(',')[0] || '')
              .replace(/["']/g, '')
              .trim(),
            fontSize: parseFloat(computed.fontSize) || 14,
            italic: computed.fontStyle === 'italic',
          }
          styles.set(parent, style)
        }
        const ref = parent.closest('[data-ref]')?.getAttribute('data-ref')
        const pattern = /\S+/g
        let match: null | RegExpExecArray
        while ((match = pattern.exec(value))) {
          const norm = normalizeTokenText(match[0])
          if (!norm) continue
          range.setStart(node, match.index)
          range.setEnd(node, match.index + match[0].length)
          const box = range.getBoundingClientRect()
          if (!box.width && !box.height) continue
          tokens.push({
            bold: style.bold,
            font: style.font,
            fontSize: style.fontSize,
            h: box.height,
            italic: style.italic,
            line: -1,
            norm,
            page: 1,
            ref: ref || undefined,
            text: match[0],
            w: box.width,
            x: box.left - origin.left,
            y: box.top - origin.top,
          })
        }
      }
      node = walker.nextNode() as null | Text
    }
    const height = Math.max(host.scrollHeight, 200)
    return {
      lines: buildLines(tokens),
      pages: [
        {
          hasText: tokens.length > 0,
          height,
          page: 1,
          tokenCount: tokens.length,
          width: HTML_DOC_WIDTH,
        },
      ],
      tokens,
    }
  } finally {
    host.remove()
  }
}

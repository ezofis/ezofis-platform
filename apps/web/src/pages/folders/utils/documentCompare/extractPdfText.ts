import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { ExtractedDocument, PageInfo, TextLine, TextToken } from './types'

/**
 * Word tokens with positions from the pdf.js text layer. Positions use the same transform the
 * pdf.js text layer uses (viewport × item transform), at scale 1, so highlights drawn from them
 * line up with the rendered page at any zoom (multiply by the zoom).
 *
 * The text content itself is never logged.
 */

type PdfTextItem = {
  fontName?: string
  hasEOL?: boolean
  height?: number
  str?: string
  transform?: number[]
  width?: number
}

/** Unify characters that differ only in typography so they don't show up as changes. */
export const normalizeTokenText = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00A0/g, ' ')
    .trim()

const multiply = (m1: number[], m2: number[]) => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
]

const median = (values: number[]) => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const HEADING_MAX_WORDS = 12

/** Tokens store the glyph box top; the baseline sits 85% of the font size below it. */
const baselineOf = (token: TextToken) => token.y + token.fontSize * 0.85

const isUpperHeading = (text: string) => {
  const letters = text.replace(/[^A-Za-z]/g, '')
  return letters.length >= 3 && letters === letters.toUpperCase()
}

/** Group tokens (already in reading order) into lines and mark headings / table rows. */
export const buildLines = (tokens: TextToken[]): TextLine[] => {
  const lines: TextLine[] = []
  const bodySize = median(tokens.map((token) => token.fontSize)) || 10
  let start = 0
  for (let index = 1; index <= tokens.length; index++) {
    const previous = tokens[index - 1]
    const current = tokens[index]
    const breaks =
      !current ||
      current.page !== previous.page ||
      Math.abs(baselineOf(current) - baselineOf(previous)) >
        Math.max(2, Math.min(current.fontSize, previous.fontSize) * 0.5) ||
      // Same baseline but jumped back to the left: a new column / line.
      current.x + current.w < previous.x - previous.fontSize
    if (!breaks) continue
    const lineTokens = tokens.slice(start, index)
    const text = lineTokens.map((token) => token.text).join(' ')
    const fontSize = Math.max(...lineTokens.map((token) => token.fontSize))
    let wideGaps = 0
    for (let i = 1; i < lineTokens.length; i++) {
      const gap = lineTokens[i].x - (lineTokens[i - 1].x + lineTokens[i - 1].w)
      if (gap > lineTokens[i].fontSize * 2) wideGaps++
    }
    const words = lineTokens.length
    lines.push({
      fontSize,
      isHeading:
        words <= HEADING_MAX_WORDS &&
        (fontSize >= bodySize * 1.25 ||
          (words <= 8 && isUpperHeading(text) && !/\d{3,}/.test(text)) ||
          (words <= 6 && /:$/.test(text))),
      isTableRow: wideGaps >= 2,
      page: lineTokens[0].page,
      text,
      tokenEnd: index,
      tokenStart: start,
      y: Math.min(...lineTokens.map((token) => token.y)),
    })
    for (const token of lineTokens) token.line = lines.length - 1
    start = index
  }
  return lines
}

type FontStyle = { bold: boolean; font: string; italic: boolean }

/** "ABCDEF+Calibri-BoldItalic" → family "Calibri", bold, italic. */
export const parseFontName = (
  rawName: string,
  flags: { bold?: boolean; italic?: boolean } = {},
): FontStyle => {
  const name = rawName.replace(/^[A-Z]{6}\+/, '').trim()
  const bold =
    Boolean(flags.bold) || /bold|black|heavy|semibold|demi/i.test(name)
  const italic = Boolean(flags.italic) || /italic|oblique/i.test(name)
  // Style suffixes can repeat ("TimesNewRomanPS-ItalicMT"): strip until nothing changes.
  const suffix =
    /[-,_ ]?(bold|black|heavy|semibold|demibold|demi|italic|oblique|regular|book|medium|light|mt|ps)$/i
  let font = name
  for (let previous = ''; previous !== font;) {
    previous = font
    font = font.replace(suffix, '').replace(/[-,_ ]+$/, '')
  }
  return { bold, font: font || name, italic }
}

/**
 * Real font names for the page's text items. pdf.js only knows them once the page's fonts are
 * loaded (operator list); the text content itself has internal ids like "g_d0_f2".
 */
const pageFonts = async (
  page: PDFPageProxy,
  items: PdfTextItem[],
): Promise<Map<string, FontStyle>> => {
  const styles = new Map<string, FontStyle>()
  const ids = [
    ...new Set(items.map((item) => item.fontName).filter(Boolean)),
  ] as string[]
  if (!ids.length) return styles
  try {
    await page.getOperatorList()
  } catch {
    return styles
  }
  for (const id of ids) {
    try {
      const font = page.commonObjs.get(id) as
        | {
            bold?: boolean
            italic?: boolean
            loadedName?: string
            name?: string
          }
        | undefined
      if (font?.name) styles.set(id, parseFontName(font.name, font))
    } catch {
      // Font not loaded (e.g. Type3): leave the style unknown rather than guess.
    }
  }
  return styles
}

export type ExtractProgress = (donePages: number, totalPages: number) => void

export const extractDocumentText = async (
  pdf: PDFDocumentProxy,
  options: { onProgress?: ExtractProgress; signal?: AbortSignal } = {},
): Promise<ExtractedDocument> => {
  const tokens: TextToken[] = []
  const pages: PageInfo[] = []

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const page = await pdf.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const before = tokens.length
    const fonts = await pageFonts(page, content.items as PdfTextItem[])

    for (const raw of content.items as PdfTextItem[]) {
      const str = String(raw?.str || '')
      if (!str.trim() || !raw.transform || raw.transform.length < 6) continue
      const tx = multiply(viewport.transform as number[], raw.transform)
      const fontHeight = Math.max(1, Math.hypot(tx[2], tx[3]))
      const itemWidth =
        Number(raw.width) > 0
          ? Number(raw.width) * viewport.scale
          : str.length * fontHeight * 0.5
      const baseline = tx[5]
      const top = baseline - fontHeight * 0.85
      // Split the item into words; each word gets its share of the item's width.
      const wordPattern = /\S+/g
      let match: null | RegExpExecArray
      while ((match = wordPattern.exec(str))) {
        const word = match[0]
        const norm = normalizeTokenText(word)
        if (!norm) continue
        const startRatio = match.index / str.length
        const widthRatio = word.length / str.length
        const style = fonts.get(raw.fontName || '')
        tokens.push({
          bold: style?.bold,
          font: style?.font,
          fontSize: fontHeight,
          h: fontHeight * 1.1,
          italic: style?.italic,
          line: -1,
          norm,
          page: pageNumber,
          text: word,
          w: Math.max(1, itemWidth * widthRatio),
          x: tx[4] + itemWidth * startRatio,
          y: top,
        })
      }
    }

    pages.push({
      hasText: tokens.length > before,
      height: viewport.height,
      page: pageNumber,
      tokenCount: tokens.length - before,
      width: viewport.width,
    })
    page.cleanup()
    options.onProgress?.(pageNumber, pdf.numPages)
  }

  const lines = buildLines(tokens)
  return { lines, pages, tokens }
}

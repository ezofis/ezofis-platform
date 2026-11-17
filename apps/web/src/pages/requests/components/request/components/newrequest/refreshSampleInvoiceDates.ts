/**
 * Quick Try sample invoices are static PDFs with fixed dates, so after a few
 * days every ticket made from them shows "Overdue". On each click this finds
 * the dates printed on the sample, covers them, and writes current dates in
 * the same spot and format:
 *   - a date labelled "Due" becomes today + 30 days
 *   - every other full date moves by the same number of days, so the latest
 *     one (the invoice date) becomes today - 2 days
 *
 * The page is re-drawn as an image so the old dates are really gone (a white
 * box over text would leave the old date in the text layer for extraction).
 * Returns null when nothing could be changed (e.g. the handwritten scan has
 * no text), so the caller sends the original file.
 */

const PDF_WORKER_URL = new URL(
  'pdfjs-dist/build/pdf.worker.min.js',
  import.meta.url,
).toString()

const RENDER_SCALE = 3
const INVOICE_DATE_OFFSET_DAYS = -2
const DUE_DATE_OFFSET_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
]
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]
const MONTH_RE =
  'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'

/** A PO date sits this many days before the new invoice date. */
const PO_BEFORE_INVOICE_DAYS = 30

const DUE_LABEL_RE = /\bdue\b/i
const PO_DATE_LABEL_RE =
  /\bdate\s+ordered\b|\bordered\s+on\b|\b(?:p\.?\s?o\.?|purchase\s+order|order)\s*(?:#|no\.?)?\s*date\b/i
const NOT_DUE_DATE_RE = /overdue|past\s+due|(?:total|amount|balance)\s+due/i

type FoundDate = {
  /** Formats a new date the same way the original was written. */
  format: (d: Date) => string
  index: number
  isDue: boolean
  /** PO / order date: always set a fixed gap before the new invoice date. */
  isPo: boolean
  itemIndex: number
  text: string
  value: Date
}

type TextItem = {
  fontName?: string
  str: string
  transform: number[]
  width: number
}

const pad2 = (n: number) => String(n).padStart(2, '0')

const utcDay = (y: number, m: number, d: number) => {
  const date = new Date(Date.UTC(y, m, d, 12))
  return date.getUTCFullYear() === y &&
    date.getUTCMonth() === m &&
    date.getUTCDate() === d
    ? date
    : null
}

const todayPlus = (days: number) => {
  const now = new Date()
  return new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + days, 12),
  )
}

const monthIndex = (token: string) =>
  MONTHS.indexOf(token.slice(0, 3).toLowerCase())

/** Writes a month name in the same style as the original token. */
const formatMonth = (original: string, m: number) => {
  const full = MONTH_NAMES[m]
  const short = full.slice(0, 3)
  const word = original.replace(/\./g, '').length > 3 ? full : short
  const styled =
    original === original.toUpperCase()
      ? word.toUpperCase()
      : original === original.toLowerCase()
        ? word.toLowerCase()
        : word
  return original.endsWith('.') && word === short ? `${styled}.` : styled
}

const formatYear = (original: string, y: number) =>
  original.length === 2 ? pad2(y % 100) : String(y)

const formatDayNum = (original: string, d: number) =>
  original.length === 2 ? pad2(d) : String(d)

/** Finds full dates (with a year) in one text item. */
const findDatesInText = (text: string) => {
  const found: Omit<FoundDate, 'isDue' | 'isPo' | 'itemIndex'>[] = []
  const taken: [number, number][] = []
  const overlaps = (start: number, end: number) =>
    taken.some(([s, e]) => start < e && end > s)
  const add = (
    match: RegExpExecArray,
    value: Date | null,
    format: (d: Date) => string,
  ) => {
    if (!value) return
    const end = match.index + match[0].length
    if (overlaps(match.index, end)) return
    taken.push([match.index, end])
    found.push({ format, index: match.index, text: match[0], value })
  }

  // 2026-11-18
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    add(
      m,
      utcDay(Number(m[1]), Number(m[2]) - 1, Number(m[3])),
      (d) =>
        `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
    )
  }

  // 10/18/26 or 10/18/2026 (month first)
  for (const m of text.matchAll(
    /\b(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})\b/g,
  )) {
    const [, mo, sep, day, yr] = m
    const year = yr.length === 2 ? 2000 + Number(yr) : Number(yr)
    add(
      m,
      utcDay(year, Number(mo) - 1, Number(day)),
      (d) =>
        `${formatDayNum(mo, d.getUTCMonth() + 1)}${sep}${formatDayNum(day, d.getUTCDate())}${sep}${formatYear(yr, d.getUTCFullYear())}`,
    )
  }

  // 28-Oct-2026 / 28 Oct 2026
  for (const m of text.matchAll(
    new RegExp(`\\b(\\d{1,2})([- ])(${MONTH_RE})\\.?([- ,]+)(\\d{4})\\b`, 'gi'),
  )) {
    const [, day, sep1, mon, sep2, yr] = m
    add(
      m,
      utcDay(Number(yr), monthIndex(mon), Number(day)),
      (d) =>
        `${formatDayNum(day, d.getUTCDate())}${sep1}${formatMonth(mon, d.getUTCMonth())}${sep2}${d.getUTCFullYear()}`,
    )
  }

  // Oct 19 2026 / October 19, 2026
  for (const m of text.matchAll(
    new RegExp(
      `\\b(${MONTH_RE})(\\.?\\s+)(\\d{1,2})(st|nd|rd|th)?(,?\\s+)(\\d{4})\\b`,
      'gi',
    ),
  )) {
    const [, mon, sep1, day, suffix = '', sep2, yr] = m
    add(
      m,
      utcDay(Number(yr), monthIndex(mon), Number(day)),
      (d) => {
        const dd = d.getUTCDate()
        const sfx = suffix
          ? dd % 10 === 1 && dd !== 11
            ? 'st'
            : dd % 10 === 2 && dd !== 12
              ? 'nd'
              : dd % 10 === 3 && dd !== 13
                ? 'rd'
                : 'th'
          : ''
        return `${formatMonth(mon, d.getUTCMonth())}${sep1}${formatDayNum(day, dd)}${sfx}${sep2}${d.getUTCFullYear()}`
      },
    )
  }

  return found
}

const isDueLabel = (text: string) =>
  DUE_LABEL_RE.test(text) && !NOT_DUE_DATE_RE.test(text)

const isPoLabel = (text: string) => PO_DATE_LABEL_RE.test(text)

/**
 * pdf.js often splits one printed phrase into several pieces ("June", " ",
 * "30", " ", "2026" or "DATE", " ", "ORDERED"). Join pieces that sit next to
 * each other on the same line so dates and labels are read whole. A wide
 * blank piece is a column gap and keeps columns apart.
 */
const mergeLineItems = (raw: TextItem[]): TextItem[] => {
  const merged: TextItem[] = []
  let current: TextItem | null = null
  const fontSize = (it: TextItem) =>
    Math.hypot(it.transform[2] || 0, it.transform[3] || 0) || 10

  for (const item of raw) {
    const blank = !item.str.trim()
    const size = fontSize(item)
    if (blank && item.width > size * 1.2) {
      // Column gap: close the current phrase.
      if (current) merged.push(current)
      current = null
      continue
    }
    if (current) {
      const sameLine = Math.abs(current.transform[5] - item.transform[5]) < 1.5
      const gap = item.transform[4] - (current.transform[4] + current.width)
      if (sameLine && gap > -1 && gap < size * 0.6) {
        const prev: TextItem = current
        current = {
          ...prev,
          str: prev.str + item.str,
          width: item.transform[4] + item.width - prev.transform[4],
        }
        continue
      }
      merged.push(current)
    }
    current = blank && !item.str ? null : { ...item }
  }
  if (current) merged.push(current)
  return merged.filter((it) => it.str.trim())
}

/** Labels around a date: text before it, left of it, and above it. */
const labelsAround = (
  items: TextItem[],
  itemIndex: number,
  charIndex: number,
) => {
  const item = items[itemIndex]
  const [x, y] = [item.transform[4], item.transform[5]]
  const right = x + item.width
  let leftLabel: TextItem | null = null
  let aboveLabel: TextItem | null = null

  items.forEach((other, i) => {
    if (i === itemIndex || !other.str.trim()) return
    const [ox, oy] = [other.transform[4], other.transform[5]]
    const oRight = ox + other.width
    // Same line, to the left and close.
    if (Math.abs(oy - y) < 3 && oRight <= x + 1 && x - oRight < 120) {
      if (!leftLabel || ox > leftLabel.transform[4]) leftLabel = other
    }
    // Directly above (a column header), overlapping horizontally.
    if (oy > y + 1 && oy - y < 40 && ox < right + 20 && oRight > x - 20) {
      if (!aboveLabel || oy < aboveLabel.transform[5]) aboveLabel = other
    }
  })

  const label = (l: TextItem | null) => (l ? l.str : '')
  return [item.str.slice(0, charIndex), label(leftLabel), label(aboveLabel)]
}

/** Due date when "Due" sits before, left of or above it; PO date likewise. */
const classifyDate = (
  items: TextItem[],
  itemIndex: number,
  charIndex: number,
) => {
  const labels = labelsAround(items, itemIndex, charIndex)
  const isDue = labels.some(isDueLabel)
  const isPo = !isDue && labels.some(isPoLabel)
  return { isDue, isPo }
}

export const refreshSampleInvoiceDates = async (
  data: ArrayBuffer,
  fileName: string,
): Promise<File | null> => {
  try {
    const [pdfjs, { default: JsPdf }] = await Promise.all([
      import('pdfjs-dist'),
      import('jspdf'),
    ])
    if (pdfjs.GlobalWorkerOptions) {
      pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL
    }
    const Util = (pdfjs as any).Util

    const pdf = await pdfjs.getDocument({ data: new Uint8Array(data) })
      .promise

    // 1) Find every full date on every page.
    const pages: {
      dates: FoundDate[]
      items: TextItem[]
      styles: Record<string, { fontFamily?: string }>
    }[] = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const items = mergeLineItems(
        (content.items as any[]).filter(
          (it): it is TextItem =>
            typeof it?.str === 'string' && Array.isArray(it.transform),
        ),
      )
      const dates: FoundDate[] = []
      items.forEach((item, itemIndex) => {
        for (const date of findDatesInText(item.str)) {
          dates.push({
            ...date,
            ...classifyDate(items, itemIndex, date.index),
            itemIndex,
          })
        }
      })
      pages.push({ dates, items, styles: (content as any).styles || {} })
    }

    const allDates = pages.flatMap((p) => p.dates)
    if (!allDates.length) return null

    // 2) Work out how far to move the dates.
    // The invoice date is the latest date that is neither due nor PO date.
    const otherDates = allDates.filter((d) => !d.isDue && !d.isPo)
    const anchor = otherDates.length
      ? otherDates.reduce((a, b) => (b.value > a.value ? b : a))
      : allDates.reduce((a, b) => (b.value > a.value ? b : a))
    const anchorTarget = otherDates.length
      ? todayPlus(INVOICE_DATE_OFFSET_DAYS)
      : todayPlus(DUE_DATE_OFFSET_DAYS)
    const shiftMs = anchorTarget.getTime() - anchor.value.getTime()
    const dueDate = todayPlus(DUE_DATE_OFFSET_DAYS)
    const poDate = todayPlus(INVOICE_DATE_OFFSET_DAYS - PO_BEFORE_INVOICE_DAYS)
    const newValue = (d: FoundDate) =>
      d.isDue
        ? dueDate
        : d.isPo
          ? poDate
          : new Date(d.value.getTime() + shiftMs)

    if (
      Math.abs(shiftMs) < DAY_MS &&
      allDates.every((d) => !d.isDue && !d.isPo)
    ) {
      return null
    }

    // 3) Re-draw each page with the new dates.
    let doc: InstanceType<typeof JsPdf> | null = null
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      const { dates, items, styles } = pages[pageNumber - 1]
      const baseViewport = page.getViewport({ scale: 1 })
      const viewport = page.getViewport({ scale: RENDER_SCALE })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null

      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: ctx, viewport } as any).promise

      for (const date of dates) {
        const item = items[date.itemIndex]
        const tx = Util.transform(viewport.transform, item.transform)
        const fontPx = Math.max(6, Math.hypot(tx[2] || 0, tx[3] || 0))
        const family =
          (item.fontName && styles[item.fontName]?.fontFamily) ||
          'Helvetica, Arial, sans-serif'
        const bold = /bold|black|heavy/i.test(item.fontName || '')
        ctx.font = `${bold ? 'bold ' : ''}${fontPx}px ${family}`

        // Place the date inside its text line by measured width, scaled to
        // the real printed width, so text before it ("Due: ") is kept intact.
        const measuredLine = Math.max(1, ctx.measureText(item.str).width)
        const itemWidthPx =
          Number(item.width) > 0
            ? Number(item.width) * RENDER_SCALE
            : measuredLine
        const scale = itemWidthPx / measuredLine
        const prefix = item.str.slice(0, date.index)
        // Browser fonts measure a trailing space slightly narrower than the
        // PDF font, so nudge right to keep the gap after "Due:".
        const gapNudge = /\s$/.test(prefix) ? fontPx * 0.18 : 0
        const left = tx[4] + ctx.measureText(prefix).width * scale
        const oldWidth = ctx.measureText(date.text).width * scale
        const baseline = tx[5]
        const top = baseline - fontPx * 0.95
        const height = fontPx * 1.25
        // Cover a little extra so no edge of the old date is left behind.
        const padLeft = prefix ? 1 : 2
        const padRight = fontPx * 0.2

        // Match the background just left of the old date (white or a shaded cell).
        const sx = Math.max(0, Math.floor(left - padLeft - 2))
        const sy = Math.max(0, Math.floor(baseline - fontPx * 0.4))
        const [r, g, b] = ctx.getImageData(sx, sy, 1, 1).data
        const background = `rgb(${r}, ${g}, ${b})`
        const isDarkBackground = r * 0.299 + g * 0.587 + b * 0.114 < 110

        const newText = date.format(newValue(date))
        const newWidth = ctx.measureText(newText).width

        ctx.fillStyle = background
        ctx.fillRect(
          left - padLeft,
          top,
          Math.max(oldWidth, newWidth + gapNudge) + padLeft + padRight,
          height,
        )
        ctx.fillStyle = isDarkBackground ? '#ffffff' : '#111111'
        ctx.textBaseline = 'alphabetic'
        ctx.fillText(newText, left + gapNudge, baseline)
      }

      const orientation =
        baseViewport.width > baseViewport.height ? 'landscape' : 'portrait'
      if (!doc) {
        doc = new JsPdf({
          format: [baseViewport.width, baseViewport.height],
          orientation,
          unit: 'pt',
        })
      } else {
        doc.addPage([baseViewport.width, baseViewport.height], orientation)
      }
      doc.addImage(
        canvas.toDataURL('image/jpeg', 0.95),
        'JPEG',
        0,
        0,
        baseViewport.width,
        baseViewport.height,
      )
    }

    if (!doc) return null
    const blob = doc.output('blob') as Blob
    return new File([blob], fileName, { type: 'application/pdf' })
  } catch (error) {
    console.warn('Could not refresh sample invoice dates', error)
    return null
  }
}

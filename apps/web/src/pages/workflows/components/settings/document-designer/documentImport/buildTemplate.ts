/**
 * Turns what was read from an uploaded document (text runs, boxes, rules,
 * images, tables — all in millimetres, top-left origin) into designer
 * elements the PDF renderer can draw. Pure, so it is unit tested.
 */
import {
  createElement,
  type DocTemplate,
  type FontFamily,
  joinFontName,
  lineHeightForRow,
  PT_TO_MM,
  setPageSize,
  type TemplateElement,
} from '../designerModel'

export interface ImportLabels {
  box: string
  image: string
  line: string
  table: string
  text: string
}

export interface RawCellStyle {
  bold: boolean
  color: string
  family: FontFamily
  fontSize: number
  alignment?: 'center' | 'left' | 'right'
  background?: string
  lineHeight?: number
}

export interface RawImage {
  height: number
  src: string
  width: number
  x: number
  y: number
}

export interface RawPage {
  height: number
  images: RawImage[]
  rects: RawRect[]
  segments: RawSegment[]
  texts: RawText[]
  width: number
  tables?: RawTable[]
}

export interface RawRect {
  height: number
  width: number
  x: number
  y: number
  fill?: string
  stroke?: string
  /** Points. */
  strokeWidth?: number
}

/** A horizontal or vertical rule. */
export interface RawSegment {
  color: string
  /** Thickness in points. */
  width: number
  x1: number
  x2: number
  y1: number
  y2: number
}

export interface RawTable {
  bodyStyle: RawCellStyle
  borderColor: string
  /** Points. */
  borderWidth: number
  /** Column widths, percent of the table width. */
  columns: number[]
  head: string[]
  headStyle: RawCellStyle
  rows: string[][]
  width: number
  x: number
  y: number
  alternateBackground?: string
}

export interface RawText {
  /** Baseline (mm from the top of the page). */
  baseline: number
  bold: boolean
  color: string
  family: FontFamily
  /** Points. */
  fontSize: number
  italic: boolean
  text: string
  /** Width of the drawn text (mm). */
  width: number
  x: number
  alignment?: 'center' | 'left' | 'right'
  /** Box height for wrapped (multi-line) text; single lines leave it out. */
  boxHeight?: number
  lineHeight?: number
  /** Top of a wrapped text box (mm); used with `boxHeight`. */
  top?: number
}

const EPS = 0.4
const round = (n: number) => Number(n.toFixed(2))
const ptToMm = (pt: number) => pt * PT_TO_MM

export const isHorizontal = (s: RawSegment) => Math.abs(s.y1 - s.y2) < EPS
export const isVertical = (s: RawSegment) => Math.abs(s.x1 - s.x2) < EPS

export const normalizeHex = (
  value: string | undefined,
  fallback = '#000000',
) => {
  const v = String(value || '').trim()
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toUpperCase()
  if (/^#[0-9a-f]{3}$/i.test(v)) {
    return `#${v
      .slice(1)
      .split('')
      .map((c) => c + c)
      .join('')}`.toUpperCase()
  }
  return fallback
}

export const rgbToHex = (r: number, g: number, b: number) =>
  `#${[r, g, b]
    .map((n) =>
      Math.max(0, Math.min(255, Math.round(n)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase()

const isWhite = (hex: string | undefined) => {
  const v = normalizeHex(hex, '')
  if (!v) return false
  const n = parseInt(v.slice(1), 16)
  return ((n >> 16) & 255) > 245 && ((n >> 8) & 255) > 245 && (n & 255) > 245
}

/** Font family from a font name as stored in a PDF or Word file. */
export const familyFromFontName = (name: string): FontFamily => {
  const n = name.toLowerCase()
  if (/courier|mono|consol|menlo|lucida console/.test(n)) return 'Courier'
  if (
    /times|serif|georgia|garamond|cambria|book|palatino|minion|baskerville/.test(
      n,
    ) &&
    !/sans/.test(n)
  )
    return 'Times'
  return 'Helvetica'
}

// --- segments ------------------------------------------------------------

/** Joins touching pieces of the same rule (tables are often drawn per cell). */
export const mergeSegments = (segments: RawSegment[]): RawSegment[] => {
  const out: RawSegment[] = []
  const horizontal = segments
    .filter(isHorizontal)
    .map((s) => ({
      ...s,
      x1: Math.min(s.x1, s.x2),
      x2: Math.max(s.x1, s.x2),
      y2: s.y1,
    }))
    .sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)
  for (const s of horizontal) {
    const last = out.find(
      (o) =>
        isHorizontal(o) &&
        Math.abs(o.y1 - s.y1) < EPS &&
        o.color === s.color &&
        s.x1 <= o.x2 + 0.6 &&
        s.x2 >= o.x1 - 0.6,
    )
    if (last) {
      last.x1 = Math.min(last.x1, s.x1)
      last.x2 = Math.max(last.x2, s.x2)
      last.width = Math.max(last.width, s.width)
    } else out.push({ ...s })
  }
  const vertical = segments
    .filter((s) => !isHorizontal(s) && isVertical(s))
    .map((s) => ({
      ...s,
      x2: s.x1,
      y1: Math.min(s.y1, s.y2),
      y2: Math.max(s.y1, s.y2),
    }))
    .sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1)
  const verticalOut: RawSegment[] = []
  for (const s of vertical) {
    const last = verticalOut.find(
      (o) =>
        Math.abs(o.x1 - s.x1) < EPS &&
        o.color === s.color &&
        s.y1 <= o.y2 + 0.6 &&
        s.y2 >= o.y1 - 0.6,
    )
    if (last) {
      last.y1 = Math.min(last.y1, s.y1)
      last.y2 = Math.max(last.y2, s.y2)
      last.width = Math.max(last.width, s.width)
    } else verticalOut.push({ ...s })
  }
  return [...out, ...verticalOut]
}

/** Thin filled boxes are really rules; stroked boxes also give their edges. */
const shapesToSegments = (rects: RawRect[]) => {
  const segments: RawSegment[] = []
  const boxes: RawRect[] = []
  for (const r of rects) {
    const thin = Math.min(r.width, r.height)
    const long = Math.max(r.width, r.height)
    if (r.fill && !r.stroke && thin < 1.0 && long >= 2) {
      const color = normalizeHex(r.fill)
      const width = Math.max(0.3, thin / PT_TO_MM)
      if (r.width >= r.height) {
        const y = r.y + r.height / 2
        segments.push({
          color,
          width,
          x1: r.x,
          x2: r.x + r.width,
          y1: y,
          y2: y,
        })
      } else {
        const x = r.x + r.width / 2
        segments.push({
          color,
          width,
          x1: x,
          x2: x,
          y1: r.y,
          y2: r.y + r.height,
        })
      }
      continue
    }
    boxes.push(r)
  }
  return { boxes, segments }
}

const boxEdges = (r: RawRect): RawSegment[] => {
  if (!r.stroke) return []
  const color = normalizeHex(r.stroke)
  const width = r.strokeWidth || 0.5
  const { x, y } = r
  const x2 = x + r.width
  const y2 = y + r.height
  return [
    { color, width, x1: x, x2, y1: y, y2: y },
    { color, width, x1: x, x2, y1: y2, y2 },
    { color, width, x1: x, x2: x, y1: y, y2 },
    { color, width, x1: x2, x2, y1: y, y2 },
  ]
}

// --- tables ----------------------------------------------------------------

const cluster = (values: number[], tolerance: number) => {
  const sorted = [...values].sort((a, b) => a - b)
  const groups: number[][] = []
  for (const v of sorted) {
    const g = groups[groups.length - 1]
    if (g && v - g[g.length - 1] <= tolerance) g.push(v)
    else groups.push([v])
  }
  return groups.map((g) => g.reduce((s, n) => s + n, 0) / g.length)
}

const median = (values: number[], fallback = 0) => {
  if (!values.length) return fallback
  const s = [...values].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

const mostCommon = <T>(values: T[], fallback: T): T => {
  const counts = new Map<T, number>()
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1)
  let best = fallback
  let n = 0
  for (const [v, c] of counts) {
    if (c > n) {
      best = v
      n = c
    }
  }
  return best
}

/** Style shared by most of the text in a set of runs (weighted by length). */
const dominantStyle = (
  texts: RawText[],
  fallback: RawCellStyle,
): RawCellStyle => {
  if (!texts.length) return fallback
  const weights = new Map<string, { n: number; style: RawCellStyle }>()
  for (const t of texts) {
    const style: RawCellStyle = {
      bold: t.bold,
      color: t.color,
      family: t.family,
      fontSize: Number(t.fontSize.toFixed(1)),
    }
    const key = JSON.stringify(style)
    const entry = weights.get(key) || { n: 0, style }
    entry.n += t.text.length
    weights.set(key, entry)
  }
  return [...weights.values()].sort((a, b) => b.n - a.n)[0].style
}

const joinCellText = (texts: RawText[]) => {
  const sorted = [...texts].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const lines: RawText[][] = []
  for (const t of sorted) {
    const line = lines[lines.length - 1]
    if (
      line &&
      Math.abs(line[0].baseline - t.baseline) < ptToMm(t.fontSize) * 0.4
    )
      line.push(t)
    else lines.push([t])
  }
  return lines
    .map((line) =>
      line
        .sort((a, b) => a.x - b.x)
        .map((t) => t.text.trim())
        .join(' '),
    )
    .join('\n')
}

const percentages = (widths: number[]) => {
  const total = widths.reduce((s, w) => s + w, 0) || 1
  const pct = widths.map((w) => Number(((w / total) * 100).toFixed(1)))
  const rest = pct.slice(0, -1).reduce((s, n) => s + n, 0)
  pct[pct.length - 1] = Number((100 - rest).toFixed(1))
  return pct
}

const textBox = (t: RawText) => {
  const size = ptToMm(t.fontSize)
  return {
    bottom: t.baseline + size * 0.25,
    cx: t.x + t.width / 2,
    cy: t.baseline - size * 0.35,
    top: t.baseline - size * 0.9,
  }
}

interface TableResult {
  table: RawTable
  usedRects: Set<RawRect>
  usedSegments: Set<RawSegment>
  usedTexts: Set<RawText>
}

/**
 * Finds ruled grids (at least 2 rows and 2 columns, lines on both axes) and
 * reads them as tables, with the text in each cell. The first row becomes
 * the header.
 */
export const detectTables = (
  segments: RawSegment[],
  texts: RawText[],
  rects: RawRect[],
): TableResult[] => {
  const H = segments.filter((s) => isHorizontal(s) && s.x2 - s.x1 >= 3)
  const V = segments.filter(
    (s) => !isHorizontal(s) && isVertical(s) && s.y2 - s.y1 >= 2,
  )
  const all = [...H, ...V]
  const parent = all.map((_, i) => i)
  const find = (i: number): number =>
    parent[i] === i ? i : (parent[i] = find(parent[i]))
  const tol = 0.9
  H.forEach((h, i) => {
    V.forEach((v, j) => {
      if (
        v.x1 >= h.x1 - tol &&
        v.x1 <= h.x2 + tol &&
        h.y1 >= v.y1 - tol &&
        h.y1 <= v.y2 + tol
      ) {
        parent[find(i)] = find(H.length + j)
      }
    })
  })
  const groups = new Map<number, RawSegment[]>()
  all.forEach((s, i) => {
    const root = find(i)
    groups.set(root, [...(groups.get(root) || []), s])
  })

  const results: TableResult[] = []
  for (const group of groups.values()) {
    const gh = group.filter(isHorizontal)
    const gv = group.filter((s) => !isHorizontal(s))
    if (gh.length < 3 || gv.length < 3) continue
    const x0 = Math.min(...gh.map((s) => s.x1))
    const x1 = Math.max(...gh.map((s) => s.x2))
    let ys = cluster(
      gh.map((s) => s.y1),
      0.8,
    )
    ys = ys.filter((y) => {
      const covered = gh
        .filter((s) => Math.abs(s.y1 - y) < 0.8)
        .reduce((sum, s) => sum + (s.x2 - s.x1), 0)
      return covered >= (x1 - x0) * 0.4
    })
    if (ys.length < 3) continue
    const y0 = ys[0]
    const y1 = ys[ys.length - 1]
    const minRow = Math.min(...ys.slice(1).map((y, i) => y - ys[i]))
    let xs = cluster(
      gv.map((s) => s.x1),
      0.8,
    )
    xs = xs.filter((x) => {
      const covered = gv
        .filter((s) => Math.abs(s.x1 - x) < 0.8)
        .reduce((sum, s) => sum + Math.min(s.y2, y1) - Math.max(s.y1, y0), 0)
      return covered >= minRow * 0.7
    })
    if (Math.abs(xs[0] - x0) > 1.5) xs.unshift(x0)
    if (Math.abs(xs[xs.length - 1] - x1) > 1.5) xs.push(x1)
    if (xs.length < 3) continue

    const rowCount = ys.length - 1
    const colCount = xs.length - 1
    const cells: RawText[][][] = Array.from({ length: rowCount }, () =>
      Array.from({ length: colCount }, () => []),
    )
    const usedTexts = new Set<RawText>()
    for (const t of texts) {
      const { cx, cy } = textBox(t)
      if (cx < x0 || cx > x1 || cy < y0 || cy > y1) continue
      const r = ys.findIndex(
        (y, i) => i < rowCount && cy >= y && cy < ys[i + 1],
      )
      const c = xs.findIndex(
        (x, i) => i < colCount && cx >= x && cx < xs[i + 1],
      )
      if (r < 0 || c < 0) continue
      cells[r][c].push(t)
      usedTexts.add(t)
    }
    const text = cells.map((row) => row.map(joinCellText))

    const usedRects = new Set<RawRect>()
    const rowFill: (string | undefined)[] = Array(rowCount).fill(undefined)
    for (const r of rects) {
      if (
        r.x < x0 - 0.8 ||
        r.y < y0 - 0.8 ||
        r.x + r.width > x1 + 0.8 ||
        r.y + r.height > y1 + 0.8
      )
        continue
      usedRects.add(r)
      if (!r.fill) continue
      const cy = r.y + r.height / 2
      const row = ys.findIndex(
        (y, i) => i < rowCount && cy >= y && cy < ys[i + 1],
      )
      if (row >= 0 && r.width >= (x1 - x0) * 0.3 && !rowFill[row])
        rowFill[row] = normalizeHex(r.fill)
    }

    const headTexts = cells[0].flat()
    const bodyTexts = cells.slice(1).flat(2)
    const fallback: RawCellStyle = {
      bold: false,
      color: '#000000',
      family: 'Helvetica',
      fontSize: 9,
    }
    const headStyle = dominantStyle(headTexts, { ...fallback, bold: true })
    const bodyStyle = dominantStyle(
      bodyTexts,
      headStyle.bold ? fallback : headStyle,
    )
    const heights = ys.slice(1).map((y, i) => y - ys[i])
    const singleLineBody = heights
      .slice(1)
      .filter((_, i) => !text[i + 1].some((cell) => cell.includes('\n')))
    headStyle.background = rowFill[0] || '#FFFFFF'
    headStyle.lineHeight = lineHeightForRow(heights[0], headStyle.fontSize)
    bodyStyle.background = rowFill[1] || '#FFFFFF'
    bodyStyle.lineHeight = lineHeightForRow(
      median(singleLineBody.length ? singleLineBody : heights.slice(1), 7),
      bodyStyle.fontSize,
    )
    const alternate =
      rowCount > 3 && rowFill[2] && rowFill[2] !== bodyStyle.background
        ? rowFill[2]
        : undefined

    results.push({
      table: {
        alternateBackground: alternate,
        bodyStyle,
        borderColor: mostCommon(
          group.map((s) => s.color),
          '#000000',
        ),
        borderWidth: Number(
          median(
            group.map((s) => s.width),
            0.5,
          ).toFixed(2),
        ),
        columns: percentages(xs.slice(1).map((x, i) => x - xs[i])),
        head: text[0],
        headStyle,
        rows: text.slice(1),
        width: x1 - x0,
        x: x0,
        y: y0,
      },
      usedRects,
      usedSegments: new Set(group),
      usedTexts,
    })
  }
  return results
}

// --- text lines ------------------------------------------------------------

const sameStyle = (a: RawText, b: RawText) =>
  a.family === b.family &&
  a.bold === b.bold &&
  a.italic === b.italic &&
  a.color === b.color &&
  Math.abs(a.fontSize - b.fontSize) <= 0.6

/** Joins runs on the same baseline with the same style into one line. */
export const mergeRuns = (runs: RawText[]): RawText[] => {
  const sorted = runs
    .filter((r) => r.text.trim())
    .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const lines: RawText[] = []
  for (const run of sorted) {
    const em = ptToMm(run.fontSize)
    const prev = [...lines]
      .reverse()
      .find(
        (l) =>
          !l.boxHeight &&
          !run.boxHeight &&
          Math.abs(l.baseline - run.baseline) <= em * 0.3 &&
          sameStyle(l, run) &&
          run.x - (l.x + l.width) <= em * 1.0 &&
          run.x - (l.x + l.width) >= -em * 0.5,
      )
    if (!prev) {
      lines.push({ ...run })
      continue
    }
    const gap = run.x - (prev.x + prev.width)
    const needsSpace =
      gap > em * 0.15 && !/\s$/.test(prev.text) && !/^\s/.test(run.text)
    prev.text = `${prev.text}${needsSpace ? ' ' : ''}${run.text}`
    prev.width = Math.max(prev.x + prev.width, run.x + run.width) - prev.x
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+$/, '') }))
}

// --- elements ----------------------------------------------------------------

const snippet = (text: string, fallback: string) => {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return fallback
  return clean.length > 28 ? `${clean.slice(0, 26).trim()}…` : clean
}

export const tableElement = (
  t: RawTable,
  page: TemplateElement[],
  label: string,
): TemplateElement => {
  const base = createElement('table', { x: t.x, y: t.y }, page, label)
  const style = (s: RawCellStyle, background: string) => ({
    alignment: s.alignment || 'left',
    backgroundColor: background,
    fontColor: s.color,
    fontName: joinFontName(s.family, s.bold, false),
    fontSize: s.fontSize,
    lineHeight: s.lineHeight ?? 1.15,
    textColor: s.color,
  })
  const count = t.head.length
  return {
    ...base,
    bodyStyles: {
      ...style(t.bodyStyle, t.bodyStyle.background || '#FFFFFF'),
      ...(t.alternateBackground
        ? { alternateBackgroundColor: t.alternateBackground }
        : {}),
    },
    columns: Array.from({ length: count }, (_, i) => `Column${i + 1}`),
    content: JSON.stringify(t.rows),
    head: t.head,
    headStyles: style(t.headStyle, t.headStyle.background || '#FFFFFF'),
    headWidthPercentages: t.columns,
    showHead: true,
    tableStyles: { borderColor: t.borderColor, borderWidth: t.borderWidth },
    width: round(t.width),
  }
}

/** Every element for one page, back to front: boxes, images, tables, rules, text. */
export const buildPageElements = (
  page: RawPage,
  labels: ImportLabels,
): TemplateElement[] => {
  const els: TemplateElement[] = []
  const { boxes, segments: thin } = shapesToSegments(page.rects)
  const segments = mergeSegments([
    ...page.segments.map((s) => ({ ...s, color: normalizeHex(s.color) })),
    ...thin,
    ...boxes.flatMap(boxEdges),
  ])
  const found = detectTables(segments, page.texts, boxes)
  const usedSegments = new Set(found.flatMap((f) => [...f.usedSegments]))
  const usedRects = new Set(found.flatMap((f) => [...f.usedRects]))
  const usedTexts = new Set(found.flatMap((f) => [...f.usedTexts]))
  const pageArea = page.width * page.height

  // Boxes and coloured bands (the biggest first, so smaller ones sit on top).
  const keptBoxes = boxes
    .filter((r) => !usedRects.has(r))
    .filter((r) => r.fill || r.stroke)
    .filter(
      (r) =>
        !(
          r.fill &&
          !r.stroke &&
          isWhite(r.fill) &&
          r.width * r.height > pageArea * 0.4
        ),
    )
    .sort((a, b) => b.width * b.height - a.width * a.height)
  for (const r of keptBoxes) {
    const key = [r.x, r.y, r.width, r.height].map((n) => n.toFixed(1)).join()
    const twin = els.find((el) => el._key === key)
    if (twin) {
      if (r.fill && !twin.backgroundColor)
        twin.backgroundColor = normalizeHex(r.fill)
      if (r.stroke && !twin.borderColor) {
        twin.borderColor = normalizeHex(r.stroke)
        twin.borderWidth = r.strokeWidth || 0.5
      }
      continue
    }
    const el = createElement('rectangle', { x: r.x, y: r.y }, els, labels.box)
    delete el.backgroundColor
    if (r.fill) el.backgroundColor = normalizeHex(r.fill)
    if (r.stroke) {
      el.borderColor = normalizeHex(r.stroke)
      el.borderWidth = Number((r.strokeWidth || 0.5).toFixed(2))
    }
    el.width = round(r.width)
    el.height = round(r.height)
    el._key = key
    els.push(el)
  }
  // Box edges that were not part of a table are drawn by the box itself.
  const boxEdgeKeys = new Set(keptBoxes.flatMap(boxEdges).map((s) => segKey(s)))

  for (const img of page.images) {
    const el = createElement('image', { x: img.x, y: img.y }, els, labels.image)
    el.content = img.src
    el.width = round(img.width)
    el.height = round(img.height)
    els.push(el)
  }

  for (const f of found) els.push(tableElement(f.table, els, labels.table))
  for (const t of page.tables || [])
    els.push(tableElement(t, els, labels.table))

  for (const s of segments) {
    if (usedSegments.has(s) || boxEdgeKeys.has(segKey(s))) continue
    if (insideAnyBox(s, keptBoxes)) continue
    const thick = ptToMm(s.width)
    if (isHorizontal(s)) {
      const height = round(Math.max(1, thick + 0.4))
      const el = createElement(
        'line',
        { x: s.x1, y: s.y1 - height / 2 },
        els,
        labels.line,
      )
      el.color = s.color
      el.lineWidth = Number(Math.max(0.5, s.width).toFixed(2))
      el.width = round(s.x2 - s.x1)
      el.height = height
      el.position = { x: round(s.x1), y: round(s.y1 - height / 2) }
      els.push(el)
    } else {
      const width = Math.max(0.2, thick)
      const el = createElement(
        'rectangle',
        { x: s.x1 - width / 2, y: s.y1 },
        els,
        labels.line,
      )
      el.backgroundColor = s.color
      el.width = round(width)
      el.height = round(s.y2 - s.y1)
      el.position = { x: round(s.x1 - width / 2), y: round(s.y1) }
      els.push(el)
    }
  }

  const lines = mergeRuns(page.texts.filter((t) => !usedTexts.has(t)))
  for (const t of lines) {
    const em = ptToMm(t.fontSize)
    const multi = !!t.boxHeight
    const top = multi ? (t.top ?? t.baseline) : t.baseline - em * 0.9
    const el = createElement(
      'text',
      { x: t.x, y: top },
      els,
      snippet(t.text, labels.text),
    )
    el.content = t.text
    el.fontColor = normalizeHex(t.color)
    el.fontName = joinFontName(t.family, t.bold, t.italic)
    el.fontSize = Number(t.fontSize.toFixed(1))
    el.lineHeight = t.lineHeight ?? 1
    el.alignment = t.alignment || 'left'
    el.verticalAlignment = multi ? 'top' : 'middle'
    const slack = multi ? 0 : t.width * 0.06 + 1
    el.width = round(Math.min(Math.max(2, t.width + slack), page.width - t.x))
    el.height = round(multi ? (t.boxHeight as number) : em * 1.2)
    el.position = { x: round(t.x), y: round(Math.max(0, top)) }
    els.push(el)
  }

  for (const el of els) delete el._key
  return els
}

const segKey = (s: RawSegment) =>
  [s.x1, s.y1, s.x2, s.y2].map((n) => n.toFixed(1)).join()

/** Rules that sit exactly on a kept box's border are drawn by that box. */
const insideAnyBox = (s: RawSegment, boxes: RawRect[]) =>
  boxes.some(
    (b) =>
      !!b.stroke &&
      ((isHorizontal(s) &&
        (Math.abs(s.y1 - b.y) < EPS ||
          Math.abs(s.y1 - (b.y + b.height)) < EPS) &&
        s.x1 >= b.x - EPS &&
        s.x2 <= b.x + b.width + EPS) ||
        (isVertical(s) &&
          (Math.abs(s.x1 - b.x) < EPS ||
            Math.abs(s.x1 - (b.x + b.width)) < EPS) &&
          s.y1 >= b.y - EPS &&
          s.y2 <= b.y + b.height + EPS)),
  )

/** The whole template: page size from the first page, one schema per page. */
export const buildTemplate = (
  pages: RawPage[],
  base: DocTemplate,
  labels: ImportLabels,
): DocTemplate => {
  const first = pages[0]
  const sized = setPageSize(base, round(first.width), round(first.height))
  return {
    ...sized,
    basePdf: { ...sized.basePdf, padding: [0, 0, 0, 0] },
    schemas: pages.map((p) => buildPageElements(p, labels)),
  }
}

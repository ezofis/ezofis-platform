/**
 * Reads a Word (.docx) file and lays it out on pages the way Word would,
 * approximately: page size and margins, paragraphs with their fonts,
 * sizes, colours, alignment, spacing, bullets, shading and borders,
 * tables with their column widths and shading, pictures, and the page
 * header and footer on every page.
 */
import {
  cssFontFamily,
  displayHeight,
  joinFontName,
  PT_TO_MM,
} from '../designerModel'
import {
  familyFromFontName,
  normalizeHex,
  type RawCellStyle,
  type RawImage,
  type RawPage,
  type RawRect,
  type RawSegment,
  type RawTable,
  type RawText,
  tableElement,
} from './buildTemplate'
import { loadImageUrl } from './imageUtils'

const TWIP_MM = 25.4 / 1440
const EMU_MM = 25.4 / 914400

type El = Element

const kids = (el: El | null | undefined, name: string): El[] =>
  el ? Array.from(el.children).filter((c) => c.localName === name) : []
const kid = (el: El | null | undefined, name: string): El | null =>
  kids(el, name)[0] || null
const attr = (el: El | null | undefined, name: string): null | string => {
  if (!el) return null
  for (const a of Array.from(el.attributes))
    if (a.localName === name) return a.value
  return null
}
const num = (value: null | string | undefined, fallback = 0) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
const descendants = (el: El, name: string): El[] =>
  Array.from(el.getElementsByTagName('*')).filter((c) => c.localName === name)
const on = (el: El | null) => {
  if (!el) return undefined
  const v = attr(el, 'val')
  return v == null || !['0', 'false', 'off', 'none'].includes(v)
}

interface ParaStyle {
  after: number
  align: 'center' | 'left' | 'right'
  before: number
  firstLine: number
  left: number
  lineMult: number
  numLevel: number
  right: number
  borderBottom?: { color: string; width: number }
  borderTop?: { color: string; width: number }
  numId?: string
  shade?: string
}
interface RunStyle {
  bold: boolean
  caps: boolean
  color: string
  font: string
  italic: boolean
  size: number
}

const DEFAULT_RUN: RunStyle = {
  bold: false,
  caps: false,
  color: '#000000',
  font: 'Calibri',
  italic: false,
  size: 11,
}
const DEFAULT_PARA: ParaStyle = {
  after: 0,
  align: 'left',
  before: 0,
  firstLine: 0,
  left: 0,
  lineMult: 1,
  numLevel: 0,
  right: 0,
}

const applyRunProps = (base: RunStyle, rPr: El | null): RunStyle => {
  if (!rPr) return base
  const next = { ...base }
  const b = on(kid(rPr, 'b'))
  if (b !== undefined) next.bold = b
  const i = on(kid(rPr, 'i'))
  if (i !== undefined) next.italic = i
  const caps = on(kid(rPr, 'caps'))
  if (caps !== undefined) next.caps = caps
  const sz = attr(kid(rPr, 'sz'), 'val')
  if (sz) next.size = num(sz, 22) / 2
  const color = attr(kid(rPr, 'color'), 'val')
  if (color && color !== 'auto') next.color = normalizeHex(`#${color}`)
  const fonts = kid(rPr, 'rFonts')
  const font = attr(fonts, 'ascii') || attr(fonts, 'hAnsi')
  if (font) next.font = font
  else if (attr(fonts, 'asciiTheme')?.startsWith('major'))
    next.font = 'Calibri Light'
  return next
}

const border = (el: El | null) => {
  if (!el || attr(el, 'val') === 'none' || attr(el, 'val') === 'nil')
    return undefined
  const color = attr(el, 'color')
  return {
    color: color && color !== 'auto' ? normalizeHex(`#${color}`) : '#000000',
    width: Math.max(0.5, num(attr(el, 'sz'), 4) / 8),
  }
}

const applyParaProps = (base: ParaStyle, pPr: El | null): ParaStyle => {
  if (!pPr) return base
  const next = { ...base }
  const jc = attr(kid(pPr, 'jc'), 'val')
  if (jc)
    next.align =
      jc === 'center'
        ? 'center'
        : jc === 'right' || jc === 'end'
          ? 'right'
          : 'left'
  const spacing = kid(pPr, 'spacing')
  if (spacing) {
    const before = attr(spacing, 'before')
    const after = attr(spacing, 'after')
    if (before != null) next.before = num(before) / 20
    if (after != null) next.after = num(after) / 20
    const line = attr(spacing, 'line')
    const rule = attr(spacing, 'lineRule')
    if (line && (!rule || rule === 'auto')) next.lineMult = num(line, 240) / 240
  }
  const ind = kid(pPr, 'ind')
  if (ind) {
    const left = attr(ind, 'left') ?? attr(ind, 'start')
    const right = attr(ind, 'right') ?? attr(ind, 'end')
    if (left != null) next.left = num(left) * TWIP_MM
    if (right != null) next.right = num(right) * TWIP_MM
    const first = attr(ind, 'firstLine')
    const hanging = attr(ind, 'hanging')
    if (first != null) next.firstLine = num(first) * TWIP_MM
    if (hanging != null) next.firstLine = -num(hanging) * TWIP_MM
  }
  const numPr = kid(pPr, 'numPr')
  if (numPr) {
    const id = attr(kid(numPr, 'numId'), 'val')
    next.numId = id && id !== '0' ? id : undefined
    next.numLevel = num(attr(kid(numPr, 'ilvl'), 'val'))
  }
  const shd = attr(kid(pPr, 'shd'), 'fill')
  if (shd && shd !== 'auto') next.shade = normalizeHex(`#${shd}`)
  const bdr = kid(pPr, 'pBdr')
  if (bdr) {
    next.borderBottom = border(kid(bdr, 'bottom'))
    next.borderTop = border(kid(bdr, 'top'))
  }
  return next
}

interface Styles {
  para: (id: null | string) => { para: ParaStyle; run: RunStyle }
  run: (id: null | string, base: RunStyle) => RunStyle
  table: (id: null | string) => { borders: El | null; firstRowBold: boolean }
}

const readStyles = (doc: Document | null): Styles => {
  const byId = new Map<string, El>()
  let runDefault = DEFAULT_RUN
  let paraDefault = DEFAULT_PARA
  if (doc) {
    const root = doc.documentElement
    for (const s of kids(root, 'style')) {
      const id = attr(s, 'styleId')
      if (id) byId.set(id, s)
    }
    const defaults = kid(root, 'docDefaults')
    runDefault = applyRunProps(
      DEFAULT_RUN,
      kid(kid(defaults, 'rPrDefault'), 'rPr'),
    )
    paraDefault = applyParaProps(
      DEFAULT_PARA,
      kid(kid(defaults, 'pPrDefault'), 'pPr'),
    )
  }
  const chain = (id: null | string) => {
    const out: El[] = []
    let current = id ? byId.get(id) : undefined
    while (current && out.length < 10) {
      out.unshift(current)
      const parent = attr(kid(current, 'basedOn'), 'val')
      current = parent ? byId.get(parent) : undefined
    }
    return out
  }
  let normal = byId.size
    ? [...byId.values()].find(
        (s) => attr(s, 'default') === '1' && attr(s, 'type') === 'paragraph',
      )
    : undefined
  if (!normal) normal = byId.get('Normal')
  return {
    para: (id) => {
      let para = paraDefault
      let run = runDefault
      const list = chain(id || (normal ? attr(normal, 'styleId') : null))
      for (const s of list) {
        para = applyParaProps(para, kid(s, 'pPr'))
        run = applyRunProps(run, kid(s, 'rPr'))
      }
      return { para, run }
    },
    run: (id, base) => {
      let run = base
      for (const s of chain(id)) run = applyRunProps(run, kid(s, 'rPr'))
      return run
    },
    table: (id) => {
      const list = chain(id)
      let borders: El | null = null
      let firstRowBold = false
      for (const s of list) {
        borders = kid(kid(s, 'tblPr'), 'tblBorders') || borders
        for (const t of kids(s, 'tblStylePr')) {
          if (attr(t, 'type') === 'firstRow' && on(kid(kid(t, 'rPr'), 'b')))
            firstRowBold = true
        }
      }
      return { borders, firstRowBold }
    },
  }
}

// --- measuring ---------------------------------------------------------------

let measureCtx: CanvasRenderingContext2D | null = null
const measure = (text: string, style: RunStyle) => {
  if (!measureCtx)
    measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * style.size * 0.5 * PT_TO_MM
  const family = familyFromFontName(style.font)
  const fontName = joinFontName(family, style.bold, style.italic)
  measureCtx.font = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${style.size}pt ${cssFontFamily(fontName)}`
  return measureCtx.measureText(text).width * (25.4 / 96)
}

/** Greedy word wrap with the renderer's font (Helvetica/Times/Courier). */
const wrap = (
  text: string,
  style: RunStyle,
  width: number,
  firstIndent = 0,
) => {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/)
    let line = ''
    for (const w of words) {
      const next = line + w
      const avail = width - (lines.length === 0 ? firstIndent : 0)
      if (line.trim() && measure(next.trimEnd(), style) > avail) {
        lines.push(line.trimEnd())
        line = w.trimStart()
      } else line = next
    }
    lines.push(line.trimEnd())
  }
  return lines
}

// --- document model ------------------------------------------------------------

interface Para {
  breakAfter: boolean
  breakBefore: boolean
  pictures: Picture[]
  pieces: Piece[]
  run: RunStyle
  style: ParaStyle
}
interface Picture {
  height: number
  rid: string
  width: number
  anchored?: { x: number; xFrom: string; y: number; yFrom: string }
}
interface Piece {
  style: RunStyle
  text: string
}

const readParagraph = (p: El, styles: Styles): Para => {
  const pPr = kid(p, 'pPr')
  const base = styles.para(attr(kid(pPr, 'pStyle'), 'val'))
  const style = applyParaProps(base.para, pPr)
  const pieces: Piece[] = []
  const pictures: Picture[] = []
  let breakAfter = false
  const visit = (el: El) => {
    for (const child of Array.from(el.children)) {
      const name = child.localName
      if (name === 'r') {
        const rPr = kid(child, 'rPr')
        let run = styles.run(attr(kid(rPr, 'rStyle'), 'val'), base.run)
        run = applyRunProps(run, rPr)
        for (const part of Array.from(child.children)) {
          if (part.localName === 't') {
            const text = part.textContent || ''
            pieces.push({
              style: run,
              text: run.caps ? text.toUpperCase() : text,
            })
          } else if (part.localName === 'tab')
            pieces.push({ style: run, text: '    ' })
          else if (part.localName === 'br') {
            if (attr(part, 'type') === 'page') breakAfter = true
            else pieces.push({ style: run, text: '\n' })
          } else if (part.localName === 'drawing') {
            const holder = kid(part, 'inline') || kid(part, 'anchor')
            const extent = kid(holder, 'extent')
            const blip = descendants(part, 'blip')[0]
            const rid = attr(blip, 'embed')
            if (!rid || !extent) continue
            const picture: Picture = {
              height: num(attr(extent, 'cy')) * EMU_MM,
              rid,
              width: num(attr(extent, 'cx')) * EMU_MM,
            }
            if (holder?.localName === 'anchor') {
              const h = kid(holder, 'positionH')
              const v = kid(holder, 'positionV')
              picture.anchored = {
                x: num(kid(h, 'posOffset')?.textContent) * EMU_MM,
                xFrom: attr(h, 'relativeFrom') || 'column',
                y: num(kid(v, 'posOffset')?.textContent) * EMU_MM,
                yFrom: attr(v, 'relativeFrom') || 'paragraph',
              }
            }
            pictures.push(picture)
          }
        }
      } else if (
        ['hyperlink', 'ins', 'smartTag', 'fldSimple', 'customXml'].includes(
          name,
        )
      ) {
        visit(child)
      } else if (name === 'sdt') {
        const content = kid(child, 'sdtContent')
        if (content) visit(content)
      }
    }
  }
  visit(p)
  return {
    breakAfter,
    breakBefore: !!on(kid(pPr, 'pageBreakBefore')),
    pictures,
    pieces,
    run: base.run,
    style,
  }
}

// --- layout --------------------------------------------------------------------

interface Frame {
  bottom: number
  left: number
  right: number
  top: number
}

interface Out {
  images: RawImage[]
  rects: RawRect[]
  segments: RawSegment[]
  tables: RawTable[]
  texts: RawText[]
}
const emptyOut = (): Out => ({
  images: [],
  rects: [],
  segments: [],
  tables: [],
  texts: [],
})

const dominant = (pieces: Piece[], fallback: RunStyle) => {
  const weights = new Map<string, { n: number; style: RunStyle }>()
  for (const p of pieces) {
    const key = JSON.stringify(p.style)
    const e = weights.get(key) || { n: 0, style: p.style }
    e.n += p.text.trim().length
    weights.set(key, e)
  }
  const sorted = [...weights.values()].sort((a, b) => b.n - a.n)
  const total = sorted.reduce((s, e) => s + e.n, 0)
  return {
    share: total ? (sorted[0]?.n || 0) / total : 1,
    style: sorted[0]?.style || fallback,
  }
}

const toText = (style: RunStyle) => ({
  bold: style.bold,
  color: style.color,
  family: familyFromFontName(style.font),
  fontSize: style.size,
  italic: style.italic,
})

/** Lays out body blocks top to bottom, adding pages as they fill up. */
class Flow {
  pages: Out[] = [emptyOut()]
  y: number
  private counters = new Map<string, number[]>()

  constructor(
    private frame: Frame,
    private numbering: (numId: string, level: number) => string,
    private pictureSrc: (rid: string) => Promise<null | string>,
  ) {
    this.y = frame.top
  }

  get out() {
    return this.pages[this.pages.length - 1]
  }

  newPage() {
    this.pages.push(emptyOut())
    this.y = this.frame.top
  }

  private ensure(height: number) {
    if (this.y + height > this.frame.bottom && this.y > this.frame.top + 0.1)
      this.newPage()
  }

  private bullet(style: ParaStyle) {
    if (!style.numId) return ''
    const fmt = this.numbering(style.numId, style.numLevel)
    const list = this.counters.get(style.numId) || []
    list[style.numLevel] = (list[style.numLevel] || 0) + 1
    list.length = style.numLevel + 1
    this.counters.set(style.numId, list)
    const n = list[style.numLevel]
    if (fmt === 'bullet') return '•  '
    if (fmt === 'lowerLetter')
      return `${String.fromCharCode(96 + ((n - 1) % 26) + 1)}.  `
    if (fmt === 'upperLetter')
      return `${String.fromCharCode(64 + ((n - 1) % 26) + 1)}.  `
    if (fmt === 'lowerRoman' || fmt === 'upperRoman') {
      const roman =
        ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'][n - 1] ||
        String(n)
      return `${fmt === 'upperRoman' ? roman.toUpperCase() : roman}.  `
    }
    return `${n}.  `
  }

  async paragraph(p: Para) {
    if (p.breakBefore) this.newPage()
    const s = p.style
    const atTop = this.y <= this.frame.top + 0.1
    if (!atTop) this.y += s.before * PT_TO_MM
    const x0 =
      this.frame.left +
      s.left +
      (s.numId && !s.left ? 6.35 * (s.numLevel + 1) : 0)
    const width = Math.max(10, this.frame.right - s.right - x0)

    // Inline pictures go on their own line(s); floating ones keep their spot.
    for (const pic of p.pictures) {
      const src = await this.pictureSrc(pic.rid)
      if (!src) continue
      const w = Math.min(pic.width, this.frame.right - this.frame.left)
      const h = pic.height * (w / (pic.width || 1))
      if (pic.anchored) {
        const a = pic.anchored
        const x = a.xFrom === 'page' ? a.x : this.frame.left + a.x
        const y =
          a.yFrom === 'page'
            ? a.y
            : a.yFrom === 'margin'
              ? this.frame.top + a.y
              : this.y + a.y
        this.out.images.push({ height: h, src, width: w, x, y })
        continue
      }
      this.ensure(h)
      const x =
        s.align === 'center'
          ? x0 + (width - w) / 2
          : s.align === 'right'
            ? x0 + width - w
            : x0
      this.out.images.push({ height: h, src, width: w, x, y: this.y })
      this.y += h
    }

    const prefix = this.bullet(s)
    const pieces = p.pieces.filter((x) => x.text)
    const text = prefix + pieces.map((x) => x.text).join('')
    const { share, style } = dominant(pieces, p.run)
    const lineH = style.size * PT_TO_MM * Math.max(1, s.lineMult) * 1.15
    if (!text.trim()) {
      if (!p.pictures.length) {
        this.ensure(lineH)
        this.y += lineH
      }
      this.y += s.after * PT_TO_MM
      if (p.breakAfter) this.newPage()
      return
    }

    const lines = wrap(text, style, width, s.firstLine)
    const single = lines.length === 1
    const top = this.y
    // One line with mixed styles (e.g. a bold label then a value): one text per style.
    if (single && share < 0.98 && pieces.length > 1) {
      this.ensure(lineH)
      const groups: Piece[] = []
      for (const piece of pieces) {
        const last = groups[groups.length - 1]
        if (last && JSON.stringify(last.style) === JSON.stringify(piece.style))
          last.text += piece.text
        else groups.push({ ...piece })
      }
      if (prefix) groups[0] = { ...groups[0], text: prefix + groups[0].text }
      const total = groups.reduce((sum, g) => sum + measure(g.text, g.style), 0)
      let x =
        s.align === 'center'
          ? x0 + (width - total) / 2
          : s.align === 'right'
            ? x0 + width - total
            : x0 + Math.max(0, s.firstLine)
      const maxSize = Math.max(...groups.map((g) => g.style.size))
      const baseline = this.y + maxSize * PT_TO_MM * 0.95
      for (const g of groups) {
        const w = measure(g.text, g.style)
        if (g.text.trim()) {
          const lead = g.text.length - g.text.trimStart().length
          const leadW = lead ? measure(g.text.slice(0, lead), g.style) : 0
          this.out.texts.push({
            ...toText(g.style),
            baseline,
            text: g.text.trim(),
            width: measure(g.text.trim(), g.style),
            x: x + leadW,
          })
        }
        x += w
      }
      this.y += lineH
    } else {
      // Split over pages when it does not fit.
      let rest = lines
      while (rest.length) {
        const room = Math.max(
          1,
          Math.floor((this.frame.bottom - this.y) / lineH),
        )
        if (
          room < 1 ||
          (this.y + lineH > this.frame.bottom && this.y > this.frame.top + 0.1)
        ) {
          this.newPage()
          continue
        }
        const chunk = rest.slice(0, room)
        rest = rest.slice(room)
        const boxHeight = chunk.length * lineH
        const widest = Math.max(...chunk.map((l) => measure(l, style)))
        const textWidth = single ? widest : width
        const x =
          single && s.align === 'center'
            ? x0 + (width - widest) / 2
            : single && s.align === 'right'
              ? x0 + width - widest
              : x0 + (single ? Math.max(0, s.firstLine) : 0)
        this.out.texts.push({
          ...toText(style),
          ...(single
            ? { baseline: this.y + style.size * PT_TO_MM * 0.95 }
            : {
                alignment: s.align,
                baseline: this.y,
                boxHeight,
                lineHeight: Number((Math.max(1, s.lineMult) * 1.15).toFixed(2)),
                top: this.y,
              }),
          text: chunk.join('\n'),
          width: textWidth,
          x,
        })
        this.y += boxHeight
        if (rest.length) this.newPage()
      }
    }
    if (s.shade) {
      this.out.rects.unshift({
        fill: s.shade,
        height: this.y - top,
        width: this.frame.right - s.right - (this.frame.left + s.left),
        x: this.frame.left + s.left,
        y: top,
      })
    }
    if (s.borderTop) {
      this.out.segments.push({
        color: s.borderTop.color,
        width: s.borderTop.width,
        x1: this.frame.left + s.left,
        x2: this.frame.right - s.right,
        y1: top - 0.8,
        y2: top - 0.8,
      })
    }
    if (s.borderBottom) {
      this.out.segments.push({
        color: s.borderBottom.color,
        width: s.borderBottom.width,
        x1: this.frame.left + s.left,
        x2: this.frame.right - s.right,
        y1: this.y + 0.8,
        y2: this.y + 0.8,
      })
      this.y += 1.6
    }
    this.y += s.after * PT_TO_MM
    if (p.breakAfter) this.newPage()
  }

  table(t: RawTable) {
    const height = (tbl: RawTable) =>
      displayHeight(tableElement(tbl, [], 'Table'))
    let rows = t.rows
    let first = true
    while (first || rows.length) {
      first = false
      // As many rows as fit; the header repeats on every page.
      let take = rows.length
      while (
        take > 1 &&
        this.y + height({ ...t, rows: rows.slice(0, take) }) > this.frame.bottom
      )
        take--
      if (
        this.y + height({ ...t, rows: rows.slice(0, take) }) >
          this.frame.bottom &&
        this.y > this.frame.top + 0.1
      ) {
        this.newPage()
        continue
      }
      const part = { ...t, rows: rows.slice(0, take), y: this.y }
      this.out.tables.push(part)
      this.y += height(part) + 3
      rows = rows.slice(take)
      if (rows.length) this.newPage()
    }
  }
}

const cellStyle = (paras: Para[], fallback: RunStyle): RawCellStyle => {
  const { style } = dominant(
    paras.flatMap((p) => p.pieces),
    fallback,
  )
  return {
    alignment: paras[0]?.style.align || 'left',
    bold: style.bold,
    color: style.color,
    family: familyFromFontName(style.font),
    fontSize: style.size,
  }
}

const readTable = (tbl: El, styles: Styles, frame: Frame): RawTable | null => {
  const tblPr = kid(tbl, 'tblPr')
  const tableStyle = styles.table(attr(kid(tblPr, 'tblStyle'), 'val'))
  const grid = kids(kid(tbl, 'tblGrid'), 'gridCol').map(
    (g) => num(attr(g, 'w')) * TWIP_MM,
  )
  const rowsEl = kids(tbl, 'tr')
  if (!rowsEl.length) return null
  const colCount =
    grid.length || Math.max(...rowsEl.map((r) => kids(r, 'tc').length))
  const texts: string[][] = []
  const paras: Para[][][] = []
  const fills: (string | undefined)[] = []
  for (const tr of rowsEl) {
    const row: string[] = Array(colCount).fill('')
    const rowParas: Para[][] = Array.from({ length: colCount }, () => [])
    let col = 0
    const rowFills: string[] = []
    for (const tc of kids(tr, 'tc')) {
      const tcPr = kid(tc, 'tcPr')
      const span = Math.max(1, num(attr(kid(tcPr, 'gridSpan'), 'val'), 1))
      const merge = kid(tcPr, 'vMerge')
      const continued = merge && attr(merge, 'val') !== 'restart'
      const ps = kids(tc, 'p').map((p) => readParagraph(p, styles))
      if (col < colCount) {
        row[col] = continued
          ? ''
          : ps
              .map((p) => p.pieces.map((x) => x.text).join(''))
              .join('\n')
              .trim()
        rowParas[col] = ps
      }
      const fill = attr(kid(tcPr, 'shd'), 'fill')
      if (fill && fill !== 'auto') rowFills.push(normalizeHex(`#${fill}`))
      col += span
    }
    texts.push(row)
    paras.push(rowParas)
    fills.push(rowFills[0])
  }
  const widths = grid.length
    ? grid
    : Array(colCount).fill((frame.right - frame.left) / colCount)
  const total = widths.reduce((s, w) => s + w, 0)
  const width = Math.min(total, frame.right - frame.left + 20)
  const borders = kid(tblPr, 'tblBorders') || tableStyle.borders
  const line =
    border(kid(borders, 'insideH')) ||
    border(kid(borders, 'top')) ||
    border(kid(borders, 'bottom'))
  const fallback = styles.para(null).run
  const headStyle = cellStyle(paras[0].flat(), fallback)
  if (tableStyle.firstRowBold) headStyle.bold = true
  headStyle.background = fills[0] || '#FFFFFF'
  const bodyStyle = cellStyle(paras.slice(1).flat(2), fallback)
  bodyStyle.background = fills[1] || '#FFFFFF'
  const pct = widths.map((w) => Number(((w / total) * 100).toFixed(1)))
  pct[pct.length - 1] = Number(
    (100 - pct.slice(0, -1).reduce((s, n) => s + n, 0)).toFixed(1),
  )
  return {
    alternateBackground:
      fills.length > 3 && fills[2] && fills[2] !== fills[1]
        ? fills[2]
        : undefined,
    bodyStyle,
    borderColor: line?.color || (borders ? '#000000' : '#BFBFBF'),
    borderWidth: line ? line.width : 0.5,
    columns: pct,
    head: texts[0],
    headStyle,
    rows: texts.slice(1).length ? texts.slice(1) : [Array(colCount).fill('')],
    width,
    x: frame.left + num(attr(kid(tblPr, 'tblInd'), 'w')) * TWIP_MM,
    y: 0,
  }
}

const parseXml = (text: null | string) =>
  text ? new DOMParser().parseFromString(text, 'application/xml') : null

const readRels = (doc: Document | null) => {
  const map = new Map<string, string>()
  if (!doc) return map
  for (const r of kids(doc.documentElement, 'Relationship')) {
    const id = attr(r, 'Id')
    const target = attr(r, 'Target')
    if (id && target) map.set(id, target)
  }
  return map
}

const MIME: Record<string, string> = {
  bmp: 'image/bmp',
  gif: 'image/gif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
}

/** Every page of a .docx file as raw page content. */
export const extractDocx = async (data: ArrayBuffer): Promise<RawPage[]> => {
  const { openArrayBuffer } = await import('mammoth/lib/zipfile')
  const zip = await openArrayBuffer(data)
  const readText = async (name: string) =>
    zip.exists(name) ? ((await zip.read(name, 'utf-8')) as string) : null
  const doc = parseXml(await readText('word/document.xml'))
  if (!doc) throw new Error('Not a Word document')
  const styles = readStyles(parseXml(await readText('word/styles.xml')))
  const numberingDoc = parseXml(await readText('word/numbering.xml'))
  const rels = readRels(
    parseXml(await readText('word/_rels/document.xml.rels')),
  )

  const numbering = (numId: string, level: number) => {
    if (!numberingDoc) return 'decimal'
    const root = numberingDoc.documentElement
    const numEl = kids(root, 'num').find((n) => attr(n, 'numId') === numId)
    const absId = attr(kid(numEl, 'abstractNumId'), 'val')
    const abs = kids(root, 'abstractNum').find(
      (a) => attr(a, 'abstractNumId') === absId,
    )
    const lvl = kids(abs, 'lvl').find((l) => num(attr(l, 'ilvl')) === level)
    return attr(kid(lvl, 'numFmt'), 'val') || 'decimal'
  }

  const pictureCache = new Map<string, null | string>()
  const pictureFrom = (relMap: Map<string, string>) => async (rid: string) => {
    const target = relMap.get(rid)
    if (!target) return null
    const path = target.startsWith('/')
      ? target.slice(1)
      : `word/${target.replace(/^\.\//, '')}`
    if (pictureCache.has(path)) return pictureCache.get(path) ?? null
    let src: null | string = null
    if (zip.exists(path)) {
      const ext = path.split('.').pop()?.toLowerCase() || ''
      const mime = MIME[ext]
      if (mime) {
        src = `data:${mime};base64,${(await zip.read(path, 'base64')) as string}`
        // Formats the renderer cannot draw (EMF/WMF) are skipped above;
        // check the browser can decode the rest.
        try {
          await loadImageUrl(src)
        } catch {
          src = null
        }
      }
    }
    pictureCache.set(path, src)
    return src
  }

  const body = kid(doc.documentElement, 'body')
  const sect = kid(body, 'sectPr')
  const pgSz = kid(sect, 'pgSz')
  const pgMar = kid(sect, 'pgMar')
  const width = num(attr(pgSz, 'w'), 11906) * TWIP_MM
  const height = num(attr(pgSz, 'h'), 16838) * TWIP_MM
  const margin = (name: string, fallback: number) =>
    num(attr(pgMar, name), fallback) * TWIP_MM
  const frame: Frame = {
    bottom: height - margin('bottom', 1440),
    left: margin('left', 1440),
    right: width - margin('right', 1440),
    top: margin('top', 1440),
  }

  const flow = new Flow(frame, numbering, pictureFrom(rels))
  for (const child of Array.from(body?.children || [])) {
    if (child.localName === 'p') {
      await flow.paragraph(readParagraph(child, styles))
      if (kid(kid(child, 'pPr'), 'sectPr')) flow.newPage()
    } else if (child.localName === 'tbl') {
      const t = readTable(child, styles, frame)
      if (t) flow.table(t)
    } else if (child.localName === 'sdt') {
      for (const p of kids(kid(child, 'sdtContent'), 'p'))
        await flow.paragraph(readParagraph(p, styles))
    }
  }
  const pages = flow.pages.filter(
    (p, i) =>
      i === 0 ||
      p.texts.length ||
      p.images.length ||
      p.tables.length ||
      p.rects.length,
  )

  // Header and footer (the default ones) on every page.
  const part = async (kind: 'footerReference' | 'headerReference') => {
    const ref = kids(sect, kind).find(
      (r) => (attr(r, 'type') || 'default') === 'default',
    )
    const target = ref ? rels.get(attr(ref, 'id') || '') : undefined
    if (!target) return null
    const path = `word/${target}`
    const xml = parseXml(await readText(path))
    if (!xml) return null
    const partRels = readRels(
      parseXml(await readText(`word/_rels/${target}.rels`)),
    )
    const isHeader = kind === 'headerReference'
    const distance = margin(isHeader ? 'header' : 'footer', 708)
    const partFrame: Frame = {
      bottom: height,
      left: frame.left,
      right: frame.right,
      top: isHeader ? distance : 0,
    }
    const local = new Flow(partFrame, numbering, pictureFrom(partRels))
    for (const c of Array.from(xml.documentElement.children)) {
      if (c.localName === 'p') await local.paragraph(readParagraph(c, styles))
      else if (c.localName === 'tbl') {
        const t = readTable(c, styles, partFrame)
        if (t) local.table(t)
      }
    }
    const out = local.pages[0]
    if (!isHeader) {
      // Footers sit on the bottom margin: shift up by their height.
      const shift = height - distance - local.y
      out.texts.forEach((t) => {
        t.baseline += shift
        if (t.top != null) t.top += shift
      })
      out.images.forEach((i) => (i.y += shift))
      out.rects.forEach((r) => (r.y += shift))
      out.segments.forEach((s) => {
        s.y1 += shift
        s.y2 += shift
      })
      out.tables.forEach((t) => (t.y += shift))
    }
    return out
  }
  const header = await part('headerReference')
  const footer = await part('footerReference')

  return pages.map((p) => {
    const extra = [header, footer].filter(Boolean) as Out[]
    const copy = <T>(list: T[]) => list.map((x) => ({ ...x }))
    return {
      height,
      images: [...extra.flatMap((e) => copy(e.images)), ...p.images],
      rects: [...extra.flatMap((e) => copy(e.rects)), ...p.rects],
      segments: [...extra.flatMap((e) => copy(e.segments)), ...p.segments],
      tables: [...extra.flatMap((e) => copy(e.tables)), ...p.tables],
      texts: [...extra.flatMap((e) => copy(e.texts)), ...p.texts],
      width,
    }
  })
}

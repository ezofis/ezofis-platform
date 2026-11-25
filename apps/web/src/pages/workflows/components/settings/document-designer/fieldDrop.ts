/**
 * Dropping a workflow field onto something already on the page (usually a
 * design rebuilt from an uploaded PDF):
 * - onto a value text: that text shows the field, widened to fill its value
 *   area (up to the next thing on the line or the edge of its box);
 * - onto a table: the field's columns are matched to the table's header;
 * - onto a table that came in as loose texts (header band + rows without
 *   column lines): those texts, the band and row lines become one table with
 *   the same header labels, column positions and colours, then mapped.
 * `autoLinkFields` does the same for a whole page by matching labels in the
 * document ("QUOTE #", "Customer:") to workflow field names.
 */
import {
  canFillInPlace,
  createElement,
  displayHeight,
  fieldElementKind,
  fillWithField,
  isDataBound,
  normalizeKey,
  type TemplateElement,
  type WorkflowField,
} from './designerModel'

export interface Box {
  h: number
  w: number
  x: number
  y: number
}

const boxOf = (el: TemplateElement): Box => ({
  h: displayHeight(el),
  w: Number(el.width) || 0,
  x: Number(el.position?.x) || 0,
  y: Number(el.position?.y) || 0,
})

const centre = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 })
const inside = (p: { x: number; y: number }, b: Box, pad = 0) =>
  p.x >= b.x - pad &&
  p.x <= b.x + b.w + pad &&
  p.y >= b.y - pad &&
  p.y <= b.y + b.h + pad
const isText = (el: TemplateElement) => el.type === 'text'
const isFilledRect = (el: TemplateElement) =>
  el.type === 'rectangle' && !!el.backgroundColor
const round = (n: number) => Number(n.toFixed(2))

// --- value texts -------------------------------------------------------------

/** Smallest box (rectangle) on the page that holds the element. */
const containerOf = (page: TemplateElement[], el: TemplateElement) => {
  const b = boxOf(el)
  const c = centre(b)
  return page
    .filter((x) => x !== el && x.type === 'rectangle')
    .map(boxOf)
    .filter((r) => r.w > b.w && inside(c, r))
    .sort((a, z) => a.w * a.h - z.w * z.h)[0]
}

/**
 * Widen a single-line text to the space it has on its line, so a field value
 * longer than the sample text from the PDF still fits. Right-aligned text
 * grows to the left; it never shrinks.
 */
export const widenToValueArea = (
  page: TemplateElement[],
  el: TemplateElement,
  pageWidth: number,
): TemplateElement => {
  const b = boxOf(el)
  if (b.h > 12) return el
  const container = containerOf(page, el)
  const pad = container ? Math.min(Math.max(b.x - container.x, 2), 6) : 10
  const sameLine = page
    .filter((x) => x.name !== el.name && x.type !== 'rectangle')
    .map(boxOf)
    .filter((o) => {
      const overlap = Math.min(o.y + o.h, b.y + b.h) - Math.max(o.y, b.y)
      return overlap > Math.min(o.h, b.h) * 0.3
    })
  if (el.alignment === 'right') {
    const right = b.x + b.w
    let left = container ? container.x + pad : 10
    for (const o of sameLine)
      if (o.x + o.w <= b.x + 0.1) left = Math.max(left, o.x + o.w + 2)
    if (left >= b.x) return el
    return {
      ...el,
      position: { ...el.position, x: round(left) },
      width: round(right - left),
    }
  }
  let right = container ? container.x + container.w - pad : pageWidth - 10
  for (const o of sameLine)
    if (o.x >= b.x + b.w - 0.1) right = Math.min(right, o.x - 2)
  if (right <= b.x + b.w) return el
  return { ...el, width: round(right - b.x) }
}

// --- tables made of loose texts ---------------------------------------------

export interface LooseTable {
  body: TemplateElement[]
  box: Box
  /** Column start positions (mm), one per header text. */
  columns: number[]
  head: TemplateElement[]
  /** Every element the new table replaces. */
  remove: Set<string>
  rows: string[][]
  band?: TemplateElement
}

/**
 * A table header made of separate texts (often on a coloured band) at the
 * element under the pointer, with the rows of texts under it.
 */
export const looseTableAt = (
  page: TemplateElement[],
  hit: TemplateElement,
): LooseTable | null => {
  const hb = boxOf(hit)
  let band: TemplateElement | undefined
  if (isFilledRect(hit)) band = hit
  else if (isText(hit)) {
    band = page
      .filter(
        (r) =>
          isFilledRect(r) &&
          inside(centre(hb), boxOf(r)) &&
          boxOf(r).w >= hb.w * 3 &&
          boxOf(r).h <= hb.h * 3 + 4,
      )
      .sort((a, z) => boxOf(a).w * boxOf(a).h - boxOf(z).w * boxOf(z).h)[0]
  } else return null

  const texts = page.filter(isText)
  const head = band
    ? texts.filter((t) => inside(centre(boxOf(t)), boxOf(band)))
    : texts.filter(
        (t) =>
          Math.abs(centre(boxOf(t)).y - centre(hb).y) <=
          Math.max(hb.h / 2, 1.5),
      )
  if (head.length < 2) return null
  head.sort((a, z) => boxOf(a).x - boxOf(z).x)
  const headBoxes = head.map(boxOf)
  const top = band ? boxOf(band).y : Math.min(...headBoxes.map((b) => b.y)) - 1
  const headBottom = band
    ? boxOf(band).y + boxOf(band).h
    : Math.max(...headBoxes.map((b) => b.y + b.h))
  const left = band ? boxOf(band).x : headBoxes[0].x - 1.5
  let right = band
    ? boxOf(band).x + boxOf(band).w
    : Math.max(...headBoxes.map((b) => b.x + b.w)) + 1.5

  // Columns start halfway between header texts.
  const columns = headBoxes.map((b, i) =>
    i === 0 ? left : (headBoxes[i - 1].x + headBoxes[i - 1].w + b.x) / 2,
  )
  const columnOf = (b: Box) => {
    const cx = centre(b).x
    let index = 0
    columns.forEach((start, i) => {
      if (cx >= start) index = i
    })
    return index
  }

  // Rows: texts under the header, grouped by line, until a big gap or a
  // text that sticks out of the table.
  const used = new Set(head.map((t) => t.name))
  const below = texts
    .filter((t) => !used.has(t.name))
    .filter((t) => boxOf(t).y >= headBottom - 0.5)
    .sort((a, z) => boxOf(a).y - boxOf(z).y)
  const lines: TemplateElement[][] = []
  let lastY = headBottom
  let lastGap = 0
  for (const t of below) {
    const b = boxOf(t)
    const line = lines[lines.length - 1]
    if (line && Math.abs(boxOf(line[0]).y - b.y) <= 1.5) {
      if (b.x < left - 2 || b.x + b.w > right + 2) break
      line.push(t)
      continue
    }
    const gap = b.y - lastY
    if (gap > Math.max(12, lastGap * 2.5)) break
    if (b.x < left - 2 || b.x + b.w > right + 2) break
    if (lines.length) lastGap = gap
    lastY = b.y
    lines.push([t])
  }
  // A line that sits in a single later column right under a row continues
  // that row's cell (a second line of a description).
  const rows: string[][] = []
  const body: TemplateElement[] = []
  let prevLine: TemplateElement[] | null = null
  for (const line of lines) {
    const cells = line.map((t) => ({ col: columnOf(boxOf(t)), t }))
    const cols = new Set(cells.map((c) => c.col))
    const continues =
      !!prevLine &&
      rows.length > 0 &&
      cols.size === 1 &&
      !cols.has(0) &&
      boxOf(line[0]).y - boxOf(prevLine[0]).y < boxOf(line[0]).h * 2.2
    const row = continues
      ? rows[rows.length - 1]
      : Array.from({ length: head.length }, () => '')
    for (const { col, t } of cells.sort(
      (a, z) => boxOf(a.t).x - boxOf(z.t).x,
    )) {
      const text = String(t.content ?? '')
      row[col] = row[col] ? `${row[col]}${continues ? '\n' : ' '}${text}` : text
      body.push(t)
    }
    if (!continues) rows.push(row)
    prevLine = line
  }
  // Without a header band, the first row must line up with at least two
  // header columns, so a "Label  Value  Label  Value" line is not a table.
  if (!band) {
    if (!lines.length) return null
    const lined = lines[0].filter((t) =>
      headBoxes.some((h) => Math.abs(h.x - boxOf(t).x) <= 3),
    )
    if (lined.length < 2) return null
  }

  const bottom = body.length
    ? Math.max(...body.map((t) => boxOf(t).y + boxOf(t).h)) + 2
    : headBottom
  right = Math.max(right, ...body.map((t) => boxOf(t).x + boxOf(t).w))
  const box: Box = { h: bottom - top, w: right - left, x: left, y: top }
  const area: Box = { h: box.h + 2, w: box.w + 2, x: box.x - 1, y: box.y - 1 }
  const remove = new Set([...head, ...body].map((t) => t.name))
  if (band) remove.add(band.name)
  for (const el of page) {
    const b = boxOf(el)
    const within =
      b.x >= area.x - 0.5 &&
      b.x + b.w <= area.x + area.w + 0.5 &&
      b.y >= area.y &&
      b.y + b.h <= area.y + area.h
    if (within && (el.type === 'rectangle' || el.type === 'line'))
      remove.add(el.name)
  }
  return { band, body, box, columns, head, remove, rows }
}

const percentages = (sizes: number[]) => {
  const total = sizes.reduce((s, n) => s + n, 0) || 1
  const raw = sizes.map((n) => Math.max(1, Math.round((n / total) * 100)))
  raw[raw.length - 1] += 100 - raw.reduce((s, n) => s + n, 0)
  return raw
}

/** A table element with the loose table's header, columns and colours. */
export const tableFromLoose = (
  page: TemplateElement[],
  loose: LooseTable,
  label: string,
): TemplateElement => {
  const { band, body, box, columns, head, rows } = loose
  const others = page.filter((el) => !loose.remove.has(el.name))
  const base = createElement('table', { x: box.x, y: box.y }, others, label)
  const first = head[0]
  const cell = body[0] ?? first
  const ruled = page.find(
    (el) => loose.remove.has(el.name) && el.type === 'line',
  )
  const widths = columns.map((start, i) =>
    Math.max(1, (columns[i + 1] ?? box.x + box.w) - start),
  )
  const fill = band ? String(band.backgroundColor) : '#FFFFFF'
  return {
    ...base,
    bodyStyles: {
      alignment: 'left',
      backgroundColor: '#FFFFFF',
      fontColor: cell.fontColor || '#26384A',
      fontName: String(cell.fontName || 'Helvetica').replace(/-Bold/i, ''),
      fontSize: Number(cell.fontSize) || 9,
      textColor: cell.fontColor || '#26384A',
    },
    columns: head.map((_, i) => `Column${i + 1}`),
    content: JSON.stringify(rows),
    head: head.map((t) => String(t.content ?? '').trim()),
    headStyles: {
      alignment: 'left',
      backgroundColor: fill,
      fontColor: first.fontColor || '#FFFFFF',
      fontName: first.fontName || 'Helvetica-Bold',
      fontSize: Number(first.fontSize) || 9,
      textColor: first.fontColor || '#FFFFFF',
    },
    headWidthPercentages: percentages(widths),
    showHead: true,
    tableStyles: {
      borderColor: ruled?.color || '#D7E1EB',
      borderWidth: 0.3,
    },
    width: round(box.w),
  }
}

// --- dropping ----------------------------------------------------------------

/**
 * Where a dragged field would land when dropped on `el`: the box to
 * highlight, or null when it would be added as a new element instead.
 */
export const dropTargetBox = (
  page: TemplateElement[],
  el: TemplateElement,
  field: WorkflowField,
): Box | null => {
  if (fieldElementKind(field) === 'table') {
    if (el.type === 'table') return boxOf(el)
    return looseTableAt(page, el)?.box ?? null
  }
  return canFillInPlace(el, field) ? boxOf(el) : null
}

/**
 * The page after dropping `field` onto the element `name`, and the name of
 * the element that now shows the field; null when nothing there can take it.
 */
export const dropFieldOnElement = (
  page: TemplateElement[],
  name: string,
  field: WorkflowField,
  pageWidth: number,
): null | { name: string; page: TemplateElement[]; table?: boolean } => {
  const el = page.find((x) => x.name === name)
  if (!el) return null
  if (fieldElementKind(field) === 'table') {
    if (el.type === 'table')
      return {
        name,
        page: page.map((x) => (x.name === name ? fillWithField(x, field) : x)),
        table: true,
      }
    const loose = looseTableAt(page, el)
    if (!loose) return null
    const table = fillWithField(
      tableFromLoose(page, loose, field.label || 'Table'),
      field,
    )
    // The table takes the place (and stacking order) of the first part.
    const at = page.findIndex((x) => loose.remove.has(x.name))
    const kept = page.filter((x) => !loose.remove.has(x.name))
    const before = page.slice(0, at).filter((x) => !loose.remove.has(x.name))
    kept.splice(before.length, 0, table)
    return { name: table.name, page: kept, table: true }
  }
  if (!canFillInPlace(el, field)) return null
  return {
    name,
    page: page.map((x) =>
      x.name === name
        ? widenToValueArea(page, fillWithField(x, field), pageWidth)
        : x,
    ),
  }
}

// --- linking a whole page by label ----------------------------------------------

const textOf = (el: TemplateElement) => String(el.content ?? '').trim()

const overlapsLine = (a: Box, b: Box) =>
  Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > Math.min(a.h, b.h) * 0.3

/** Workflow field a label names: same name, or one field ending/starting with it. */
const fieldForLabel = (
  label: string,
  fields: WorkflowField[],
  used: Set<string>,
) => {
  const key = normalizeKey(label)
  if (key.length < 2) return undefined
  const free = fields.filter(
    (f) => !used.has(f.id) && !['image', 'table'].includes(fieldElementKind(f)),
  )
  const exact = free.find((f) => normalizeKey(f.label) === key)
  if (exact || key.length < 4) return exact
  const partial = free.filter((f) => {
    const k = normalizeKey(f.label)
    return k.startsWith(key) || k.endsWith(key)
  })
  return partial.length === 1 ? partial[0] : undefined
}

/** How many header cells name one of the field's columns. */
const headMatches = (head: unknown[], field: WorkflowField) => {
  const cols = (field.columns || []).map((c) => normalizeKey(c.label))
  return head.filter((h) => {
    const k = normalizeKey(h)
    return (
      !!k &&
      cols.some((c) => !!c && (c === k || c.includes(k) || k.includes(c)))
    )
  }).length
}

/** What a label turns its value into; null when the label names nothing. */
type LabelResolver = (
  label: TemplateElement,
) => null | { id: string; fill: (el: TemplateElement) => TemplateElement }

/**
 * Find the value of every label `resolve` accepts (the text right of it on
 * its line, or the lines under it in its box) and fill it in place.
 * `isLabel` tells which texts are labels, so they are never taken as values.
 */
const fillValuesByLabel = (
  input: TemplateElement[],
  pageWidth: number,
  resolve: LabelResolver,
  isLabel: (el: TemplateElement) => boolean,
): { ids: string[]; page: TemplateElement[] } => {
  let page = [...input]
  const ids: string[] = []
  const taken = new Set<string>()
  const replace = (name: string, next: TemplateElement) => {
    page = page.map((x) => (x.name === name ? next : x))
  }

  const labels = page
    .filter(
      (el) =>
        isText(el) &&
        !isDataBound(el) &&
        boxOf(el).h <= 12 &&
        textOf(el).length > 0 &&
        textOf(el).length <= 40,
    )
    .sort((a, z) => boxOf(a).y - boxOf(z).y || boxOf(a).x - boxOf(z).x)

  for (const label of labels) {
    if (taken.has(label.name)) continue
    const found = resolve(label)
    if (!found) continue
    const lb = boxOf(label)
    const box = containerOf(page, label)
    const sameBox = (el: TemplateElement) => {
      const other = containerOf(page, el)
      return box ? !!other && other.x === box.x && other.y === box.y : !other
    }
    const free = page.filter(
      (el) =>
        isText(el) &&
        el.name !== label.name &&
        !taken.has(el.name) &&
        !isDataBound(el) &&
        !isLabel(el) &&
        sameBox(el),
    )
    // 1. The value right of the label on the same line.
    const right = free
      .filter((el) => {
        const b = boxOf(el)
        return (
          overlapsLine(b, lb) &&
          b.x >= lb.x + lb.w - 0.5 &&
          b.x - (lb.x + lb.w) < 90
        )
      })
      .sort((a, z) => boxOf(a).x - boxOf(z).x)[0]
    // A label between them means this value belongs to that label.
    const between =
      right &&
      page.some(
        (el) =>
          el !== label &&
          el !== right &&
          isText(el) &&
          overlapsLine(boxOf(el), lb) &&
          boxOf(el).x > lb.x + lb.w - 0.5 &&
          boxOf(el).x < boxOf(right).x,
      )
    let target: TemplateElement | undefined =
      right && !between ? right : undefined
    let merged: TemplateElement[] = []
    if (!target) {
      // 2. The lines under the label: inside its box, or right under it.
      const under = free
        .filter((el) => {
          const b = boxOf(el)
          if (b.y < lb.y + lb.h - 0.5) return false
          if (box) return true
          return Math.abs(b.x - lb.x) <= 3 && b.y - (lb.y + lb.h) <= 6
        })
        .sort((a, z) => boxOf(a).y - boxOf(z).y)
      if (!under.length) continue
      target = under[0]
      merged = box ? under.slice(1) : []
    }
    let next = found.fill(target)
    const tb = boxOf(target)
    if (merged.length) {
      const bottom = Math.max(
        ...[target, ...merged].map((x) => boxOf(x).y + boxOf(x).h),
      )
      next = { ...next, height: round(bottom - tb.y), verticalAlignment: 'top' }
      const gone = new Set(merged.map((x) => x.name))
      page = page.filter((x) => !gone.has(x.name))
      merged.forEach((x) => taken.add(x.name))
    }
    replace(target.name, next)
    const widened =
      box && !right
        ? {
            ...next,
            width: round(
              Math.max(
                tb.w,
                box.x + box.w - Math.min(Math.max(tb.x - box.x, 2), 6) - tb.x,
              ),
            ),
          }
        : widenToValueArea(page, next, pageWidth)
    replace(target.name, widened)
    taken.add(label.name)
    taken.add(target.name)
    ids.push(found.id)
  }
  return { ids, page }
}

/**
 * Bind every value in the document whose label names a workflow field: a
 * value spot saved with that label (from Settings › Document Designer), the
 * text right of the label on its line, or the text under it in the same box.
 * Tables whose header names a table field's columns become that field's
 * table. Returns the new page and the fields that were linked.
 */
export const autoLinkFields = (
  input: TemplateElement[],
  fields: WorkflowField[],
  pageWidth: number,
): { linked: WorkflowField[]; page: TemplateElement[] } => {
  let page = [...input]
  const used = new Set<string>()
  for (const el of page)
    if (el.sourceFieldId) used.add(String(el.sourceFieldId))
  const linked: WorkflowField[] = []

  // Tables first, so their header texts are not read as labels.
  for (const field of fields) {
    if (fieldElementKind(field) !== 'table' || !field.columns?.length) continue
    if (used.has(field.id)) continue
    const need = Math.min(2, field.columns.length)
    const table = page.find(
      (x) =>
        x.type === 'table' &&
        !x.sourceFieldId &&
        headMatches(Array.isArray(x.head) ? x.head : [], field) >= need,
    )
    if (table) {
      page = page.map((x) =>
        x.name === table.name ? fillWithField(table, field) : x,
      )
      used.add(field.id)
      linked.push(field)
      continue
    }
    const bands = page.filter(isFilledRect)
    for (const band of bands) {
      const loose = looseTableAt(page, band)
      if (!loose) continue
      if (headMatches(loose.head.map(textOf), field) < need) continue
      const result = dropFieldOnElement(page, band.name, field, pageWidth)
      if (!result) continue
      page = result.page
      used.add(field.id)
      linked.push(field)
      break
    }
  }

  // Value spots saved with their label's name only need the field.
  page = page.map((el) => {
    if (el.type !== 'text' || !el.dataKey || el.sourceFieldId) return el
    const field = fieldForLabel(String(el.dataKey), fields, used)
    if (!field) return el
    used.add(field.id)
    linked.push(field)
    return fillWithField(el, field)
  })

  const byId = new Map(fields.map((f) => [f.id, f]))
  const result = fillValuesByLabel(
    page,
    pageWidth,
    (label) => {
      const field = fieldForLabel(textOf(label), fields, used)
      if (!field) return null
      used.add(field.id)
      return { id: field.id, fill: (el) => fillWithField(el, field) }
    },
    (el) => !!fieldForLabel(textOf(el), fields, new Set()),
  )
  for (const id of result.ids) {
    const field = byId.get(id)
    if (field) linked.push(field)
  }
  return { linked, page: result.page }
}

// --- value spots without workflow fields -------------------------------------

/**
 * A caption such as "CONTACT", "Bill To:" or "QUOTE #": short, no digits,
 * and either ends with a colon or is written in capitals.
 */
export const looksLikeLabel = (el: TemplateElement) => {
  if (!isText(el) || isDataBound(el)) return false
  const text = textOf(el)
  if (!text || text.length > 30 || /\d/.test(text)) return false
  if (text.split(/\s+/).length > 4) return false
  if ((Number(el.fontSize) || 0) > 12) return false
  const letters = text.replace(/[^A-Za-z]/g, '')
  if (letters.length < 2) return false
  return /:\s*$/.test(text) || letters === letters.toUpperCase()
}

/**
 * "Subtotal  $1,200.00": a short capitalised caption (no digits) with a
 * number right of it on its line, as in a totals block.
 */
const labelsBeforeNumbers = (page: TemplateElement[]) => {
  const texts = page.filter((el) => isText(el) && !isDataBound(el))
  const result = new Set<string>()
  for (const el of texts) {
    const text = textOf(el)
    if (!text || text.length > 30 || /\d/.test(text)) continue
    if (text.split(/\s+/).length > 4 || !/^[A-Z]/.test(text)) continue
    if ((Number(el.fontSize) || 0) > 12) continue
    const b = boxOf(el)
    const next = texts
      .filter((o) => {
        const ob = boxOf(o)
        return (
          o !== el &&
          overlapsLine(ob, b) &&
          ob.x >= b.x + b.w - 0.5 &&
          ob.x - (b.x + b.w) < 90
        )
      })
      .sort((a, z) => boxOf(a).x - boxOf(z).x)[0]
    if (next && /\d/.test(textOf(next))) result.add(el.name)
  }
  return result
}

/** "CONTACT:" → "CONTACT": the name a value spot keeps. */
const spotName = (label: string) => label.replace(/[\s:]+$/, '').trim()

const emptyRow = (el: TemplateElement) =>
  JSON.stringify([
    Array.from(
      { length: Array.isArray(el.head) ? el.head.length : 1 },
      () => '',
    ),
  ])

/**
 * A document uploaded where there are no workflow fields (Settings ›
 * Document Designer): the value beside or under each label becomes an empty
 * value spot named after the label, and each table keeps its header with one
 * empty row. A workflow that picks the template later links its fields to
 * these spots by name (see `autoLinkFields`).
 */
export const markValueSpots = (
  input: TemplateElement[],
  pageWidth: number,
): { count: number; page: TemplateElement[] } => {
  let page = [...input]
  let count = 0

  // Tables that came in as loose texts on a header band.
  for (const band of input.filter(isFilledRect)) {
    if (!page.some((x) => x.name === band.name)) continue
    if (boxOf(band).h > 12) continue
    const loose = looseTableAt(page, band)
    if (!loose) continue
    const ys = loose.head.map((t) => centre(boxOf(t)).y)
    if (Math.max(...ys) - Math.min(...ys) > 1.5) continue
    // Column headings carry no numbers ("TOTAL  $1,200.00" is a value).
    if (loose.head.some((t) => /\d/.test(textOf(t)))) continue
    const table = tableFromLoose(page, loose, 'Table')
    const at = page.findIndex((x) => loose.remove.has(x.name))
    const kept = page.filter((x) => !loose.remove.has(x.name))
    const before = page.slice(0, at).filter((x) => !loose.remove.has(x.name))
    kept.splice(before.length, 0, { ...table, content: emptyRow(table) })
    page = kept
    count++
  }
  // Tables read with their lines keep the header and get one empty row.
  page = page.map((el) => {
    if (el.type !== 'table' || isDataBound(el)) return el
    const next = emptyRow(el)
    if (el.content === next) return el
    count++
    return { ...el, content: next }
  })

  const names = new Set<string>()
  for (const el of page) if (el.dataKey) names.add(normalizeKey(el.dataKey))
  const beforeNumbers = labelsBeforeNumbers(page)
  const isLabel = (el: TemplateElement) =>
    looksLikeLabel(el) || beforeNumbers.has(el.name)
  const result = fillValuesByLabel(
    page,
    pageWidth,
    (label) => {
      if (!isLabel(label)) return null
      const name = spotName(textOf(label))
      const key = normalizeKey(name)
      if (!key || names.has(key)) return null
      names.add(key)
      return {
        id: name,
        fill: (el) => {
          const next: TemplateElement = { ...el, dataKey: name }
          delete next.content
          delete next.readOnly
          delete next.sourceFieldId
          return next
        },
      }
    },
    isLabel,
  )
  return { count: count + result.ids.length, page: result.page }
}

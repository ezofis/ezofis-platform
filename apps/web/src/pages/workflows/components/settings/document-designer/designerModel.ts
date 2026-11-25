/* eslint-disable @typescript-eslint/no-explicit-any -- the template JSON is open-ended; unknown keys are kept as is */
/**
 * Pure helpers for the Document Generator template designer.
 *
 * The designer edits the same template JSON the PDF renderer
 * (services/agents/app/pdf_skills/template_renderer.py) already reads:
 * `{ basePdf: { width, height, padding }, schemas: [[element, ...], ...] }`,
 * one array of elements per page, measured in millimetres. Every key the
 * designer does not know about (containers, flowAfter, multiLineColumns, ...)
 * is kept as is, so a template round-trips through the designer unchanged.
 */

export interface DocTemplate {
  [key: string]: any
  basePdf: any
  schemas: TemplateElement[][]
}

export type ElementKind =
  | 'image'
  | 'line'
  | 'multiLineText'
  | 'rectangle'
  | 'smartText'
  | 'table'
  | 'text'

/** Ready-made groups of elements (Advanced Components). */
export type PresetKind =
  | 'footer'
  | 'headerBand'
  | 'labelValue'
  | 'notesBox'
  | 'signature'
  | 'watermark'

/** One piece of a Smart Text: fixed text or a workflow field value. */
export interface SmartPart {
  kind: 'field' | 'text'
  dataKey?: string
  sourceFieldId?: string
  value?: string
}

export type TemplateElement = Record<string, any> & {
  height?: number
  name: string
  position: { x: number; y: number }
  type: string
  width: number
}

/** A workflow form field that can be placed on the template. */
export interface WorkflowField {
  id: string
  label: string
  type: string
  columns?: { id: string; label: string }[]
  panel?: string
}

/**
 * What is being dragged from the left panel. The browser hides drag data
 * until the drop, but the canvas needs it while hovering to show where a
 * workflow field would land.
 */
export const activeDrag = { payload: '' }

export const MM_TO_PX = 96 / 25.4
/** 1pt in millimetres (font sizes are in points). */
export const PT_TO_MM = 25.4 / 72

export const PAGE_SIZES: { height: number; id: string; width: number }[] = [
  { height: 297, id: 'A4', width: 210 },
  { height: 420, id: 'A3', width: 297 },
  { height: 210, id: 'A5', width: 148 },
  { height: 279.4, id: 'Letter', width: 215.9 },
  { height: 355.6, id: 'Legal', width: 215.9 },
]

export const FONT_FAMILIES = ['Helvetica', 'Times', 'Courier'] as const
export type FontFamily = (typeof FONT_FAMILIES)[number]

const IMAGE_FIELD_TYPES = new Set(['IMAGE', 'SIGNATURE', 'FILE_UPLOAD'])
const TABLE_FIELD_TYPES = new Set(['TABLE', 'DYNAMIC_TABLE', 'MATRIX'])
const LONG_TEXT_FIELD_TYPES = new Set(['LONG_TEXT', 'PARAGRAPH', 'TEXT_AREA'])

const round = (n: number, step = 0.1) =>
  Number((Math.round(n / step) * step).toFixed(2)) || 0

export const clone = <T>(value: T): T =>
  typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value))

export const blankTemplate = (): DocTemplate => ({
  basePdf: { height: 297, padding: [0, 0, 0, 0], width: 210 },
  schemas: [[]],
  template: 'document_template',
  version: '1.0',
})

const isElement = (value: unknown): value is TemplateElement =>
  !!value && typeof value === 'object' && !Array.isArray(value)

/** Parse the stored JSON; anything empty or unusable becomes a blank A4 page. */
export const parseTemplate = (raw: unknown): DocTemplate => {
  let value: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) return blankTemplate()
    try {
      value = JSON.parse(raw)
    } catch {
      return blankTemplate()
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return blankTemplate()
  }
  const parsed = clone(value) as Record<string, any>
  const schemas = Array.isArray(parsed.schemas)
    ? parsed.schemas.map((page: unknown) =>
        (Array.isArray(page) ? page : []).filter(isElement).map((el) => ({
          ...el,
          position: {
            x: Number(el.position?.x) || 0,
            y: Number(el.position?.y) || 0,
          },
        })),
      )
    : []
  return {
    ...parsed,
    basePdf: parsed.basePdf ?? blankTemplate().basePdf,
    schemas: schemas.length ? schemas : [[]],
  }
}

export const serializeTemplate = (template: DocTemplate) =>
  JSON.stringify(template, null, 2)

export const hasDesign = (raw: unknown) => {
  const t = parseTemplate(raw)
  return t.schemas.some((page) => page.length > 0)
}

export const getPageSize = (template: DocTemplate) => {
  const base = template.basePdf
  if (base && typeof base === 'object') {
    const width = Number(base.width) || 210
    const height = Number(base.height) || 297
    return { height, width }
  }
  return { height: 297, width: 210 }
}

export const setPageSize = (
  template: DocTemplate,
  width: number,
  height: number,
): DocTemplate => {
  const base =
    template.basePdf && typeof template.basePdf === 'object'
      ? template.basePdf
      : { padding: [0, 0, 0, 0] }
  return { ...template, basePdf: { ...base, height, width } }
}

export const matchPageSize = (width: number, height: number) => {
  const near = (a: number, b: number) => Math.abs(a - b) < 0.6
  for (const size of PAGE_SIZES) {
    if (near(size.width, width) && near(size.height, height)) {
      return { id: size.id, landscape: false }
    }
    if (near(size.width, height) && near(size.height, width)) {
      return { id: size.id, landscape: true }
    }
  }
  return { id: 'Custom', landscape: width > height }
}

/** Unique element name within a page: "Text", "Text 2", "Text 3"... */
export const uniqueName = (base: string, page: TemplateElement[]) => {
  const taken = new Set(page.map((el) => el.name))
  const clean = base.trim() || 'Field'
  if (!taken.has(clean)) return clean
  let i = 2
  while (taken.has(`${clean} ${i}`)) i += 1
  return `${clean} ${i}`
}

const defaultTable = (): Partial<TemplateElement> => ({
  bodyStyles: {
    backgroundColor: '#FFFFFF',
    fontColor: '#26384A',
    fontSize: 8.5,
    textColor: '#26384A',
  },
  columns: ['Column1', 'Column2', 'Column3'],
  content: JSON.stringify([
    ['', '', ''],
    ['', '', ''],
  ]),
  head: ['Column 1', 'Column 2', 'Column 3'],
  headStyles: {
    backgroundColor: '#102C47',
    fontColor: '#FFFFFF',
    fontName: 'Helvetica-Bold',
    fontSize: 8,
    textColor: '#FFFFFF',
  },
  headWidthPercentages: [34, 33, 33],
  showHead: true,
  tableStyles: { borderColor: '#D7E1EB', borderWidth: 0.3 },
})

/** A new element of the given kind, placed with its top-left at `at` (mm). */
export const createElement = (
  kind: ElementKind,
  at: { x: number; y: number },
  page: TemplateElement[],
  label: string,
): TemplateElement => {
  const position = { x: round(at.x), y: round(at.y) }
  const name = uniqueName(label, page)
  switch (kind) {
    case 'image':
      return { height: 25, name, position, type: 'image', width: 40 }
    case 'line':
      return {
        color: '#94A3B8',
        height: 1,
        lineWidth: 1,
        name,
        position,
        type: 'line',
        width: 80,
      }
    case 'multiLineText':
      return {
        content: '',
        fontColor: '#26384A',
        fontName: 'Helvetica',
        fontSize: 9,
        height: 20,
        lineHeight: 1.15,
        name,
        position,
        type: 'text',
        verticalAlignment: 'top',
        width: 90,
      }
    case 'rectangle':
      return {
        backgroundColor: '#F1F5F9',
        height: 25,
        name,
        position,
        type: 'rectangle',
        width: 60,
      }
    case 'table':
      return { ...defaultTable(), name, position, type: 'table', width: 150 }
    case 'smartText':
      return {
        fontColor: '#26384A',
        fontName: 'Helvetica',
        fontSize: 9,
        height: 6,
        name,
        parts: [{ kind: 'text', value: '' }],
        position,
        type: 'smartText',
        width: 100,
      }
    case 'text':
    default:
      return {
        content: '',
        fontColor: '#26384A',
        fontName: 'Helvetica',
        fontSize: 9,
        height: 6,
        name,
        position,
        type: 'text',
        width: 50,
      }
  }
}

export const fieldElementKind = (field: WorkflowField): ElementKind => {
  const type = field.type.toUpperCase()
  if (TABLE_FIELD_TYPES.has(type)) return 'table'
  if (IMAGE_FIELD_TYPES.has(type)) return 'image'
  if (LONG_TEXT_FIELD_TYPES.has(type)) return 'multiLineText'
  return 'text'
}

/** Point an element at a workflow field: filled from the request at runtime. */
export const bindElement = (
  el: TemplateElement,
  field: WorkflowField,
): TemplateElement => {
  const next: TemplateElement = {
    ...el,
    dataKey: field.label,
    sourceFieldId: field.id,
  }
  // A static value would be printed instead of the request value.
  delete next.readOnly
  if (next.type === 'text') delete next.content
  if (next.type === 'table' && field.columns?.length) {
    const count = field.columns.length
    const base = Math.floor(100 / count)
    next.columns = field.columns.map((c) => c.id)
    next.head = field.columns.map((c) => c.label)
    next.headWidthPercentages = field.columns.map((_, i) =>
      i === count - 1 ? 100 - base * (count - 1) : base,
    )
    delete next.multiLineColumns
  }
  return next
}

export const unbindElement = (el: TemplateElement): TemplateElement => {
  const next = { ...el }
  delete next.dataKey
  delete next.sourceFieldId
  if (next.type === 'text' && next.content == null) next.content = ''
  return next
}

/** Element created from a workflow field (Field Mapping list). */
export const createBoundElement = (
  field: WorkflowField,
  at: { x: number; y: number },
  page: TemplateElement[],
): TemplateElement => {
  const kind = fieldElementKind(field)
  const base = createElement(kind, at, page, field.label || 'Field')
  if (kind === 'text') base.width = 60
  return bindElement(base, field)
}

/**
 * Column ids of a workflow table field, one per header cell of an existing
 * table. Matched by name first (exact, then one name containing the other),
 * then by position among the columns still free. A header cell left without
 * a column gets '' and the renderer reads it by the header text instead
 * ("#" and "No." get '' and are numbered 01, 02... by the renderer).
 */
/** Headers the renderer fills with the row number (template_renderer.py). */
const isRowNumberHeader = (header: unknown) =>
  ['#', 'no', 'no.', 's.no', 'sno', 'sl no', 'sr no'].includes(
    String(header ?? '')
      .trim()
      .toLowerCase(),
  )

/** Words that name the same column in documents and forms. */
const COLUMN_SYNONYMS = [
  ['amount', 'total', 'subtotal', 'linetotal', 'netamount', 'extendedprice'],
  ['qty', 'quantity', 'units'],
  ['price', 'rate', 'unitprice', 'unitcost', 'cost'],
  ['description', 'desc', 'details', 'item', 'product'],
]
const synonymGroup = (key: string) =>
  COLUMN_SYNONYMS.findIndex((group) =>
    group.some((w) => key === w || (w.length >= 4 && key.includes(w))),
  )

/** Name key of a header or column; symbol-only names ("#") keep the symbol. */
const columnKey = (value: unknown) =>
  normalizeKey(value) || String(value ?? '').trim()

export const mapColumnsToHead = (
  head: unknown[],
  columns: { id: string; label: string }[],
): string[] => {
  const keys = head.map(columnKey)
  const colKeys = columns.map((c) => columnKey(c.label))
  const result: (null | string)[] = head.map(() => null)
  const used = new Set<number>()
  const assign = (match: (h: string, c: string) => boolean) =>
    keys.forEach((h, i) => {
      if (result[i] != null || !h) return
      const ci = colKeys.findIndex((c, j) => !used.has(j) && !!c && match(h, c))
      if (ci < 0) return
      used.add(ci)
      result[i] = columns[ci].id
    })
  assign((h, c) => h === c)
  assign(
    (h, c) => h.length > 1 && c.length > 1 && (h.includes(c) || c.includes(h)),
  )
  assign((h, c) => synonymGroup(h) >= 0 && synonymGroup(h) === synonymGroup(c))
  result.forEach((value, i) => {
    // "#" / "No." headers are numbered by the renderer (01, 02...), and a
    // "#" column never fills another header.
    if (value != null || isRowNumberHeader(head[i])) return
    const free = (j: number) =>
      !used.has(j) && !isRowNumberHeader(columns[j].label)
    const ci =
      i < columns.length && free(i) ? i : columns.findIndex((_, j) => free(j))
    if (ci < 0) return
    used.add(ci)
    result[i] = columns[ci].id
  })
  return result.map((value) => value ?? '')
}

/**
 * A table whose header was written by someone (or read from an uploaded
 * document), not the placeholder "Column 1, Column 2...". Binding a workflow
 * table field keeps such a header and maps the columns to it.
 */
export const keepsTableHead = (el: TemplateElement) =>
  el.type === 'table' &&
  Array.isArray(el.head) &&
  el.head.some((h: unknown) => {
    const text = String(h ?? '').trim()
    return !!text && !/^column\s*\d+$/i.test(text)
  })

/** Can a workflow field be dropped onto this element and fill it in place? */
export const canFillInPlace = (el: TemplateElement, field: WorkflowField) => {
  const kind = fieldElementKind(field)
  if (kind === 'table') return el.type === 'table'
  if (kind === 'image') return el.type === 'image'
  return el.type === 'text' || el.type === 'smartText'
}

/**
 * A workflow field dropped onto an existing element (for example the value
 * next to a "Name:" label in an uploaded PDF): the element keeps its place,
 * size and look, and its value now comes from the field. A table keeps its
 * header labels, widths and styles; the field's columns are matched to it.
 */
export const fillWithField = (
  el: TemplateElement,
  field: WorkflowField,
): TemplateElement => {
  if (el.type === 'table') {
    const next: TemplateElement = {
      ...el,
      dataKey: field.label,
      sourceFieldId: field.id,
    }
    delete next.readOnly
    const head = Array.isArray(el.head) ? el.head : []
    if (field.columns?.length && head.length) {
      next.columns = mapColumnsToHead(head, field.columns)
      delete next.multiLineColumns
    } else if (field.columns?.length) {
      return bindElement(el, field)
    }
    // Rows come from the request; the canvas shows sample rows.
    next.content = '[]'
    return next
  }
  if (el.type === 'smartText') {
    const next: TemplateElement = { ...el, type: 'text' }
    delete next.parts
    return bindElement(next, field)
  }
  return bindElement(el, field)
}

/** Workflow field an element is bound to, by id first, then by data key. */
export const findBoundField = (
  el: TemplateElement | undefined,
  fields: WorkflowField[],
) => {
  if (!el) return undefined
  const id = el.sourceFieldId ? String(el.sourceFieldId) : ''
  if (id) {
    const byId = fields.find((f) => f.id === id)
    if (byId) return byId
  }
  const key = normalizeKey(el.dataKey)
  if (!key) return undefined
  return fields.find((f) => normalizeKey(f.label) === key)
}

export const normalizeKey = (value: unknown) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

/**
 * A value area named after its label ("Quote") with no workflow field linked:
 * what an upload in Settings › Document Designer leaves beside each label.
 */
export const isValueSpot = (el: TemplateElement | undefined) =>
  !!el && el.type === 'text' && !!el.dataKey && !el.sourceFieldId

/** "QUOTE #:" → "Quote", "Bill To" → "Bill To": the name in "Enter …". */
export const spotLabel = (value: unknown) => {
  const name = String(value ?? '')
    .replace(/[\s:#.*-]+$/, '')
    .trim()
  const letters = name.replace(/[^A-Za-z]/g, '')
  if (!letters || letters !== letters.toUpperCase()) return name
  return name
    .toLowerCase()
    .replace(/(^|[\s/(-])([a-z])/g, (_, p, c) => p + c.toUpperCase())
}

/**
 * Set on a workflow block's copy of the template once it has been saved
 * there. Workflow fields are linked by label only before that (the first time
 * a picked or uploaded template opens), so a later open never changes what
 * the user removed or typed in.
 */
export const FIELDS_LINKED_KEY = 'fieldsLinked'

/** The template JSON without the mark, for a fresh block or the library. */
export const withoutLinkedMark = (json: string) => {
  try {
    const value = JSON.parse(json)
    if (!value || typeof value !== 'object' || !(FIELDS_LINKED_KEY in value))
      return json
    delete value[FIELDS_LINKED_KEY]
    return JSON.stringify(value, null, 2)
  } catch {
    return json
  }
}

/** Text/image values come from the request, so the content is not typed in. */
export const isDataBound = (el: TemplateElement | undefined) =>
  !!el && (!!el.dataKey || !!el.sourceFieldId)

/** Height used on the canvas; tables without a height grow with their rows. */
export const displayHeight = (el: TemplateElement) => {
  if (el.type === 'table' && !el.height) {
    const { head, rows } = tableLayout(el)
    return head + rows.reduce((sum, h) => sum + h, 0)
  }
  if (el.type === 'line') return Math.max(Number(el.height) || 1, 1)
  return Number(el.height) || 6
}

// --- fonts ---------------------------------------------------------------

export const splitFontName = (fontName: unknown) => {
  const name = String(fontName || 'Helvetica')
  const family: FontFamily = name.startsWith('Times')
    ? 'Times'
    : name.startsWith('Courier')
      ? 'Courier'
      : 'Helvetica'
  const bold = /bold/i.test(name)
  const italic = /(oblique|italic)/i.test(name)
  return { bold, family, italic }
}

/** Standard PDF font names the renderer knows (reportlab base fonts). */
export const joinFontName = (
  family: FontFamily,
  bold: boolean,
  italic: boolean,
) => {
  if (family === 'Times') {
    if (bold && italic) return 'Times-BoldItalic'
    if (bold) return 'Times-Bold'
    if (italic) return 'Times-Italic'
    return 'Times-Roman'
  }
  const slant = 'Oblique'
  if (bold && italic) return `${family}-Bold${slant}`
  if (bold) return `${family}-Bold`
  if (italic) return `${family}-${slant}`
  return family
}

export const cssFontFamily = (fontName: unknown) => {
  const { family } = splitFontName(fontName)
  if (family === 'Times') return '"Times New Roman", Times, serif'
  if (family === 'Courier') return '"Courier New", Courier, monospace'
  return 'Helvetica, Arial, sans-serif'
}

// --- pages ---------------------------------------------------------------

/**
 * Elements marked "Keep on every page", one per name, taken from the given
 * page first so its latest data or image is what gets copied.
 */
export const keptElements = (template: DocTemplate, fromPage: number) => {
  const seen = new Map<string, TemplateElement>()
  const order = [
    fromPage,
    ...template.schemas.map((_, i) => i).filter((i) => i !== fromPage),
  ]
  for (const index of order) {
    for (const el of template.schemas[index] || []) {
      if (el.keepOnEveryPage && !seen.has(el.name)) seen.set(el.name, el)
    }
  }
  return [...seen.values()].map((el) => clone(el))
}

/**
 * Insert a page after `afterIndex`. A blank page starts with a copy of every
 * "Keep on every page" element (same data or image, editable on that page);
 * "duplicate" copies the whole page.
 */
export const addPage = (
  template: DocTemplate,
  afterIndex: number,
  mode: 'blank' | 'duplicate',
): DocTemplate => {
  const page =
    mode === 'duplicate'
      ? clone(template.schemas[afterIndex] || [])
      : keptElements(template, afterIndex)
  const schemas = [...template.schemas]
  schemas.splice(afterIndex + 1, 0, page)
  return { ...template, schemas }
}

export const removePage = (
  template: DocTemplate,
  index: number,
): DocTemplate => {
  if (template.schemas.length <= 1) return { ...template, schemas: [[]] }
  return {
    ...template,
    schemas: template.schemas.filter((_, i) => i !== index),
  }
}

export const movePage = (
  template: DocTemplate,
  from: number,
  to: number,
): DocTemplate => {
  if (to < 0 || to >= template.schemas.length || from === to) return template
  const schemas = [...template.schemas]
  const [page] = schemas.splice(from, 1)
  schemas.splice(to, 0, page)
  return { ...template, schemas }
}

/** Copy one element to every other page now, replacing a same-name element. */
export const copyElementToAllPages = (
  template: DocTemplate,
  pageIndex: number,
  name: string,
): DocTemplate => {
  const source = template.schemas[pageIndex]?.find((el) => el.name === name)
  if (!source) return template
  const schemas = template.schemas.map((page, i) => {
    if (i === pageIndex) return page
    const copy = clone(source)
    const at = page.findIndex((el) => el.name === name)
    if (at === -1) return [...page, copy]
    const next = [...page]
    next[at] = copy
    return next
  })
  return { ...template, schemas }
}

// --- element edits -------------------------------------------------------

export const updatePage = (
  template: DocTemplate,
  pageIndex: number,
  update: (page: TemplateElement[]) => TemplateElement[],
): DocTemplate => ({
  ...template,
  schemas: template.schemas.map((page, i) =>
    i === pageIndex ? update(page) : page,
  ),
})

export const updateElements = (
  template: DocTemplate,
  pageIndex: number,
  names: string[],
  update: (el: TemplateElement) => TemplateElement,
): DocTemplate =>
  updatePage(template, pageIndex, (page) =>
    page.map((el) => (names.includes(el.name) ? update(el) : el)),
  )

/** Rename an element and every flowAfter that points at it. */
export const renameElement = (
  template: DocTemplate,
  pageIndex: number,
  from: string,
  to: string,
): DocTemplate => {
  const page = template.schemas[pageIndex] || []
  const target = to.trim()
  if (!target || target === from) return template
  if (page.some((el) => el.name === target)) return template
  return updatePage(template, pageIndex, (els) =>
    els.map((el) => {
      const next = el.name === from ? { ...el, name: target } : el
      return next.flowAfter === from ? { ...next, flowAfter: target } : next
    }),
  )
}

/** Move by dx/dy. A flowing element keeps y and changes its gap instead. */
export const moveBy = (
  el: TemplateElement,
  dx: number,
  dy: number,
): TemplateElement => {
  if (el.flowAfter) {
    return {
      ...el,
      flowGap: Math.max(0, round((Number(el.flowGap) || 0) + dy)),
      position: { ...el.position, x: round(el.position.x + dx) },
    }
  }
  return {
    ...el,
    position: { x: round(el.position.x + dx), y: round(el.position.y + dy) },
  }
}

// --- flow layout ---------------------------------------------------------

export type Layout = Map<string, { x: number; y: number }>

/**
 * Where each element is drawn. An element with `flowAfter` is placed below
 * its anchor plus `flowGap`, the way the PDF renderer places it; its own
 * `position.y` (usually 0) is not used. Loops fall back to the stored y.
 */
export const computeLayout = (els: TemplateElement[]): Layout => {
  const byName = new Map(els.map((el) => [el.name, el]))
  const out: Layout = new Map()
  const visiting = new Set<string>()
  const place = (el: TemplateElement): { x: number; y: number } => {
    const done = out.get(el.name)
    if (done) return done
    let pos = { x: el.position.x, y: el.position.y }
    const anchor = el.flowAfter ? byName.get(el.flowAfter) : undefined
    if (anchor && !visiting.has(el.name)) {
      visiting.add(el.name)
      const at = place(anchor)
      visiting.delete(el.name)
      pos = {
        x: el.position.x,
        y: round(at.y + displayHeight(anchor) + (Number(el.flowGap) || 0)),
      }
    }
    out.set(el.name, pos)
    return pos
  }
  els.forEach(place)
  return out
}

/** True when the element flows (directly or through others) from a name in `names`. */
export const flowsFrom = (
  el: TemplateElement,
  names: Set<string>,
  els: TemplateElement[],
) => {
  const byName = new Map(els.map((x) => [x.name, x]))
  const seen = new Set<string>()
  let cur: TemplateElement | undefined = el
  while (cur?.flowAfter && !seen.has(cur.name)) {
    seen.add(cur.name)
    if (names.has(cur.flowAfter)) return true
    cur = byName.get(cur.flowAfter)
  }
  return false
}

/**
 * Put an element at a drawn position. A flowing element stores the vertical
 * distance as `flowGap` (never below its anchor) and keeps `position.y`.
 */
export const placeAt = (
  el: TemplateElement,
  x: number,
  y: number,
  layout: Layout,
  els: TemplateElement[],
): TemplateElement => {
  const anchor = el.flowAfter
    ? els.find((a) => a.name === el.flowAfter)
    : undefined
  const anchorAt = anchor ? layout.get(anchor.name) : undefined
  if (anchor && anchorAt) {
    const bottom = anchorAt.y + displayHeight(anchor)
    return {
      ...el,
      flowGap: Math.max(0, round(y - bottom)),
      position: { ...el.position, x: round(x) },
    }
  }
  return { ...el, position: { x: round(x), y: round(y) } }
}

/** Copies of the elements with `position` set to where they are drawn. */
export const withLayoutPositions = (els: TemplateElement[], layout: Layout) =>
  els.map((el) => ({ ...el, position: layout.get(el.name) ?? el.position }))

export const snap = (value: number, step: number) =>
  step > 0 ? Number((Math.round(value / step) * step).toFixed(2)) : round(value)

export type AlignMode =
  'bottom' | 'center' | 'left' | 'middle' | 'right' | 'top'

/** Align several elements to the selection's bounds (or the page for one). */
export const alignElements = (
  els: TemplateElement[],
  mode: AlignMode,
  page: { height: number; width: number },
): Map<string, { x: number; y: number }> => {
  const result = new Map<string, { x: number; y: number }>()
  if (!els.length) return result
  const boxes = els.map((el) => ({
    el,
    h: displayHeight(el),
    w: Number(el.width) || 0,
    x: el.position.x,
    y: el.position.y,
  }))
  const single = boxes.length === 1
  const left = single ? 0 : Math.min(...boxes.map((b) => b.x))
  const top = single ? 0 : Math.min(...boxes.map((b) => b.y))
  const right = single ? page.width : Math.max(...boxes.map((b) => b.x + b.w))
  const bottom = single ? page.height : Math.max(...boxes.map((b) => b.y + b.h))
  for (const b of boxes) {
    let { x, y } = b
    if (mode === 'left') x = left
    if (mode === 'right') x = right - b.w
    if (mode === 'center') x = (left + right) / 2 - b.w / 2
    if (mode === 'top') y = top
    if (mode === 'bottom') y = bottom - b.h
    if (mode === 'middle') y = (top + bottom) / 2 - b.h / 2
    result.set(b.el.name, { x: round(x), y: round(y) })
  }
  return result
}

/** Spread 3+ elements evenly along one axis. */
export const distributeElements = (
  els: TemplateElement[],
  axis: 'horizontal' | 'vertical',
): Map<string, { x: number; y: number }> => {
  const result = new Map<string, { x: number; y: number }>()
  if (els.length < 3) return result
  const key = axis === 'horizontal' ? 'x' : 'y'
  const size = (el: TemplateElement) =>
    axis === 'horizontal' ? Number(el.width) || 0 : displayHeight(el)
  const sorted = [...els].sort((a, b) => a.position[key] - b.position[key])
  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  const span = last.position[key] + size(last) - first.position[key]
  const used = sorted.reduce((sum, el) => sum + size(el), 0)
  const gap = (span - used) / (sorted.length - 1)
  let cursor = first.position[key]
  for (const el of sorted) {
    const pos = { ...el.position, [key]: round(cursor) }
    result.set(el.name, pos)
    cursor += size(el) + gap
  }
  return result
}

/** Balance column widths so they add up to 100. */
export const evenWidths = (count: number) => {
  if (count <= 0) return []
  const base = Number((100 / count).toFixed(2))
  const widths = Array.from({ length: count }, () => base)
  widths[count - 1] = Number((100 - base * (count - 1)).toFixed(2))
  return widths
}

export const ELEMENT_ICONS: Record<string, string> = {
  container: 'lucide:layout-list',
  image: 'lucide:image',
  line: 'lucide:minus',
  multiLineText: 'lucide:align-left',
  rectangle: 'lucide:square',
  smartText: 'lucide:text-cursor-input',
  table: 'lucide:table',
  text: 'lucide:type',
}

export const PRESET_ICONS: Record<PresetKind, string> = {
  footer: 'lucide:panel-bottom',
  headerBand: 'lucide:panel-top',
  labelValue: 'lucide:tag',
  notesBox: 'lucide:sticky-note',
  signature: 'lucide:signature',
  watermark: 'lucide:droplet',
}

/** Text shown for a Smart Text: fixed parts as typed, fields as {Label}. */
export const smartTextPreview = (
  el: TemplateElement,
  fields: WorkflowField[] = [],
) => {
  const parts: SmartPart[] = Array.isArray(el.parts) ? el.parts : []
  return parts
    .map((p) => {
      if (p?.kind !== 'field') return String(p?.value ?? '')
      const field = fields.find((f) => f.id === p.sourceFieldId)
      return `{${field?.label || p.dataKey || ''}}`
    })
    .join('')
}

/** Text elements whose content is typed in (not from the request). */
export const isTypedText = (el: TemplateElement | undefined) =>
  !!el && el.type === 'text' && !isDataBound(el)

const label = (
  name: string,
  content: string,
  x: number,
  y: number,
  width: number,
  extra: Partial<TemplateElement> = {},
): TemplateElement => ({
  content,
  fontColor: '#6B7C8F',
  fontName: 'Helvetica-Bold',
  fontSize: 7.5,
  height: 5,
  name,
  position: { x, y },
  readOnly: true,
  type: 'text',
  width,
  ...extra,
})

/**
 * Elements for an Advanced Component. Each is a plain element the PDF
 * renderer already draws (text, image, line, rectangle), named uniquely.
 */
export const createPreset = (
  kind: PresetKind,
  at: { x: number; y: number },
  page: TemplateElement[],
  pageSize: { height: number; width: number },
  names: Record<string, string>,
): TemplateElement[] => {
  const x = round(at.x)
  const y = round(at.y)
  const out: TemplateElement[] = []
  const add = (el: TemplateElement) => {
    out.push({ ...el, name: uniqueName(el.name, [...page, ...out]) })
    return out[out.length - 1]
  }
  switch (kind) {
    case 'labelValue': {
      add(label(names.label, names.labelText, x, y, 30))
      add({
        content: '',
        fontColor: '#26384A',
        fontName: 'Helvetica',
        fontSize: 9,
        height: 5,
        name: names.value,
        position: { x: x + 32, y },
        type: 'text',
        width: 55,
      })
      break
    }
    case 'notesBox': {
      const head = add(
        label(names.notesLabel, names.notesLabel, x, y, 120, {
          fontColor: '#1F3A5F',
          fontSize: 8,
        }),
      )
      add({
        boxBackgroundColor: '#F4F6F9',
        boxBorderColor: '#DDE3EC',
        boxed: true,
        boxPadding: 4,
        content: '',
        dynamicHeight: true,
        flowAfter: head.name,
        flowGap: 2,
        fontColor: '#333333',
        fontName: 'Helvetica',
        fontSize: 8,
        height: 25,
        lineHeight: 1.15,
        name: names.notes,
        position: { x, y: 0 },
        type: 'text',
        verticalAlignment: 'top',
        width: 120,
      })
      break
    }
    case 'signature': {
      add({
        height: 18,
        name: names.signature,
        position: { x, y },
        type: 'image',
        width: 55,
      })
      add({
        color: '#64748B',
        height: 1,
        lineWidth: 0.75,
        name: names.signatureLine,
        position: { x, y: y + 18.5 },
        type: 'line',
        width: 55,
      })
      add(
        label(names.signatureLabel, names.signatureText, x, y + 20.5, 55, {
          fontName: 'Helvetica',
          fontSize: 7,
        }),
      )
      break
    }
    case 'headerBand': {
      add({
        backgroundColor: '#102C47',
        height: 22,
        keepOnEveryPage: true,
        name: names.headerBand,
        position: { x: 0, y: 0 },
        type: 'rectangle',
        width: pageSize.width,
      })
      add(
        label(
          names.headerTitle,
          names.headerTitleText,
          16,
          6.5,
          pageSize.width - 32,
          {
            fontColor: '#FFFFFF',
            fontSize: 16,
            height: 9,
            keepOnEveryPage: true,
          },
        ),
      )
      break
    }
    case 'footer': {
      const top = pageSize.height - 14
      add({
        color: '#D7E1EB',
        height: 1,
        keepOnEveryPage: true,
        name: names.footerLine,
        position: { x: 16, y: top },
        type: 'line',
        width: pageSize.width - 32,
      })
      add(
        label(names.footerLeft, names.footerLeftText, 16, top + 2.5, 100, {
          fontColor: '#102C47',
          fontSize: 7,
          keepOnEveryPage: true,
        }),
      )
      add(
        label(
          names.footerRight,
          names.footerRightText,
          pageSize.width - 16 - 70,
          top + 2.5,
          70,
          {
            alignment: 'right',
            fontColor: '#64748B',
            fontName: 'Helvetica',
            fontSize: 7,
            keepOnEveryPage: true,
          },
        ),
      )
      break
    }
    case 'watermark': {
      add(
        label(
          names.watermark,
          names.watermarkText,
          pageSize.width / 2 - 85,
          pageSize.height / 2 - 15,
          170,
          {
            alignment: 'center',
            fontColor: '#94A3B8',
            fontSize: 80,
            height: 30,
            keepOnEveryPage: true,
            opacity: 0.15,
            rotate: -30,
            verticalAlignment: 'middle',
          },
        ),
      )
      break
    }
  }
  return out
}

// --- tables ----------------------------------------------------------------
// The renderer sizes a row as font size x line height plus 3.5pt padding
// above and below, and ignores lineHeight once a table has 6+ columns.

export const TABLE_CELL_PAD_PT = 3.5

export const tableColumnCount = (el: TemplateElement) =>
  Array.isArray(el.head) ? el.head.length : 0

/** Row height in mm for a font size (pt) and line height. */
export const tableRowHeight = (fontSize: number, lineHeight: number) =>
  (fontSize * lineHeight + TABLE_CELL_PAD_PT * 2) * PT_TO_MM

export const tableRowHeights = (el: TemplateElement) => {
  const headSize = Number(el.headStyles?.fontSize) || 9
  const bodySize = Number(el.bodyStyles?.fontSize) || 9
  const headLh = Number(el.headStyles?.lineHeight) || 1.15
  const bodyLh = Number(el.bodyStyles?.lineHeight) || 1.15
  return {
    body: tableRowHeight(bodySize, bodyLh),
    head: el.showHead === false ? 0 : tableRowHeight(headSize, headLh),
  }
}

/** Line height that gives a row of `rowMm` for a font size (pt). */
export const lineHeightForRow = (rowMm: number, fontSize: number) => {
  const lh = (rowMm / PT_TO_MM - TABLE_CELL_PAD_PT * 2) / (fontSize || 9)
  return Number(Math.min(4, Math.max(0.9, lh)).toFixed(2))
}

/** Rows typed into a static table (stored as JSON in `content`). */
export const getTableRows = (el: TemplateElement): string[][] => {
  let raw: unknown = el.content
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return []
    }
  }
  if (!Array.isArray(raw)) return []
  const cols = tableColumnCount(el)
  return raw
    .filter((row) => Array.isArray(row))
    .map((row: unknown[]) =>
      Array.from({ length: cols }, (_, i) => String(row[i] ?? '')),
    )
}

export const setTableRows = (
  el: TemplateElement,
  rows: string[][],
): TemplateElement => ({ ...el, content: JSON.stringify(rows) })

/** Rows drawn on the canvas: typed rows, or two sample rows when bound. */
export const tableDisplayRowCount = (el: TemplateElement) =>
  isDataBound(el) ? 2 : Math.max(1, getTableRows(el).length)

const withWidths = (el: TemplateElement): number[] => {
  const count = tableColumnCount(el)
  const widths = Array.isArray(el.headWidthPercentages)
    ? el.headWidthPercentages.map((w: unknown) => Number(w) || 0)
    : []
  return widths.length === count ? widths : evenWidths(count)
}

/** Insert a column at `at` (end by default); others shrink to make room. */
export const addTableColumn = (
  el: TemplateElement,
  headLabel: string,
  at = tableColumnCount(el),
): TemplateElement => {
  const head: string[] = Array.isArray(el.head) ? [...el.head] : []
  const columns: string[] = Array.isArray(el.columns)
    ? [...el.columns]
    : [...head]
  const widths = withWidths(el)
  const n = head.length + 1
  let key = `Column${n}`
  let k = n
  while (columns.includes(key)) key = `Column${++k}`
  const share = Number((100 / n).toFixed(2))
  const scaled = widths.map((w) =>
    Number(((w * (100 - share)) / 100).toFixed(2)),
  )
  head.splice(at, 0, headLabel)
  columns.splice(at, 0, key)
  scaled.splice(at, 0, share)
  const next: TemplateElement = {
    ...el,
    columns,
    head,
    headWidthPercentages: fixTotal(scaled),
  }
  if (!isDataBound(el)) {
    return setTableRows(
      next,
      getTableRows(el).map((row) => {
        const r = [...row]
        r.splice(at, 0, '')
        return r
      }),
    )
  }
  return next
}

export const removeTableColumn = (
  el: TemplateElement,
  index: number,
): TemplateElement => {
  const count = tableColumnCount(el)
  if (count <= 1) return el
  const rows = getTableRows(el)
  const widths = withWidths(el)
  const removed = widths[index] || 0
  const rest = widths.filter((_, i) => i !== index)
  const sum = rest.reduce((a, b) => a + b, 0) || 1
  const next: TemplateElement = {
    ...el,
    columns: (Array.isArray(el.columns) ? el.columns : el.head).filter(
      (_: unknown, i: number) => i !== index,
    ),
    head: el.head.filter((_: unknown, i: number) => i !== index),
    headWidthPercentages: fixTotal(
      rest.map((w) => Number((w + (removed * w) / sum).toFixed(2))),
    ),
  }
  if (!isDataBound(el)) {
    return setTableRows(
      next,
      rows.map((row) => row.filter((_, i) => i !== index)),
    )
  }
  return next
}

export const addTableRow = (el: TemplateElement, at?: number) => {
  const rows = getTableRows(el)
  const blank = Array.from({ length: tableColumnCount(el) }, () => '')
  rows.splice(at ?? rows.length, 0, blank)
  return setTableRows(el, rows)
}

export const removeTableRow = (el: TemplateElement, index: number) =>
  setTableRows(
    el,
    getTableRows(el).filter((_, i) => i !== index),
  )

export const setTableCell = (
  el: TemplateElement,
  row: number,
  col: number,
  value: string,
) => {
  if (row < 0) {
    const head = [...(el.head || [])]
    head[col] = value
    return { ...el, head }
  }
  const rows = getTableRows(el)
  if (!rows[row]) return el
  rows[row] = [...rows[row]]
  rows[row][col] = value
  return setTableRows(el, rows)
}

/** Move the border after column `index` by `deltaPct`; the neighbour absorbs it. */
export const resizeTableColumn = (
  widths: number[],
  index: number,
  deltaPct: number,
  minPct = 4,
) => {
  const next = [...widths]
  if (index < 0 || index >= next.length - 1) return next
  const pair = next[index] + next[index + 1]
  const left = Math.min(pair - minPct, Math.max(minPct, next[index] + deltaPct))
  next[index] = Number(left.toFixed(2))
  next[index + 1] = Number((pair - left).toFixed(2))
  return next
}

const fixTotal = (widths: number[]) => {
  if (!widths.length) return widths
  const sum = widths.reduce((a, b) => a + b, 0)
  const out = [...widths]
  out[out.length - 1] = Number((out[out.length - 1] + 100 - sum).toFixed(2))
  return out
}

// --- wrapped text in table cells -----------------------------------------
// The renderer wraps cell text and grows the row, so the canvas estimates
// the same: average Helvetica glyph ~0.55em, 4pt padding left and right.

const AVG_CHAR_EM = 0.55
export const TABLE_CELL_PAD_X_PT = 4

/** Lines a text needs in a cell `widthMm` wide at `fontSize` pt. */
export const estimateLines = (
  text: string,
  widthMm: number,
  fontSize: number,
) => {
  if (!text) return 1
  const usable = Math.max(1, widthMm - TABLE_CELL_PAD_X_PT * 2 * PT_TO_MM)
  const perLine = Math.max(
    1,
    Math.floor(usable / (fontSize * PT_TO_MM * AVG_CHAR_EM)),
  )
  return text
    .split('\n')
    .reduce((n, part) => n + Math.max(1, Math.ceil(part.length / perLine)), 0)
}

/** Header height and each body row's height (mm), with wrapped text. */
export const tableLayout = (el: TemplateElement) => {
  const { body, head } = tableRowHeights(el)
  const count = tableColumnCount(el)
  const pct: number[] =
    Array.isArray(el.headWidthPercentages) &&
    el.headWidthPercentages.length === count
      ? el.headWidthPercentages.map((w: unknown) => Number(w) || 0)
      : evenWidths(count)
  const colMm = pct.map((w) => ((Number(el.width) || 0) * w) / 100)
  const grow = (
    texts: string[],
    base: number,
    style: Record<string, unknown> | undefined,
  ) => {
    const size = Number(style?.fontSize) || 9
    const lh = Number(style?.lineHeight) || 1.15
    const lines = Math.max(
      1,
      ...texts.map((text, i) => estimateLines(text, colMm[i] || 0, size)),
    )
    return base + (lines - 1) * size * lh * PT_TO_MM
  }
  const headTexts: string[] = Array.isArray(el.head) ? el.head.map(String) : []
  const rows = isDataBound(el)
    ? [body, body]
    : (() => {
        const typed = getTableRows(el)
        return typed.length
          ? typed.map((row) => grow(row, body, el.bodyStyles))
          : [body]
      })()
  return {
    head: el.showHead === false ? 0 : grow(headTexts, head, el.headStyles),
    rows,
  }
}

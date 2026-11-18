import pixelmatch from 'pixelmatch'
import type { ComparableDocument } from './comparableDocument'
import type {
  AlignmentAnchor,
  DocumentChange,
  ExtractedDocument,
  HighlightRect,
  ReviewReason,
} from './types'

/**
 * Image comparison for pages without text (scans, photos, image files), done in the browser
 * with pixelmatch. Each page pair is drawn at the same width, compared pixel by pixel, and the
 * changed pixels are grouped into regions. A region is "added" when Doc 1 is blank there,
 * "removed" when Doc 2 is blank there, otherwise "modified". No OCR: text values are not known,
 * so every visual change is marked for review and shows image crops instead.
 */

/** Width both pages are drawn at before comparing (pixels). */
const COMPARE_WIDTH = 900
/** Grid cell (pixels) used to group changed pixels into regions. */
const CELL = 10
/** Changed pixels a cell needs before it counts (filters scan noise). */
const MIN_CELL_PIXELS = 4
/** Cells this close (in cells) join the same region, so a changed word is one box. */
const JOIN_DISTANCE = 2
/** Pages changed over more than this share are reported as one whole-page change. */
const WHOLE_PAGE_SHARE = 0.5
/** …or when more than this share of the page's content changed (a different page). */
const WHOLE_CONTENT_SHARE = 0.6
const MAX_REGIONS_PER_PAGE = 60

/** Grid cells that hold content (dark pixels) in either image. */
const inkCellCount = (
  dataA: Uint8ClampedArray,
  dataB: Uint8ClampedArray,
  width: number,
  height: number,
  cols: number,
) => {
  const ink = new Uint8Array(cols * Math.ceil(height / CELL))
  for (let y = 0; y < height; y += 2) {
    const rowBase = Math.floor(y / CELL) * cols
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4
      const dark =
        0.299 * dataA[i] + 0.587 * dataA[i + 1] + 0.114 * dataA[i + 2] < 200 ||
        0.299 * dataB[i] + 0.587 * dataB[i + 1] + 0.114 * dataB[i + 2] < 200
      if (dark) ink[rowBase + Math.floor(x / CELL)] = 1
    }
  }
  return ink.reduce((sum, value) => sum + value, 0)
}
/** Below this share of dark pixels an area counts as blank. */
const BLANK_INK = 0.004
const CROP_MAX_WIDTH = 280
const CROP_MAX_HEIGHT = 170

type Box = { x0: number; x1: number; y0: number; y1: number }

const drawPage = async (
  doc: ComparableDocument,
  page: number,
  pageWidth: number,
) => {
  const canvas = document.createElement('canvas')
  const scale = COMPARE_WIDTH / pageWidth
  if (!doc.renderPage) throw new Error('no renderer')
  await doc.renderPage(page, canvas, scale).promise
  return { canvas, scale }
}

/** Both pages on white canvases of the same size. */
const composite = (
  source: HTMLCanvasElement,
  width: number,
  height: number,
) => {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(source, 0, 0, width, (source.height * width) / source.width)
  return { canvas, context }
}

const changedCells = (
  mask: Uint8ClampedArray,
  width: number,
  height: number,
) => {
  const cols = Math.ceil(width / CELL)
  const rows = Math.ceil(height / CELL)
  const counts = new Uint16Array(cols * rows)
  for (let y = 0; y < height; y++) {
    const rowBase = Math.floor(y / CELL) * cols
    for (let x = 0; x < width; x++) {
      if (mask[(y * width + x) * 4 + 3] > 0)
        counts[rowBase + Math.floor(x / CELL)]++
    }
  }
  const changed = new Uint8Array(cols * rows)
  let total = 0
  counts.forEach((count, index) => {
    if (count >= MIN_CELL_PIXELS) {
      changed[index] = 1
      total++
    }
  })
  return { changed, cols, rows, total }
}

/** Group changed cells that are within `join` cells of each other into boxes (pixels). */
const groupCells = (
  changed: Uint8Array,
  cols: number,
  rows: number,
  join: number,
): Box[] => {
  const seen = new Uint8Array(changed.length)
  const boxes: Box[] = []
  for (let start = 0; start < changed.length; start++) {
    if (!changed[start] || seen[start]) continue
    const queue = [start]
    seen[start] = 1
    const box = { x0: cols, x1: 0, y0: rows, y1: 0 }
    while (queue.length) {
      const cell = queue.pop()!
      const cx = cell % cols
      const cy = Math.floor(cell / cols)
      box.x0 = Math.min(box.x0, cx)
      box.x1 = Math.max(box.x1, cx)
      box.y0 = Math.min(box.y0, cy)
      box.y1 = Math.max(box.y1, cy)
      for (let dy = -join; dy <= join; dy++) {
        const ny = cy + dy
        if (ny < 0 || ny >= rows) continue
        for (let dx = -join; dx <= join; dx++) {
          const nx = cx + dx
          if (nx < 0 || nx >= cols) continue
          const next = ny * cols + nx
          if (changed[next] && !seen[next]) {
            seen[next] = 1
            queue.push(next)
          }
        }
      }
    }
    boxes.push({
      x0: box.x0 * CELL,
      x1: (box.x1 + 1) * CELL,
      y0: box.y0 * CELL,
      y1: (box.y1 + 1) * CELL,
    })
  }
  return boxes
}

const inkShare = (data: Uint8ClampedArray, width: number, box: Box) => {
  let dark = 0
  let total = 0
  for (let y = box.y0; y < box.y1; y += 2) {
    for (let x = box.x0; x < box.x1; x += 2) {
      const i = (y * width + x) * 4
      const luminance =
        0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      if (luminance < 200) dark++
      total++
    }
  }
  return total ? dark / total : 0
}

const crop = (source: HTMLCanvasElement, box: Box) => {
  const pad = 8
  const x = Math.max(0, box.x0 - pad)
  const y = Math.max(0, box.y0 - pad)
  const w = Math.min(source.width - x, box.x1 - box.x0 + pad * 2)
  const h = Math.min(source.height - y, box.y1 - box.y0 + pad * 2)
  if (w <= 0 || h <= 0) return undefined
  const ratio = Math.min(1, CROP_MAX_WIDTH / w, CROP_MAX_HEIGHT / h)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * ratio))
  canvas.height = Math.max(1, Math.round(h * ratio))
  canvas
    .getContext('2d')
    ?.drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.85)
}

const pageThumbnail = async (
  doc: ComparableDocument,
  page: number,
  pageWidth: number,
) => {
  const { canvas } = await drawPage(doc, page, pageWidth)
  return crop(canvas, {
    x0: 8,
    x1: canvas.width - 8,
    y0: 8,
    y1: canvas.height - 8,
  })
}

const toRect = (
  box: Box,
  scale: number,
  page: number,
  pageHeight: number,
  changeId: string,
  kind: HighlightRect['kind'],
): HighlightRect => {
  const y = Math.min(box.y0 / scale, Math.max(0, pageHeight - 4))
  return {
    changeId,
    h: Math.max(4, Math.min(box.y1 / scale, pageHeight) - y),
    kind,
    page,
    w: (box.x1 - box.x0) / scale,
    x: box.x0 / scale,
    y,
  }
}

const baseChange = (
  id: string,
): Omit<
  DocumentChange,
  'anchorA' | 'anchorB' | 'pagesA' | 'pagesB' | 'rectsA' | 'rectsB' | 'type'
> => ({
  category: 'visual',
  field: null,
  id,
  inTable: false,
  newContext: '',
  newText: '',
  number: 0,
  oldContext: '',
  oldText: '',
  reviewReasons: ['visual'],
  reviewRequired: true,
  section: null,
})

export type VisualPair = {
  a: null | number
  b: null | number
  /**
   * Page with text on both sides: its text is compared as text, so only report changed areas
   * with no text in them (lines, boxes, borders, colours, images).
   */
  graphicsOnly?: boolean
}

/** Text boxes of a page, slightly enlarged (anti-aliasing around glyphs). */
const textBoxesOn = (doc: ExtractedDocument, page: number) =>
  doc.tokens
    .filter((token) => token.page === page)
    .map((token) => ({
      x0: token.x - 2,
      x1: token.x + token.w + 2,
      y0: token.y - 2,
      y1: token.y + token.h + 2,
    }))

const overlapsAny = (
  rect: { h: number; w: number; x: number; y: number },
  boxes: Array<{ x0: number; x1: number; y0: number; y1: number }>,
) =>
  boxes.some(
    (box) =>
      rect.x < box.x1 &&
      rect.x + rect.w > box.x0 &&
      rect.y < box.y1 &&
      rect.y + rect.h > box.y0,
  )

export const compareVisually = async (
  a: ComparableDocument,
  b: ComparableDocument,
  docA: ExtractedDocument,
  docB: ExtractedDocument,
  pairs: VisualPair[],
  options: {
    signal?: AbortSignal
    onPageDone?: () => void
  } = {},
): Promise<{
  alignment: AlignmentAnchor[]
  changes: DocumentChange[]
  /** Per compared page pair: share of content unchanged (0 for added/removed pages). */
  pageSimilarity: number[]
}> => {
  const changes: DocumentChange[] = []
  const pageSimilarity: number[] = []
  const alignment: AlignmentAnchor[] = []
  let counter = 0
  const nextId = () => `visual-${++counter}`

  for (const pair of pairs) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const pageA = pair.a ? docA.pages[pair.a - 1] : null
    const pageB = pair.b ? docB.pages[pair.b - 1] : null

    if (!pageA && pageB) {
      const id = nextId()
      const last = docA.pages[docA.pages.length - 1]
      changes.push({
        ...baseChange(id),
        anchorA: { page: last?.page ?? 1, y: last?.height ?? 0 },
        anchorB: { page: pageB.page, y: 0 },
        category: 'page',
        newImage: await pageThumbnail(b, pageB.page, pageB.width),
        pagesA: [last?.page ?? 1],
        pagesB: [pageB.page],
        rectsA: [],
        rectsB: [
          {
            changeId: id,
            h: pageB.height,
            kind: 'added',
            page: pageB.page,
            w: pageB.width,
            x: 0,
            y: 0,
          },
        ],
        reviewReasons: ['pageAdded'],
        type: 'added',
      })
      pageSimilarity.push(0)
      options.onPageDone?.()
      continue
    }
    if (pageA && !pageB) {
      const id = nextId()
      const last = docB.pages[docB.pages.length - 1]
      changes.push({
        ...baseChange(id),
        anchorA: { page: pageA.page, y: 0 },
        anchorB: { page: last?.page ?? 1, y: last?.height ?? 0 },
        category: 'page',
        oldImage: await pageThumbnail(a, pageA.page, pageA.width),
        pagesA: [pageA.page],
        pagesB: [last?.page ?? 1],
        rectsA: [
          {
            changeId: id,
            h: pageA.height,
            kind: 'removed',
            page: pageA.page,
            w: pageA.width,
            x: 0,
            y: 0,
          },
        ],
        rectsB: [],
        reviewReasons: ['pageRemoved'],
        type: 'removed',
      })
      pageSimilarity.push(0)
      options.onPageDone?.()
      continue
    }
    if (!pageA || !pageB) continue

    alignment.push({
      a: { page: pageA.page, y: 0 },
      b: { page: pageB.page, y: 0 },
    })
    const [renderA, renderB] = await Promise.all([
      drawPage(a, pageA.page, pageA.width),
      drawPage(b, pageB.page, pageB.width),
    ])
    const width = COMPARE_WIDTH
    const height = Math.max(
      Math.round((renderA.canvas.height * width) / renderA.canvas.width),
      Math.round((renderB.canvas.height * width) / renderB.canvas.width),
    )
    const left = composite(renderA.canvas, width, height)
    const right = composite(renderB.canvas, width, height)
    const dataA = left.context.getImageData(0, 0, width, height).data
    const dataB = right.context.getImageData(0, 0, width, height).data
    const mask = new Uint8ClampedArray(width * height * 4)
    pixelmatch(dataA, dataB, mask, width, height, {
      diffMask: true,
      includeAA: false,
      threshold: 0.12,
    })

    const cells = changedCells(mask, width, height)
    const share = cells.total / (cells.cols * cells.rows)
    // Share of the cells with content (in either version) that changed: a text page and a
    // different scan are mostly white space, so the plain area share alone misses that.
    const contentCells = inkCellCount(dataA, dataB, width, height, cells.cols)
    const contentShare = cells.total / Math.max(1, contentCells)
    // Text pages get their similarity from the text comparison.
    if (!pair.graphicsOnly)
      pageSimilarity.push(Math.max(0, 1 - Math.min(1, contentShare)))
    let boxes: Box[]
    let wholePage = false
    if (
      share > WHOLE_PAGE_SHARE ||
      (contentShare > WHOLE_CONTENT_SHARE && cells.total > 40)
    ) {
      wholePage = true
      boxes = [{ x0: 0, x1: width, y0: 0, y1: height }]
    } else {
      boxes = groupCells(cells.changed, cells.cols, cells.rows, JOIN_DISTANCE)
      if (boxes.length > MAX_REGIONS_PER_PAGE)
        boxes = groupCells(
          cells.changed,
          cells.cols,
          cells.rows,
          JOIN_DISTANCE * 3,
        )
    }
    // A text page that differs almost everywhere is a layout change the text and formatting
    // results already describe; image regions would only repeat them.
    if (pair.graphicsOnly && wholePage) boxes = []
    boxes.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0)
    const textA = pair.graphicsOnly ? textBoxesOn(docA, pageA.page) : []
    const textB = pair.graphicsOnly ? textBoxesOn(docB, pageB.page) : []

    // Both pages were drawn COMPARE_WIDTH wide: composite pixels → each document's page units.
    const scaleA = width / pageA.width
    const scaleB = width / pageB.width

    for (const box of boxes) {
      if (pair.graphicsOnly) {
        // Skip specks, and anything touching text (covered by the text comparison).
        if ((box.x1 - box.x0) * (box.y1 - box.y0) < CELL * CELL * 3) continue
        const areaA = {
          h: (box.y1 - box.y0) / scaleA,
          w: (box.x1 - box.x0) / scaleA,
          x: box.x0 / scaleA,
          y: box.y0 / scaleA,
        }
        const areaB = {
          h: (box.y1 - box.y0) / scaleB,
          w: (box.x1 - box.x0) / scaleB,
          x: box.x0 / scaleB,
          y: box.y0 / scaleB,
        }
        if (overlapsAny(areaA, textA) || overlapsAny(areaB, textB)) continue
      }
      const id = nextId()
      const inkA = inkShare(dataA, width, box)
      const inkB = inkShare(dataB, width, box)
      const type: DocumentChange['type'] =
        inkA < BLANK_INK && inkB >= BLANK_INK
          ? 'added'
          : inkB < BLANK_INK && inkA >= BLANK_INK
            ? 'removed'
            : 'modified'
      const reasons: ReviewReason[] = wholePage
        ? ['visual', 'lowConfidence']
        : ['visual']
      const rectA = toRect(
        box,
        scaleA,
        pageA.page,
        pageA.height,
        id,
        type === 'added' ? 'marker' : type,
      )
      const rectB = toRect(
        box,
        scaleB,
        pageB.page,
        pageB.height,
        id,
        type === 'removed' ? 'marker' : type,
      )
      changes.push({
        ...baseChange(id),
        anchorA: { page: pageA.page, y: rectA.y },
        anchorB: { page: pageB.page, y: rectB.y },
        newImage: type === 'removed' ? undefined : crop(right.canvas, box),
        oldImage: type === 'added' ? undefined : crop(left.canvas, box),
        pagesA: [pageA.page],
        pagesB: [pageB.page],
        rectsA: [rectA],
        rectsB: [rectB],
        reviewReasons: reasons,
        type,
      })
    }

    for (const canvas of [
      renderA.canvas,
      renderB.canvas,
      left.canvas,
      right.canvas,
    ]) {
      canvas.width = 0
      canvas.height = 0
    }
    options.onPageDone?.()
  }
  return { alignment, changes, pageSimilarity }
}

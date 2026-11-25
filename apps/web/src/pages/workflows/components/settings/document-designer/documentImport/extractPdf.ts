/* eslint-disable @typescript-eslint/no-explicit-any -- pdf.js operator arguments and page objects are untyped */
/**
 * Reads a PDF with pdf.js in the browser: text with its position, font,
 * size and colour; filled and stroked boxes; horizontal and vertical rules;
 * embedded pictures; and vector art (cut from a rendering of the page).
 * Pages with no real text (scans) go to the image analyser instead.
 */
import type { PDFPageProxy } from 'pdfjs-dist'
import { analyseImage } from './analyseImage'
import {
  familyFromFontName,
  normalizeHex,
  type RawImage,
  type RawPage,
  type RawRect,
  type RawSegment,
  type RawText,
  rgbToHex,
} from './buildTemplate'
import {
  context2d,
  cropCanvas,
  makeCanvas,
  MM_PER_PT,
  nextFrame,
  toDataUrl,
} from './imageUtils'

const PDF_WORKER_URL = new URL(
  'pdfjs-dist/build/pdf.worker.min.js',
  import.meta.url,
).toString()

type PdfJs = typeof import('pdfjs-dist')
let pdfjsPromise: null | Promise<PdfJs> = null

const loadPdfJs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((mod) => {
      const pdfjs = mod as PdfJs
      if (pdfjs.GlobalWorkerOptions)
        pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL
      return pdfjs
    })
  }
  return pdfjsPromise
}

export interface PdfProgress {
  (info: { page: number; pages: number; phase: 'ocr' | 'read' }): void
}

type Matrix = number[]
const multiply = (m1: Matrix, m2: Matrix): Matrix => [
  m1[0] * m2[0] + m1[2] * m2[1],
  m1[1] * m2[0] + m1[3] * m2[1],
  m1[0] * m2[2] + m1[2] * m2[3],
  m1[1] * m2[2] + m1[3] * m2[3],
  m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
  m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
]
const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
]

const colorArg = (args: any[]): string => {
  if (typeof args?.[0] === 'string') return normalizeHex(args[0])
  if (args?.length >= 3) return rgbToHex(args[0], args[1], args[2])
  return '#000000'
}

interface Box {
  x0: number
  x1: number
  y0: number
  y1: number
}
const boxOf = (pts: [number, number][]): Box => ({
  x0: Math.min(...pts.map((p) => p[0])),
  x1: Math.max(...pts.map((p) => p[0])),
  y0: Math.min(...pts.map((p) => p[1])),
  y1: Math.max(...pts.map((p) => p[1])),
})

interface Glyph {
  ch: string
  color: string
  invisible: boolean
}

interface SubPath {
  closed: boolean
  curved: boolean
  pts: [number, number][]
  rect?: boolean
}

const isAxisRect = (pts: [number, number][]) => {
  const uniq = pts.filter(
    (p, i) =>
      i === 0 ||
      Math.abs(p[0] - pts[i - 1][0]) > 0.01 ||
      Math.abs(p[1] - pts[i - 1][1]) > 0.01,
  )
  if (
    uniq.length === 5 &&
    Math.abs(uniq[0][0] - uniq[4][0]) < 0.01 &&
    Math.abs(uniq[0][1] - uniq[4][1]) < 0.01
  )
    uniq.pop()
  if (uniq.length !== 4) return false
  const xs = new Set(uniq.map((p) => p[0].toFixed(1)))
  const ys = new Set(uniq.map((p) => p[1].toFixed(1)))
  return xs.size === 2 && ys.size === 2
}

/** Overlapping or touching boxes become one. */
const mergeBoxes = (boxes: Box[], pad: number) => {
  const out = boxes.map((b) => ({ ...b }))
  let changed = true
  while (changed) {
    changed = false
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]
        const b = out[j]
        if (
          a.x0 - pad <= b.x1 &&
          b.x0 - pad <= a.x1 &&
          a.y0 - pad <= b.y1 &&
          b.y0 - pad <= a.y1
        ) {
          a.x0 = Math.min(a.x0, b.x0)
          a.y0 = Math.min(a.y0, b.y0)
          a.x1 = Math.max(a.x1, b.x1)
          a.y1 = Math.max(a.y1, b.y1)
          out.splice(j, 1)
          changed = true
          j--
        }
      }
    }
  }
  return out
}

const imageObjToCanvas = (img: any): HTMLCanvasElement | null => {
  if (!img || !img.width || !img.height) return null
  const canvas = makeCanvas(img.width, img.height)
  const ctx = context2d(canvas)
  if (img.bitmap) {
    ctx.drawImage(img.bitmap, 0, 0)
    return canvas
  }
  const data: Uint8Array | Uint8ClampedArray | undefined = img.data
  if (!data) return null
  const { height, width } = img
  const out = ctx.createImageData(width, height)
  const px = out.data
  if (img.kind === 3 && data.length >= width * height * 4) {
    px.set(data.subarray(0, width * height * 4))
  } else if (img.kind === 2 && data.length >= width * height * 3) {
    for (let i = 0, j = 0; i < width * height; i++, j += 3) {
      px[i * 4] = data[j]
      px[i * 4 + 1] = data[j + 1]
      px[i * 4 + 2] = data[j + 2]
      px[i * 4 + 3] = 255
    }
  } else if (img.kind === 1) {
    const rowBytes = (width + 7) >> 3
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1
        const v = bit ? 255 : 0
        const i = (y * width + x) * 4
        px[i] = v
        px[i + 1] = v
        px[i + 2] = v
        px[i + 3] = 255
      }
    }
  } else return null
  ctx.putImageData(out, 0, 0)
  return canvas
}

const getObj = (page: PDFPageProxy, id: string) =>
  new Promise<any>((resolve) => {
    const objs: any = id.startsWith('g_')
      ? (page as any).commonObjs
      : (page as any).objs
    const timer = setTimeout(() => resolve(null), 4000)
    try {
      objs.get(id, (value: any) => {
        clearTimeout(timer)
        resolve(value)
      })
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })

const fontInfo = (page: PDFPageProxy, fontName: string, styles: any) => {
  let font: any = null
  try {
    const common: any = (page as any).commonObjs
    if (common.has(fontName)) font = common.get(fontName)
  } catch {
    font = null
  }
  const name = String(font?.name || styles?.[fontName]?.fontFamily || '')
  const family = font?.isMonospace
    ? 'Courier'
    : font?.isSerifFont && !/sans/i.test(name)
      ? 'Times'
      : familyFromFontName(name)
  return {
    bold:
      !!font?.bold ||
      !!font?.black ||
      /bold|black|heavy|semibold|demi/i.test(name),
    family: family as RawText['family'],
    italic: !!font?.italic || /italic|oblique/i.test(name),
  }
}

/** One PDF page → what it contains, in millimetres. */
const readPage = async (
  pdfjs: PdfJs,
  page: PDFPageProxy,
): Promise<{ page: RawPage; scanned: boolean; texts: RawText[] }> => {
  const OPS: Record<string, number> = pdfjs.OPS as any
  const viewport = page.getViewport({ scale: 1 })
  const widthMm = viewport.width * MM_PER_PT
  const heightMm = viewport.height * MM_PER_PT
  const toMm = (p: [number, number]): [number, number] => [
    p[0] * MM_PER_PT,
    p[1] * MM_PER_PT,
  ]

  const opList = await page.getOperatorList()
  const content: any = await page.getTextContent()

  const rects: RawRect[] = []
  const segments: RawSegment[] = []
  const art: Box[] = []
  const pictures: { box: Box; id?: string; inline?: any }[] = []
  const glyphs: Glyph[] = []

  type State = {
    ctm: Matrix
    fill: string
    lineWidth: number
    stroke: string
    textMode: number
  }
  let state: State = {
    ctm: viewport.transform.slice(),
    fill: '#000000',
    lineWidth: 1,
    stroke: '#000000',
    textMode: 0,
  }
  const stack: State[] = []
  let path: SubPath[] = []

  const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))
  const rotated = (m: Matrix) =>
    Math.abs(m[1]) > 1e-3 * Math.abs(m[0]) + 1e-6 ||
    Math.abs(m[2]) > 1e-3 * Math.abs(m[3]) + 1e-6

  const addPathOps = (ops: number[], coords: number[]) => {
    let k = 0
    let current: SubPath | null = null
    const pt = (x: number, y: number) => apply(state.ctm, x, y)
    for (const op of ops) {
      if (op === OPS.rectangle) {
        const [x, y, w, h] = coords.slice(k, k + 4)
        k += 4
        const pts: [number, number][] = [
          pt(x, y),
          pt(x + w, y),
          pt(x + w, y + h),
          pt(x, y + h),
        ]
        path.push({
          closed: true,
          curved: false,
          pts,
          rect: !rotated(state.ctm),
        })
        current = null
      } else if (op === OPS.moveTo) {
        current = {
          closed: false,
          curved: false,
          pts: [pt(coords[k], coords[k + 1])],
        }
        path.push(current)
        k += 2
      } else if (op === OPS.lineTo) {
        if (!current) {
          current = { closed: false, curved: false, pts: [] }
          path.push(current)
        }
        current.pts.push(pt(coords[k], coords[k + 1]))
        k += 2
      } else if (op === OPS.curveTo) {
        if (current) {
          current.curved = true
          for (let i = 0; i < 6; i += 2)
            current.pts.push(pt(coords[k + i], coords[k + i + 1]))
        }
        k += 6
      } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
        if (current) {
          current.curved = true
          for (let i = 0; i < 4; i += 2)
            current.pts.push(pt(coords[k + i], coords[k + i + 1]))
        }
        k += 4
      } else if (op === OPS.closePath) {
        if (current) current.closed = true
      }
    }
  }

  const paint = (fill: boolean, stroke: boolean) => {
    const lw = Math.max(0.25, state.lineWidth * scaleOf(state.ctm))
    for (const sub of path) {
      if (sub.pts.length < 2) continue
      const mm = sub.pts.map(toMm)
      const box = boxOf(mm)
      const axisRect = sub.rect || (!sub.curved && isAxisRect(mm))
      if (axisRect) {
        const rect: RawRect = {
          height: box.y1 - box.y0,
          width: box.x1 - box.x0,
          x: box.x0,
          y: box.y0,
        }
        if (fill) rect.fill = state.fill
        if (stroke) {
          rect.stroke = state.stroke
          rect.strokeWidth = lw
        }
        if (rect.width < 0.05 && rect.height < 0.05) continue
        if (!fill && stroke && Math.min(rect.width, rect.height) < 0.3) {
          // A stroked hairline box is just a rule.
          const horizontal = rect.width >= rect.height
          const mid = horizontal
            ? rect.y + rect.height / 2
            : rect.x + rect.width / 2
          segments.push(
            horizontal
              ? {
                  color: state.stroke,
                  width: lw,
                  x1: box.x0,
                  x2: box.x1,
                  y1: mid,
                  y2: mid,
                }
              : {
                  color: state.stroke,
                  width: lw,
                  x1: mid,
                  x2: mid,
                  y1: box.y0,
                  y2: box.y1,
                },
          )
          continue
        }
        rects.push(rect)
        continue
      }
      if (sub.curved || fill) {
        if (box.x1 - box.x0 > 0.5 || box.y1 - box.y0 > 0.5) art.push(box)
        continue
      }
      // Stroked straight lines: keep the horizontal / vertical pieces.
      const pts = sub.closed ? [...mm, mm[0]] : mm
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1]
        const [bx, by] = pts[i]
        if (Math.abs(ay - by) < 0.15 && Math.abs(ax - bx) > 0.5) {
          segments.push({
            color: state.stroke,
            width: lw,
            x1: Math.min(ax, bx),
            x2: Math.max(ax, bx),
            y1: ay,
            y2: ay,
          })
        } else if (Math.abs(ax - bx) < 0.15 && Math.abs(ay - by) > 0.5) {
          segments.push({
            color: state.stroke,
            width: lw,
            x1: ax,
            x2: ax,
            y1: Math.min(ay, by),
            y2: Math.max(ay, by),
          })
        } else if (Math.hypot(ax - bx, ay - by) > 1) {
          art.push(boxOf([pts[i - 1], pts[i]]))
        }
      }
    }
    path = []
  }

  const textOps = new Set([
    OPS.showText,
    OPS.showSpacedText,
    OPS.nextLineShowText,
    OPS.nextLineSetSpacingShowText,
  ])
  const { argsArray, fnArray } = opList
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i]
    const args = argsArray[i] as any
    switch (fn) {
      case OPS.save:
        stack.push({ ...state, ctm: state.ctm.slice() })
        break
      case OPS.restore:
        state = stack.pop() || state
        break
      case OPS.transform:
        state.ctm = multiply(state.ctm, args)
        break
      case OPS.paintFormXObjectBegin:
        stack.push({ ...state, ctm: state.ctm.slice() })
        if (Array.isArray(args?.[0]) && args[0].length === 6)
          state.ctm = multiply(state.ctm, args[0])
        break
      case OPS.paintFormXObjectEnd:
        state = stack.pop() || state
        break
      case OPS.setFillRGBColor:
        state.fill = colorArg(args)
        break
      case OPS.setStrokeRGBColor:
        state.stroke = colorArg(args)
        break
      case OPS.setLineWidth:
        state.lineWidth = Number(args?.[0]) || 0
        break
      case OPS.setTextRenderingMode:
        state.textMode = Number(args?.[0]) || 0
        break
      case OPS.constructPath:
        addPathOps(args[0], args[1])
        break
      case OPS.fill:
      case OPS.eoFill:
        paint(true, false)
        break
      case OPS.stroke:
      case OPS.closeStroke:
        paint(false, true)
        break
      case OPS.fillStroke:
      case OPS.eoFillStroke:
      case OPS.closeFillStroke:
      case OPS.closeEOFillStroke:
        paint(true, true)
        break
      case OPS.endPath:
        path = []
        break
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        const corners = [
          apply(state.ctm, 0, 0),
          apply(state.ctm, 1, 0),
          apply(state.ctm, 0, 1),
          apply(state.ctm, 1, 1),
        ].map(toMm)
        const box = boxOf(corners)
        if (box.x1 - box.x0 < 1 || box.y1 - box.y0 < 1) break
        pictures.push(
          fn === OPS.paintImageXObject
            ? { box, id: String(args[0]) }
            : { box, inline: args[0] },
        )
        break
      }
      default:
        if (textOps.has(fn)) {
          const list = fn === OPS.nextLineSetSpacingShowText ? args[2] : args[0]
          const mode = state.textMode
          const invisible = mode === 3 || mode === 7
          const color = mode === 1 || mode === 5 ? state.stroke : state.fill
          for (const g of Array.isArray(list) ? list : []) {
            const ch = typeof g === 'object' && g ? String(g.unicode || '') : ''
            for (const c of ch)
              if (c.trim()) glyphs.push({ ch: c, color, invisible })
          }
        }
    }
  }

  // Text: one run per pdf.js text item, coloured from the drawing stream.
  const texts: RawText[] = []
  let cursor = 0
  for (const item of content.items as any[]) {
    const str = String(item?.str ?? '')
    if (!str.trim() || !Array.isArray(item.transform)) continue
    const tx = multiply(viewport.transform, item.transform)
    const size = Math.hypot(tx[2], tx[3])
    if (!size || Math.abs(tx[1]) > Math.abs(tx[0]) * 0.05) continue
    const first = str.replace(/\s/g, '')[0]
    let color = '#000000'
    let invisible = false
    for (let j = cursor; j < Math.min(glyphs.length, cursor + 400); j++) {
      if (glyphs[j].ch === first) {
        color = glyphs[j].color
        invisible = glyphs[j].invisible
        cursor = j + str.replace(/\s/g, '').length
        break
      }
    }
    const font = fontInfo(page, item.fontName, content.styles)
    texts.push({
      ...font,
      baseline: tx[5] * MM_PER_PT,
      color,
      fontSize: Number(size.toFixed(2)),
      text: str,
      width:
        Math.abs(item.width * (viewport.transform[0] || 1)) * MM_PER_PT ||
        str.length * size * 0.5 * MM_PER_PT,
      x: tx[4] * MM_PER_PT,
      ...(invisible ? { invisible: true } : {}),
    } as RawText)
  }
  const visible = texts.filter((t) => !(t as any).invisible)
  const pageArea = widthMm * heightMm
  const pictureArea = pictures.reduce(
    (s, p) => s + (p.box.x1 - p.box.x0) * (p.box.y1 - p.box.y0),
    0,
  )
  const visibleChars = visible.reduce((s, t) => s + t.text.trim().length, 0)
  const scanned = visibleChars < 15 && pictureArea > pageArea * 0.4

  // Pictures: the embedded image itself; if that fails, cut from a render.
  let render: HTMLCanvasElement | null = null
  const renderScale = 200 / 72
  const getRender = async () => {
    if (render) return render
    const vp = page.getViewport({ scale: renderScale })
    const canvas = makeCanvas(vp.width, vp.height)
    const ctx = context2d(canvas)
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await page.render({ canvasContext: ctx, viewport: vp }).promise
    render = canvas
    return canvas
  }
  const cut = async (b: Box) => {
    const canvas = await getRender()
    const k = renderScale / MM_PER_PT
    return cropCanvas(
      canvas,
      b.x0 * k,
      b.y0 * k,
      (b.x1 - b.x0) * k,
      (b.y1 - b.y0) * k,
    )
  }

  const images: RawImage[] = []
  if (!scanned) {
    for (const pic of pictures) {
      const b = {
        x0: Math.max(0, pic.box.x0),
        x1: Math.min(widthMm, pic.box.x1),
        y0: Math.max(0, pic.box.y0),
        y1: Math.min(heightMm, pic.box.y1),
      }
      if (b.x1 - b.x0 < 1 || b.y1 - b.y0 < 1) continue
      const obj = pic.inline || (pic.id ? await getObj(page, pic.id) : null)
      const fullyShown =
        b.x0 === pic.box.x0 &&
        b.y0 === pic.box.y0 &&
        b.x1 === pic.box.x1 &&
        b.y1 === pic.box.y1
      const canvas = (fullyShown && imageObjToCanvas(obj)) || (await cut(b))
      images.push({
        height: b.y1 - b.y0,
        src: toDataUrl(canvas, b.x1 - b.x0),
        width: b.x1 - b.x0,
        x: b.x0,
        y: b.y0,
      })
    }
    // Vector art (logos, icons, charts) is kept as a picture of that area.
    const merged = mergeBoxes(art, 1).filter(
      (b) =>
        (b.x1 - b.x0) * (b.y1 - b.y0) >= 6 &&
        (b.x1 - b.x0) * (b.y1 - b.y0) <= pageArea * 0.85,
    )
    for (const b of merged.slice(0, 40)) {
      const box = {
        x0: Math.max(0, b.x0 - 0.3),
        x1: Math.min(widthMm, b.x1 + 0.3),
        y0: Math.max(0, b.y0 - 0.3),
        y1: Math.min(heightMm, b.y1 + 0.3),
      }
      const canvas = await cut(box)
      images.push({
        height: box.y1 - box.y0,
        src: toDataUrl(canvas, box.x1 - box.x0),
        width: box.x1 - box.x0,
        x: box.x0,
        y: box.y0,
      })
    }
  }

  if (scanned) render = await getRender()
  const result: RawPage = {
    height: heightMm,
    images,
    rects,
    segments,
    texts: visible,
    width: widthMm,
  }
  ;(result as any)._render = scanned ? render : null
  return { page: result, scanned, texts }
}

/** Every page of a PDF file as raw page content. */
export const extractPdf = async (
  data: ArrayBuffer,
  onProgress: PdfProgress,
  onOcrProgress?: (fraction: number) => void,
): Promise<RawPage[]> => {
  const pdfjs = await loadPdfJs()
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(data),
    // Never run code from the file (CVE-2024-4367 in pdf.js 3.x).
    isEvalSupported: false,
  }).promise
  const pages: RawPage[] = []
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress({ page: n, pages: doc.numPages, phase: 'read' })
      await nextFrame()
      const page = await doc.getPage(n)
      const { page: raw, scanned, texts } = await readPage(pdfjs, page)
      if (scanned) {
        onProgress({ page: n, pages: doc.numPages, phase: 'ocr' })
        const canvas = (raw as any)._render as HTMLCanvasElement
        // A searchable scan already has its (hidden) text: use it, skip OCR.
        const known = texts.filter((t) => t.text.trim())
        pages.push(
          await analyseImage(
            canvas,
            { height: raw.height, width: raw.width },
            {
              texts: known.length
                ? known.map(({ ...t }) => {
                    delete (t as any).invisible
                    return t
                  })
                : undefined,
              onProgress: onOcrProgress,
            },
          ),
        )
      } else {
        delete (raw as any)._render
        pages.push(raw)
      }
      page.cleanup()
    }
  } finally {
    void doc.destroy()
  }
  return pages
}

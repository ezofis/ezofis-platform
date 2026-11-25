/* eslint-disable @typescript-eslint/no-explicit-any -- tesseract.js result blocks are loosely typed */
/**
 * Reads a picture of a page (JPG/PNG upload or a scanned PDF page):
 * text lines with OCR (tesseract.js), plus ruled lines, coloured bands
 * and pictures found in the pixels.
 */
import { PT_TO_MM } from '../designerModel'
import {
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
  fitCanvas,
  nextFrame,
  toDataUrl,
} from './imageUtils'

interface Options {
  /** Text already known (searchable scans): OCR is skipped. */
  texts?: RawText[]
  onProgress?: (fraction: number) => void
}

interface Px {
  data: Uint8ClampedArray
  height: number
  width: number
}

const lumaAt = (px: Px, x: number, y: number) => {
  const i = (y * px.width + x) * 4
  return 0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2]
}
const rgbAt = (px: Px, x: number, y: number): [number, number, number] => {
  const i = (y * px.width + x) * 4
  return [px.data[i], px.data[i + 1], px.data[i + 2]]
}
const dist = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

const meanColor = (colors: [number, number, number][]) => {
  if (!colors.length) return '#000000'
  const sum = colors.reduce(
    (s, c) => [s[0] + c[0], s[1] + c[1], s[2] + c[2]],
    [0, 0, 0],
  )
  return rgbToHex(
    sum[0] / colors.length,
    sum[1] / colors.length,
    sum[2] / colors.length,
  )
}

// --- OCR -------------------------------------------------------------------

interface OcrLine {
  baseline: number
  bbox: { x0: number; x1: number; y0: number; y1: number }
  rowHeight: number
  text: string
}

const runOcr = async (
  canvas: HTMLCanvasElement,
  onProgress?: (fraction: number) => void,
): Promise<OcrLine[]> => {
  const tesseract = await import('tesseract.js')
  const worker = await tesseract.createWorker('eng', 1, {
    logger: (m: any) => {
      if (m?.status === 'recognizing text' && typeof m.progress === 'number')
        onProgress?.(m.progress)
    },
  })
  try {
    const { data } = await worker.recognize(canvas, {}, { blocks: true } as any)
    const lines: OcrLine[] = []
    for (const block of (data as any).blocks || []) {
      for (const para of block.paragraphs || []) {
        for (const line of para.lines || []) {
          const words = (line.words || []).filter(
            (w: any) =>
              String(w.text || '').trim() && (w.confidence ?? 100) >= 45,
          )
          if (!words.length || (line.confidence ?? 100) < 35) continue
          const heights = words
            .map((w: any) => w.bbox.y1 - w.bbox.y0)
            .sort((a: number, b: number) => a - b)
          const wordHeight = heights[Math.floor(heights.length / 2)]
          const rowHeight =
            Number(line.rowAttributes?.row_height) > 0
              ? Number(line.rowAttributes.row_height) / 0.73
              : wordHeight / 0.8
          const baseline = line.baseline
            ? (line.baseline.y0 + line.baseline.y1) / 2
            : line.bbox.y1 - rowHeight * 0.2
          // Big gaps split a line into separate pieces (columns, label/value).
          let piece: any[] = []
          const flush = () => {
            if (!piece.length) return
            lines.push({
              baseline,
              bbox: {
                x0: Math.min(...piece.map((w) => w.bbox.x0)),
                x1: Math.max(...piece.map((w) => w.bbox.x1)),
                y0: Math.min(...piece.map((w) => w.bbox.y0)),
                y1: Math.max(...piece.map((w) => w.bbox.y1)),
              },
              rowHeight,
              text: piece.map((w) => String(w.text).trim()).join(' '),
            })
            piece = []
          }
          for (const w of words) {
            const prev = piece[piece.length - 1]
            if (prev && w.bbox.x0 - prev.bbox.x1 > rowHeight * 1.6) flush()
            piece.push(w)
          }
          flush()
        }
      }
    }
    return lines
  } finally {
    await worker.terminate()
  }
}

// --- pixels ----------------------------------------------------------------

/** Long thin dark runs: horizontal and vertical rules. */
const findRules = (
  px: Px,
  minH: number,
  minV: number,
  maxThick: number,
): { horizontal: number[][]; vertical: number[][] } => {
  const dark = (x: number, y: number) => lumaAt(px, x, y) < 150
  const scan = (horizontal: boolean) => {
    const outer = horizontal ? px.height : px.width
    const inner = horizontal ? px.width : px.height
    const min = horizontal ? minH : minV
    const runs: number[][] = [] // [pos, start, end]
    for (let o = 0; o < outer; o++) {
      let start = -1
      let gap = 0
      for (let i = 0; i <= inner; i++) {
        const on = i < inner && (horizontal ? dark(i, o) : dark(o, i))
        if (on) {
          if (start < 0) start = i
          gap = 0
        } else if (start >= 0) {
          gap++
          if (gap > 2 || i === inner) {
            const end = i - gap
            if (end - start >= min) runs.push([o, start, end])
            start = -1
            gap = 0
          }
        }
      }
    }
    // Stack runs on neighbouring rows into one rule with a thickness.
    const rules: number[][] = [] // [pos0, pos1, start, end]
    for (const [o, s, e] of runs) {
      const r = rules.find(
        (q) =>
          o - q[1] <= 1 &&
          Math.min(e, q[3]) - Math.max(s, q[2]) >
            0.7 * Math.min(e - s, q[3] - q[2]),
      )
      if (r) {
        r[1] = o
        r[2] = Math.min(r[2], s)
        r[3] = Math.max(r[3], e)
      } else rules.push([o, o, s, e])
    }
    return rules.filter((r) => r[1] - r[0] + 1 <= maxThick)
  }
  return { horizontal: scan(true), vertical: scan(false) }
}

/** Coloured areas (header bands, shaded boxes) on a grid of small cells. */
const findBands = (px: Px, cell: number) => {
  const cols = Math.floor(px.width / cell)
  const rows = Math.floor(px.height / cell)
  const colors: ([number, number, number] | null)[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const samples: [number, number, number][] = []
      const step = Math.max(1, Math.floor(cell / 4))
      for (let y = r * cell; y < (r + 1) * cell; y += step)
        for (let x = c * cell; x < (c + 1) * cell; x += step)
          samples.push(rgbAt(px, x, y))
      samples.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
      const med = samples[Math.floor(samples.length / 2)]
      colors.push(Math.min(...med) < 228 ? med : null)
    }
  }
  const seen = new Uint8Array(rows * cols)
  const bands: {
    c0: number
    c1: number
    color: string
    r0: number
    r1: number
  }[] = []
  for (let i = 0; i < colors.length; i++) {
    const base = colors[i]
    if (!base || seen[i]) continue
    const queue = [i]
    seen[i] = 1
    const members: number[] = []
    while (queue.length) {
      const j = queue.pop() as number
      members.push(j)
      const r = Math.floor(j / cols)
      const c = j % cols
      for (const [dr, dc] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nr = r + dr
        const nc = c + dc
        if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue
        const k = nr * cols + nc
        const col = colors[k]
        if (!seen[k] && col && dist(col, base) < 30) {
          seen[k] = 1
          queue.push(k)
        }
      }
    }
    const rs = members.map((j) => Math.floor(j / cols))
    const cs = members.map((j) => j % cols)
    const r0 = Math.min(...rs)
    const r1 = Math.max(...rs)
    const c0 = Math.min(...cs)
    const c1 = Math.max(...cs)
    const area = (r1 - r0 + 1) * (c1 - c0 + 1)
    const wide = c1 - c0 + 1 >= 10
    if (members.length < 6 || members.length / area < 0.75) continue
    if (r1 - r0 + 1 < 2 && !wide) continue
    if (c1 - c0 + 1 < 2) continue
    bands.push({
      c0,
      c1,
      color: meanColor(
        members.map((j) => colors[j] as [number, number, number]),
      ),
      r0,
      r1,
    })
  }
  return { bands, colors, cols, rows }
}

/** Analyse one page picture. `page` is its size in millimetres. */
export const analyseImage = async (
  source: HTMLCanvasElement | HTMLImageElement,
  page: { height: number; width: number },
  options: Options = {},
): Promise<RawPage> => {
  const work = fitCanvas(source, 1600)
  const px: Px = context2d(work).getImageData(0, 0, work.width, work.height)
  const mmPerPx = page.width / work.width
  await nextFrame()

  // Rules first: they are erased before OCR so grids don't confuse it.
  const { horizontal, vertical: verticalAll } = findRules(
    px,
    Math.max(30, work.width * 0.05),
    Math.max(24, work.height * 0.025),
    Math.max(3, Math.round(0.9 / mmPerPx)),
  )
  await nextFrame()

  // Text.
  let texts: RawText[] = []
  if (options.texts) texts = options.texts
  else {
    const ocrCanvas = fitCanvas(source, 2600)
    const toWork = work.width / ocrCanvas.width
    const ctx = context2d(ocrCanvas)
    ctx.fillStyle = '#FFFFFF'
    const pad = 2 / toWork
    for (const [p0, p1, s, e] of horizontal)
      ctx.fillRect(
        s / toWork - pad,
        p0 / toWork - pad,
        (e - s) / toWork + pad * 2,
        (p1 - p0 + 1) / toWork + pad * 2,
      )
    for (const [p0, p1, s, e] of verticalAll)
      ctx.fillRect(
        p0 / toWork - pad,
        s / toWork - pad,
        (p1 - p0 + 1) / toWork + pad * 2,
        (e - s) / toWork + pad * 2,
      )
    const k = page.width / ocrCanvas.width
    const lines = await runOcr(ocrCanvas, options.onProgress)
    const ink = (l: OcrLine) => {
      const x0 = Math.floor(l.bbox.x0 * toWork)
      const x1 = Math.ceil(l.bbox.x1 * toWork)
      const y0 = Math.floor(l.bbox.y0 * toWork)
      const y1 = Math.ceil(l.bbox.y1 * toWork)
      const all: [number, number, number][] = []
      for (let y = Math.max(0, y0); y < Math.min(px.height, y1); y++)
        for (let x = Math.max(0, x0); x < Math.min(px.width, x1); x++)
          all.push(rgbAt(px, x, y))
      if (!all.length) return { color: '#000000', ratio: 0 }
      // Background = the most common shade; ink = what differs most from it.
      const byLuma = [...all].sort(
        (a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]),
      )
      const low = byLuma[Math.floor(byLuma.length * 0.1)]
      const high = byLuma[Math.floor(byLuma.length * 0.9)]
      const near = (c: number[], ref: number[]) => dist(c, ref) < 60
      const bg =
        all.filter((c) => near(c, high)).length >=
        all.filter((c) => near(c, low)).length
          ? high
          : low
      const inkPx = all
        .map((c) => ({ c, d: dist(c, bg) }))
        .sort((a, b) => b.d - a.d)
      const top = inkPx.slice(0, Math.max(1, Math.floor(all.length * 0.12)))
      const avg = meanColor(top.map((p) => p.c))
      const n = parseInt(avg.slice(1), 16)
      const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
      const color =
        Math.max(...rgb) < 60
          ? '#000000'
          : Math.min(...rgb) > 225
            ? '#FFFFFF'
            : avg
      const inkCount = inkPx.filter((p) => p.d > 90).length
      return { color, ratio: inkCount / all.length }
    }
    const measured = lines.map((l) => ({ l, ...ink(l) }))
    const ratios = measured.map((m) => m.ratio).sort((a, b) => a - b)
    const medianRatio = ratios[Math.floor(ratios.length / 2)] || 0
    texts = measured.map(({ color, l, ratio }) => ({
      baseline: l.baseline * k,
      bold: lines.length > 2 && ratio > medianRatio * 1.3,
      color,
      family: 'Helvetica',
      fontSize: Math.max(5, Math.min(72, (l.rowHeight * k) / PT_TO_MM)),
      italic: false,
      text: l.text,
      width: (l.bbox.x1 - l.bbox.x0) * k,
      x: l.bbox.x0 * k,
    }))
  }
  await nextFrame()

  // Pixel boxes covered by text, so rules and pictures skip them.
  const textBoxes = texts.map((t) => {
    const em = t.fontSize * PT_TO_MM
    return {
      x0: t.x / mmPerPx,
      x1: (t.x + t.width) / mmPerPx,
      y0: (t.baseline - em) / mmPerPx,
      y1: (t.baseline + em * 0.3) / mmPerPx,
    }
  })
  // Upright strokes of big letters are not rules.
  const vertical = verticalAll.filter(
    ([p0, p1, s, e]) =>
      !textBoxes.some(
        (b) =>
          p0 >= b.x0 - 1 && p1 <= b.x1 + 1 && s >= b.y0 - 2 && e <= b.y1 + 2,
      ),
  )

  const segments: RawSegment[] = []
  const ruleColor = (x0: number, x1: number, y0: number, y1: number) => {
    const colors: [number, number, number][] = []
    const stepX = Math.max(1, Math.floor((x1 - x0) / 40))
    const stepY = Math.max(1, Math.floor((y1 - y0) / 40))
    for (let y = y0; y <= y1; y += stepY)
      for (let x = x0; x <= x1; x += stepX)
        if (lumaAt(px, x, y) < 150) colors.push(rgbAt(px, x, y))
    // The darkest half: anti-aliased edges make a rule look lighter.
    colors.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))
    const hex = meanColor(
      colors.slice(0, Math.max(1, Math.ceil(colors.length / 2))),
    )
    const n = parseInt(hex.slice(1), 16)
    return Math.max((n >> 16) & 255, (n >> 8) & 255, n & 255) < 60
      ? '#000000'
      : hex
  }
  for (const [p0, p1, s, e] of horizontal) {
    const y = ((p0 + p1 + 1) / 2) * mmPerPx
    segments.push({
      color: ruleColor(s, e, p0, p1),
      width: Math.max(0.5, ((p1 - p0 + 1) * mmPerPx) / PT_TO_MM),
      x1: s * mmPerPx,
      x2: e * mmPerPx,
      y1: y,
      y2: y,
    })
  }
  for (const [p0, p1, s, e] of vertical) {
    const x = ((p0 + p1 + 1) / 2) * mmPerPx
    segments.push({
      color: ruleColor(p0, p1, s, e),
      width: Math.max(0.5, ((p1 - p0 + 1) * mmPerPx) / PT_TO_MM),
      x1: x,
      x2: x,
      y1: s * mmPerPx,
      y2: e * mmPerPx,
    })
  }
  await nextFrame()

  // Coloured bands; bands that reach the last cell reach the page edge.
  const cell = Math.max(6, Math.round(2 / mmPerPx))
  const { bands, cols, rows } = findBands(px, cell)
  const rects: RawRect[] = bands.map((b) => {
    const x = b.c0 === 0 ? 0 : b.c0 * cell * mmPerPx
    const y = b.r0 === 0 ? 0 : b.r0 * cell * mmPerPx
    const right = b.c1 === cols - 1 ? page.width : (b.c1 + 1) * cell * mmPerPx
    const bottom = b.r1 === rows - 1 ? page.height : (b.r1 + 1) * cell * mmPerPx
    return { fill: b.color, height: bottom - y, width: right - x, x, y }
  })

  // Pictures: inky cells not explained by text, rules or bands.
  const covered = new Uint8Array(rows * cols)
  const mark = (x0: number, y0: number, x1: number, y1: number) => {
    for (
      let r = Math.max(0, Math.floor(y0 / cell));
      r <= Math.min(rows - 1, Math.floor(y1 / cell));
      r++
    )
      for (
        let c = Math.max(0, Math.floor(x0 / cell));
        c <= Math.min(cols - 1, Math.floor(x1 / cell));
        c++
      )
        covered[r * cols + c] = 1
  }
  for (const b of textBoxes) mark(b.x0 - 2, b.y0 - 2, b.x1 + 2, b.y1 + 2)
  for (const [p0, p1, s, e] of horizontal) mark(s, p0 - 2, e, p1 + 2)
  for (const [p0, p1, s, e] of vertical) mark(p0 - 2, s, p1 + 2, e)
  for (const b of bands)
    for (let r = b.r0; r <= b.r1; r++)
      for (let c = b.c0; c <= b.c1; c++) covered[r * cols + c] = 1
  const inky = (r: number, c: number) => {
    let dark = 0
    let total = 0
    for (let y = r * cell; y < (r + 1) * cell; y += 2)
      for (let x = c * cell; x < (c + 1) * cell; x += 2) {
        total++
        if (lumaAt(px, x, y) < 200) dark++
      }
    return dark / total > 0.12
  }
  const seen = new Uint8Array(rows * cols)
  const images: RawImage[] = []
  const full = fitCanvas(source, Math.max(source.width, source.height))
  const scale = full.width / work.width
  for (let i = 0; i < rows * cols; i++) {
    const r = Math.floor(i / cols)
    const c = i % cols
    if (seen[i] || covered[i] || !inky(r, c)) continue
    const queue = [i]
    seen[i] = 1
    const members: number[] = []
    while (queue.length) {
      const j = queue.pop() as number
      members.push(j)
      const jr = Math.floor(j / cols)
      const jc = j % cols
      for (let dr = -1; dr <= 1; dr++)
        for (let dc = -1; dc <= 1; dc++) {
          const nr = jr + dr
          const nc = jc + dc
          if (nr < 0 || nc < 0 || nr >= rows || nc >= cols) continue
          const k = nr * cols + nc
          if (!seen[k] && !covered[k] && inky(nr, nc)) {
            seen[k] = 1
            queue.push(k)
          }
        }
    }
    const rs = members.map((j) => Math.floor(j / cols))
    const cs = members.map((j) => j % cols)
    const r0 = Math.min(...rs)
    const r1 = Math.max(...rs)
    const c0 = Math.min(...cs)
    const c1 = Math.max(...cs)
    if (members.length < 8 || r1 - r0 < 3 || c1 - c0 < 3) continue
    const crop = cropCanvas(
      full,
      c0 * cell * scale,
      r0 * cell * scale,
      (c1 - c0 + 1) * cell * scale,
      (r1 - r0 + 1) * cell * scale,
    )
    const widthMm = (c1 - c0 + 1) * cell * mmPerPx
    images.push({
      height: (r1 - r0 + 1) * cell * mmPerPx,
      src: toDataUrl(crop, widthMm),
      width: widthMm,
      x: c0 * cell * mmPerPx,
      y: r0 * cell * mmPerPx,
    })
    if (images.length >= 12) break
  }

  return {
    height: page.height,
    images,
    rects,
    segments,
    texts,
    width: page.width,
  }
}

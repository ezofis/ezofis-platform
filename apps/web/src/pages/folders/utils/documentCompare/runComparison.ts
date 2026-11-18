import type { ComparableDocument } from './comparableDocument'
import type {
  ComparisonResult,
  ComparisonWarning,
  DocumentChange,
  ExtractedDocument,
} from './types'
import { compareDocuments } from './compareDocuments'
import { compareVisually, type VisualPair } from './visualCompare'

/**
 * Chooses how two versions are compared, all in the browser:
 * - Word / Excel / text: text diff of the converted documents.
 * - PDF with a text layer: text diff; any page without text (scanned) is compared as an image.
 * - Scanned PDFs (most pages without text) and image files: image comparison (pixelmatch).
 */

/** Below this similarity the versions are treated as different documents, not edits. */
export const DIFFERENT_DOCUMENT_SIMILARITY = 0.2

export const isCompletelyDifferent = (result: ComparisonResult) =>
  result.changes.length > 0 && result.similarity < DIFFERENT_DOCUMENT_SIMILARITY

/** Graphic changes on text pages are looked for only up to this many pages (speed). */
const MAX_GRAPHIC_CHECK_PAGES = 60

export type ComparisonProgress = (
  stage: 'images' | 'reading',
  fraction: number,
) => void

export class ComparisonError extends Error {
  code: 'mixedTypes'
  constructor(code: 'mixedTypes') {
    super(code)
    this.code = code
  }
}

const noTextShare = (doc: ExtractedDocument) =>
  doc.pages.length
    ? doc.pages.filter((page) => !page.hasText).length / doc.pages.length
    : 0

/** Renumber in reading order of Doc 2 and recount. */
export const finalizeChanges = (
  changes: DocumentChange[],
  base: Pick<ComparisonResult, 'alignment' | 'similarity' | 'warnings'>,
): ComparisonResult => {
  const ordered = changes
    .map((change, order) => ({ change, order }))
    .sort(
      (p, q) =>
        (p.change.pagesB[0] ?? 0) - (q.change.pagesB[0] ?? 0) ||
        (p.change.category === 'visual' || q.change.category === 'visual'
          ? p.change.anchorB.y - q.change.anchorB.y
          : 0) ||
        p.order - q.order,
    )
    .map(({ change }, index) => {
      const id = `change-${index + 1}`
      return {
        ...change,
        id,
        number: index + 1,
        rectsA: change.rectsA.map((rect) => ({ ...rect, changeId: id })),
        rectsB: change.rectsB.map((rect) => ({ ...rect, changeId: id })),
      }
    })
  const count = (type: DocumentChange['type']) =>
    ordered.filter((change) => change.type === type).length
  return {
    alignment: [...base.alignment].sort(
      (p, q) => p.a.page - q.a.page || p.a.y - q.a.y,
    ),
    changes: ordered,
    counts: {
      added: count('added'),
      modified: count('modified'),
      removed: count('removed'),
      total: ordered.length,
    },
    // Any change means "not identical": never show 100%.
    similarity: ordered.length
      ? Math.min(0.99, base.similarity)
      : base.similarity,
    warnings: base.warnings,
  }
}

export const runComparison = async (
  a: ComparableDocument,
  b: ComparableDocument,
  options: {
    /** Text already read for a side (e.g. it was loaded before): skips reading it again. */
    extracted?: { a?: ExtractedDocument; b?: ExtractedDocument }
    onProgress?: ComparisonProgress
    signal?: AbortSignal
  } = {},
): Promise<{
  docA: ExtractedDocument
  docB: ExtractedDocument
  result: ComparisonResult
}> => {
  const canDraw = Boolean(a.renderPage && b.renderPage)
  if (a.kind !== b.kind && !canDraw) throw new ComparisonError('mixedTypes')

  // 1. Read both documents.
  const totalPages = a.pageCount + b.pageCount
  let readPages = 0
  const tick = () => {
    readPages++
    options.onProgress?.(
      'reading',
      Math.min(1, readPages / Math.max(1, totalPages)),
    )
  }
  const [docA, docB] = await Promise.all([
    options.extracted?.a ??
      a.extract({ signal: options.signal, onProgress: tick }),
    options.extracted?.b ??
      b.extract({ signal: options.signal, onProgress: tick }),
  ])

  const textMode =
    a.kind === b.kind &&
    a.kind !== 'image' &&
    noTextShare(docA) < 0.5 &&
    noTextShare(docB) < 0.5

  // 2. Text comparison where there is text.
  let text: ComparisonResult | null = null
  if (textMode) {
    // Let the progress bar paint before the synchronous diff.
    await new Promise((resolve) => setTimeout(resolve, 0))
    text = compareDocuments(docA, docB)
  }

  // 3. Image comparison for pages without text (or everything when there is no text).
  const pairs: VisualPair[] = []
  if (canDraw) {
    const pageCount = Math.max(docA.pages.length, docB.pages.length)
    for (let index = 0; index < pageCount; index++) {
      const pageA = docA.pages[index] ?? null
      const pageB = docB.pages[index] ?? null
      if (textMode) {
        // Text mode already covers added/removed pages.
        if (!pageA || !pageB) continue
        if (pageA.hasText && pageB.hasText) {
          // Text is compared as text; still look for graphic changes (boxes, lines, images).
          if (pageCount <= MAX_GRAPHIC_CHECK_PAGES)
            pairs.push({ a: pageA.page, b: pageB.page, graphicsOnly: true })
          continue
        }
      }
      pairs.push({ a: pageA?.page ?? null, b: pageB?.page ?? null })
    }
  }

  let done = 0
  const visual = pairs.length
    ? await compareVisually(a, b, docA, docB, pairs, {
        signal: options.signal,
        onPageDone: () => {
          done++
          options.onProgress?.('images', done / pairs.length)
        },
      })
    : { alignment: [], changes: [], pageSimilarity: [] as number[] }

  // Pages without text that were compared as images (not the graphics check on text pages).
  const imagePairs = pairs.filter((pair) => !pair.graphicsOnly)
  const comparedAsImages = new Set(
    imagePairs.flatMap((pair) => [pair.a, pair.b]).filter(Boolean),
  )
  const warnings: ComparisonWarning[] = (text?.warnings ?? []).filter(
    // Pages without text that were compared as images are not "not compared" any more.
    (warning) =>
      warning.code !== 'noTextPages' ||
      !warning.pages.every((page) => comparedAsImages.has(page)),
  )
  if (imagePairs.length) {
    warnings.push({
      code: 'visualMode',
      doc: 'both',
      pages: [
        ...new Set(imagePairs.map((pair) => pair.b ?? pair.a ?? 0)),
      ].filter(Boolean),
    })
  }

  // Overall similarity: text score for the text pages, image score for the others,
  // weighted by how many pages each covers.
  const pageCount = Math.max(docA.pages.length, docB.pages.length, 1)
  const imagePages = visual.pageSimilarity.length
  const textPages = text ? Math.max(0, pageCount - imagePages) : 0
  const imageScore = imagePages
    ? visual.pageSimilarity.reduce((sum, value) => sum + value, 0)
    : 0
  const similarity =
    textPages + imagePages
      ? ((text ? text.similarity * textPages : 0) + imageScore) /
        (textPages + imagePages)
      : 1

  const result = finalizeChanges(
    [...(text?.changes ?? []), ...visual.changes],
    {
      alignment: [...(text?.alignment ?? []), ...visual.alignment],
      similarity,
      warnings,
    },
  )
  return { docA, docB, result }
}

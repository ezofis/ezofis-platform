import type {
  AlignmentAnchor,
  ChangeCategory,
  ComparisonResult,
  ComparisonWarning,
  DocPosition,
  DocumentChange,
  ExtractedDocument,
  FormatChange,
  HighlightRect,
  ReviewReason,
  TextToken,
} from './types'
import { createInterner, type DiffOp, diffSequences } from './sequenceDiff'

/**
 * Text comparison of two extracted PDFs.
 *
 * 1. Lines are aligned with jsdiff (`diff` package; unchanged lines anchor the two documents).
 * 2. Inside each changed block, words are aligned with a second jsdiff pass, so text that only
 *    re-flowed onto other lines does not count as a change.
 * 3. Each run of changed words becomes one change: removed (Doc 1 only), added (Doc 2 only)
 *    or modified (both). Number/date changes, very large blocks and blocks that could not be
 *    aligned are flagged "review required" instead of being guessed.
 */

/** Line-level edit limit; more edits than this means the documents are essentially different. */
const MAX_LINE_EDITS = 2500
/** Word-level edit limit inside one changed block. */
const MAX_WORD_EDITS = 1500
const LARGE_BLOCK_WORDS = 60
const CONTEXT_CHARS = 220

const NUMBER_PATTERN =
  /^[([]?[-+]?[$€£₹¥]?\s?\d[\d,.]*(%|[$€£₹¥])?[)\]]?[,.;:]?$/
const DATE_PATTERN =
  /^(\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|\d{1,2}(st|nd|rd|th)?[,.]?)$/i
const MONTH_PATTERN =
  /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)[,.]?$/i
const FULL_DATE_PATTERN = /^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}[,.;]?$/

const isNumberToken = (text: string) => NUMBER_PATTERN.test(text)
const isDateToken = (text: string) =>
  FULL_DATE_PATTERN.test(text) || MONTH_PATTERN.test(text)

const categorize = (oldTokens: TextToken[], newTokens: TextToken[]) => {
  const all = [...oldTokens, ...newTokens]
  if (!all.length) return 'text' as ChangeCategory
  if (all.some((token) => isDateToken(token.norm))) {
    // A month name or full date next to day/year numbers.
    const datey = all.every(
      (token) =>
        isDateToken(token.norm) ||
        DATE_PATTERN.test(token.norm) ||
        isNumberToken(token.norm),
    )
    if (datey) return 'date'
  }
  if (all.every((token) => isNumberToken(token.norm))) return 'number'
  return 'text'
}

const joinText = (tokens: TextToken[]) =>
  tokens.map((token) => token.text).join(' ')

const truncate = (text: string, max = CONTEXT_CHARS) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text

const uniqueSorted = (values: number[]) =>
  [...new Set(values)].sort((a, b) => a - b)

/** "Due Date: December 11" → field "Due Date" for a change starting at "December". */
/** A gap this wide (in font sizes) between words on one line separates two cells. */
const CELL_GAP = 1.5

/**
 * Table rows / forms without a colon ("Employee Code │ 7711923"): the label is the cell to the
 * left of the changed value on the same line.
 */
const findCellLabel = (doc: ExtractedDocument, tokenIndex: number) => {
  const token = doc.tokens[tokenIndex]
  const line = doc.lines[token.line]
  const isGap = (i: number) =>
    doc.tokens[i + 1].x - (doc.tokens[i].x + doc.tokens[i].w) >
    doc.tokens[i + 1].fontSize * CELL_GAP
  // Cell boundary just left of the value…
  let end = -1
  for (let i = tokenIndex - 1; i >= line.tokenStart; i--) {
    if (isGap(i)) {
      end = i
      break
    }
  }
  if (end < 0) return null
  // …and the start of the label cell (previous boundary or line start).
  let start = end
  while (start - 1 >= line.tokenStart && !isGap(start - 1)) start--
  const words = doc.tokens.slice(start, end + 1)
  if (!words.length || words.length > 6) return null
  if (words.every((word) => isNumberToken(word.norm))) return null
  const label = words
    .map((word) => word.text)
    .join(' ')
    .trim()
  return label && label.length <= 60 ? label : null
}

const findField = (doc: ExtractedDocument, tokenIndex: number) => {
  const token = doc.tokens[tokenIndex]
  if (token?.ref) return token.ref
  if (!token || token.line < 0) return null
  const line = doc.lines[token.line]
  let colon = -1
  for (let i = tokenIndex - 1; i >= line.tokenStart; i--) {
    if (/:$/.test(doc.tokens[i].norm)) {
      colon = i
      break
    }
  }
  if (colon < 0) return findCellLabel(doc, tokenIndex)
  // The label runs back to the previous "label: value" pair or the line start (max 5 words).
  let start = colon
  while (
    start - 1 >= line.tokenStart &&
    colon - (start - 1) < 5 &&
    !/:$/.test(doc.tokens[start - 1].norm) &&
    !isNumberToken(doc.tokens[start - 1].norm)
  ) {
    start--
  }
  const label = doc.tokens
    .slice(start, colon + 1)
    .map((t) => t.text)
    .join(' ')
    .replace(/:$/, '')
    .trim()
  return label && label.length <= 60 ? label : null
}

const findSection = (doc: ExtractedDocument, tokenIndex: number) => {
  const token = doc.tokens[tokenIndex]
  if (!token || token.line < 0) return null
  for (let i = token.line; i >= 0 && i > token.line - 120; i--) {
    const line = doc.lines[i]
    if (line.isHeading && i !== token.line)
      return truncate(line.text.replace(/:$/, ''), 80)
  }
  return null
}

const rectsFor = (
  tokens: TextToken[],
  changeId: string,
  kind: HighlightRect['kind'],
): HighlightRect[] =>
  tokens.map((token) => ({
    changeId,
    h: token.h,
    kind,
    page: token.page,
    w: token.w,
    x: token.x,
    y: token.y,
  }))

/** Position just after token `index` (or the document start). */
const positionAfter = (doc: ExtractedDocument, index: number): DocPosition => {
  const token = doc.tokens[index]
  if (token) return { page: token.page, y: token.y }
  return { page: 1, y: 0 }
}

const markerAt = (
  doc: ExtractedDocument,
  beforeIndex: number,
  changeId: string,
): HighlightRect[] => {
  // A thin bar after the last unchanged word, where the other document's text sits.
  const token = doc.tokens[beforeIndex] ?? doc.tokens[beforeIndex + 1]
  if (!token) return []
  const after = Boolean(doc.tokens[beforeIndex])
  return [
    {
      changeId,
      h: token.h,
      kind: 'marker',
      page: token.page,
      w: 2,
      x: after ? token.x + token.w + 1 : Math.max(0, token.x - 3),
      y: token.y,
    },
  ]
}

const lineContext = (doc: ExtractedDocument, from: number, to: number) => {
  if (from >= to) return ''
  const firstLine = doc.tokens[from]?.line ?? -1
  const lastLine = doc.tokens[to - 1]?.line ?? -1
  if (firstLine < 0 || lastLine < 0) return ''
  const start = doc.lines[firstLine].tokenStart
  const end = doc.lines[lastLine].tokenEnd
  return truncate(joinText(doc.tokens.slice(start, end)))
}

type Region = {
  aEnd: number
  aStart: number
  bEnd: number
  bStart: number
  lowConfidence: boolean
}

/** Changed word runs inside one changed block of lines. */
const regionsForBlock = (
  a: ExtractedDocument,
  b: ExtractedDocument,
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  intern: (value: string) => number,
): { equal: Array<[number, number]>; regions: Region[] } => {
  const aIds = Int32Array.from(
    a.tokens.slice(aStart, aEnd).map((token) => intern(token.norm)),
  )
  const bIds = Int32Array.from(
    b.tokens.slice(bStart, bEnd).map((token) => intern(token.norm)),
  )
  const ops = diffSequences(aIds, bIds, MAX_WORD_EDITS)
  if (!ops) {
    return {
      equal: [],
      regions: [{ aEnd, aStart, bEnd, bStart, lowConfidence: true }],
    }
  }

  const regions: Region[] = []
  const equal: Array<[number, number]> = []
  let current: null | Region = null
  for (const op of ops) {
    if (op.type === 'equal') {
      if (current) regions.push(current)
      current = null
      for (let i = 0; i < op.aEnd - op.aStart; i++) {
        equal.push([aStart + op.aStart + i, bStart + op.bStart + i])
      }
      continue
    }
    if (!current) {
      current = {
        aEnd: aStart + op.aStart,
        aStart: aStart + op.aStart,
        bEnd: bStart + op.bStart,
        bStart: bStart + op.bStart,
        lowConfidence: false,
      }
    }
    current.aEnd = aStart + op.aEnd
    current.bEnd = bStart + op.bEnd
  }
  if (current) regions.push(current)
  return { equal, regions }
}

/** Split a pure add/remove run at page breaks so each card points at one page. */
const splitByPage = (tokens: TextToken[], from: number, to: number) => {
  const parts: Array<[number, number]> = []
  let start = from
  for (let i = from + 1; i <= to; i++) {
    if (i === to || tokens[i].page !== tokens[start].page) {
      parts.push([start, i])
      start = i
    }
  }
  return parts
}

const splitByLine = (tokens: TextToken[], from: number, to: number) => {
  const parts: Array<[number, number]> = []
  let start = from
  for (let i = from + 1; i <= to; i++) {
    if (i === to || tokens[i].line !== tokens[start].line) {
      parts.push([start, i])
      start = i
    }
  }
  return parts
}

/** Relative font-size difference that counts as a change (smaller is rendering noise). */
const SIZE_TOLERANCE = 0.1

const fontKey = (font?: string) =>
  (font || '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** How the style of one word differs between the versions (empty when it doesn't). */
export const styleDiff = (ta: TextToken, tb: TextToken): FormatChange[] => {
  const diffs: FormatChange[] = []
  const sizeGap = Math.abs(ta.fontSize - tb.fontSize)
  if (
    sizeGap > 0.6 &&
    sizeGap / Math.max(ta.fontSize, tb.fontSize) > SIZE_TOLERANCE
  ) {
    diffs.push({
      from: Math.round(ta.fontSize * 10) / 10,
      kind: 'size',
      to: Math.round(tb.fontSize * 10) / 10,
    })
  }
  if (ta.bold !== undefined && tb.bold !== undefined && ta.bold !== tb.bold)
    diffs.push({ from: ta.bold, kind: 'bold', to: tb.bold })
  if (
    ta.italic !== undefined &&
    tb.italic !== undefined &&
    ta.italic !== tb.italic
  )
    diffs.push({ from: ta.italic, kind: 'italic', to: tb.italic })
  if (ta.font && tb.font && fontKey(ta.font) !== fontKey(tb.font))
    diffs.push({ from: ta.font, kind: 'font', to: tb.font })
  return diffs
}

/** Same kind of style change (sizes may vary slightly within a run). */
/** A style change on more than this share of matched words is reported once, document-wide. */
const DOCUMENT_WIDE_SHARE = 0.4

const formatKey = (diffs: FormatChange[]) =>
  diffs
    .map((diff) =>
      diff.kind === 'size'
        ? `size:${diff.to > diff.from ? 'up' : 'down'}`
        : `${diff.kind}:${String(diff.from)}>${String(diff.to)}`,
    )
    .join('|')

export const compareDocuments = (
  a: ExtractedDocument,
  b: ExtractedDocument,
): ComparisonResult => {
  const intern = createInterner()
  const warnings: ComparisonWarning[] = []
  const alignment: AlignmentAnchor[] = []
  /** Words found unchanged (for the similarity score). */
  let equalTokens = 0
  const anchorPair = (ai: number, bi: number) => {
    const ta = a.tokens[ai]
    const tb = b.tokens[bi]
    const last = alignment[alignment.length - 1]
    // One anchor per line pair is enough for scroll syncing.
    if (
      last &&
      last.a.page === ta.page &&
      Math.abs(last.a.y - ta.y) < 1 &&
      last.b.page === tb.page &&
      Math.abs(last.b.y - tb.y) < 1
    ) {
      return
    }
    alignment.push({
      a: { page: ta.page, y: ta.y },
      b: { page: tb.page, y: tb.y },
    })
  }

  // Same words with a different style (size / bold / italic / font): collected while aligning.
  const styled: Array<{
    ai: number
    bi: number
    diffs: FormatChange[]
    key: string
  }> = []
  const noteStyle = (ai: number, bi: number) => {
    const diffs = styleDiff(a.tokens[ai], b.tokens[bi])
    if (diffs.length) styled.push({ ai, bi, diffs, key: formatKey(diffs) })
  }

  // 1. Align lines.
  const lineKey = (doc: ExtractedDocument) =>
    Int32Array.from(
      doc.lines.map((line) =>
        intern(
          doc.tokens
            .slice(line.tokenStart, line.tokenEnd)
            .map((token) => token.norm)
            .join(' '),
        ),
      ),
    )
  let lineOps: DiffOp[] | null = diffSequences(
    lineKey(a),
    lineKey(b),
    MAX_LINE_EDITS,
  )
  let wholeDocFallback = false
  if (!lineOps) {
    // Too different to align line by line: compare as one block (words), flagged.
    wholeDocFallback = true
    lineOps = [
      {
        aEnd: a.lines.length,
        aStart: 0,
        bEnd: b.lines.length,
        bStart: 0,
        type: 'delete',
      },
    ]
  }

  // 2. Changed blocks (consecutive non-equal line ops) → word regions.
  const regions: Region[] = []
  const tokenStartOfLine = (doc: ExtractedDocument, line: number) =>
    line < doc.lines.length ? doc.lines[line].tokenStart : doc.tokens.length

  let blockA: null | number = null
  let blockB: null | number = null
  const flushBlock = (aLineEnd: number, bLineEnd: number) => {
    if (blockA === null || blockB === null) return
    const result = regionsForBlock(
      a,
      b,
      tokenStartOfLine(a, blockA),
      tokenStartOfLine(a, aLineEnd),
      tokenStartOfLine(b, blockB),
      tokenStartOfLine(b, bLineEnd),
      intern,
    )
    equalTokens += result.equal.length
    for (const [ai, bi] of result.equal) {
      anchorPair(ai, bi)
      noteStyle(ai, bi)
    }
    for (const region of result.regions) {
      regions.push({
        ...region,
        lowConfidence: region.lowConfidence || wholeDocFallback,
      })
    }
    blockA = null
    blockB = null
  }

  for (const op of lineOps) {
    if (op.type === 'equal') {
      flushBlock(op.aStart, op.bStart)
      for (let i = 0; i < op.aEnd - op.aStart; i++) {
        const lineA = a.lines[op.aStart + i]
        const lineB = b.lines[op.bStart + i]
        equalTokens += lineA.tokenEnd - lineA.tokenStart
        anchorPair(lineA.tokenStart, lineB.tokenStart)
        for (let k = 0; k < lineA.tokenEnd - lineA.tokenStart; k++)
          noteStyle(lineA.tokenStart + k, lineB.tokenStart + k)
      }
      continue
    }
    if (blockA === null) blockA = op.aStart
    if (blockB === null) blockB = op.bStart
  }
  flushBlock(a.lines.length, b.lines.length)

  // 3. Regions → changes.
  const changes: DocumentChange[] = []
  const pushChange = (
    region: Region,
    aFrom: number,
    aTo: number,
    bFrom: number,
    bTo: number,
  ) => {
    const oldTokens = a.tokens.slice(aFrom, aTo)
    const newTokens = b.tokens.slice(bFrom, bTo)
    if (!oldTokens.length && !newTokens.length) return
    const id = `change-${changes.length + 1}`
    const type: DocumentChange['type'] =
      oldTokens.length && newTokens.length
        ? 'modified'
        : oldTokens.length
          ? 'removed'
          : 'added'
    const category = categorize(oldTokens, newTokens)
    const reasons: ReviewReason[] = []
    if (region.lowConfidence) reasons.push('lowConfidence')
    if (category === 'number' || category === 'date') reasons.push(category)
    if (oldTokens.length + newTokens.length > LARGE_BLOCK_WORDS)
      reasons.push('largeBlock')
    if ([...oldTokens, ...newTokens].some((t) => t.text.includes('�')))
      reasons.push('unreadable')

    const anchorA = oldTokens.length
      ? { page: oldTokens[0].page, y: oldTokens[0].y }
      : positionAfter(a, aFrom - 1)
    const anchorB = newTokens.length
      ? { page: newTokens[0].page, y: newTokens[0].y }
      : positionAfter(b, bFrom - 1)
    const fieldSource = newTokens.length
      ? { doc: b, index: bFrom }
      : { doc: a, index: aFrom }
    const lineInA = oldTokens.some(
      (t) => Boolean(t.ref) || a.lines[t.line]?.isTableRow,
    )
    const lineInB = newTokens.some(
      (t) => Boolean(t.ref) || b.lines[t.line]?.isTableRow,
    )

    changes.push({
      anchorA,
      anchorB,
      category,
      field: findField(fieldSource.doc, fieldSource.index),
      id,
      inTable: lineInA || lineInB,
      newContext: lineContext(b, bFrom, bTo),
      newText: truncate(joinText(newTokens), 600),
      number: changes.length + 1,
      oldContext: lineContext(a, aFrom, aTo),
      oldText: truncate(joinText(oldTokens), 600),
      pagesA: oldTokens.length
        ? uniqueSorted(oldTokens.map((t) => t.page))
        : [anchorA.page],
      pagesB: newTokens.length
        ? uniqueSorted(newTokens.map((t) => t.page))
        : [anchorB.page],
      rectsA: oldTokens.length
        ? rectsFor(oldTokens, id, type)
        : markerAt(a, aFrom - 1, id),
      rectsB: newTokens.length
        ? rectsFor(newTokens, id, type)
        : markerAt(b, bFrom - 1, id),
      reviewReasons: reasons,
      reviewRequired: reasons.length > 0,
      section: findSection(fieldSource.doc, fieldSource.index),
      type,
    })
  }

  for (const region of regions) {
    const hasOld = region.aEnd > region.aStart
    const hasNew = region.bEnd > region.bStart
    if (hasOld && hasNew) {
      // "…$600.00 / Thank you." → "…$900.00": pair the changed lines in order, so the
      // extra line is reported as removed instead of folded into the amount change.
      const oldLines = splitByLine(a.tokens, region.aStart, region.aEnd)
      const newLines = splitByLine(b.tokens, region.bStart, region.bEnd)
      const pairs = Math.min(oldLines.length, newLines.length)
      for (let i = 0; i < Math.max(oldLines.length, newLines.length); i++) {
        const oldPart = oldLines[i]
        const newPart = newLines[i]
        if (i < pairs) {
          pushChange(region, oldPart[0], oldPart[1], newPart[0], newPart[1])
        } else if (oldPart) {
          const at = newLines[pairs - 1][1]
          pushChange(region, oldPart[0], oldPart[1], at, at)
        } else {
          const at = oldLines[pairs - 1][1]
          pushChange(region, at, at, newPart[0], newPart[1])
        }
      }
    } else if (hasOld) {
      for (const [from, to] of splitByPage(
        a.tokens,
        region.aStart,
        region.aEnd,
      ))
        pushChange(region, from, to, region.bStart, region.bStart)
    } else if (hasNew) {
      for (const [from, to] of splitByPage(
        b.tokens,
        region.bStart,
        region.bEnd,
      ))
        pushChange(region, region.aStart, region.aStart, from, to)
    }
  }

  // 4. Whole pages added / removed: one card per page instead of one per text run.
  const collapsePages = (
    doc: ExtractedDocument,
    side: 'a' | 'b',
    type: 'added' | 'removed',
  ) => {
    const changedCount = new Map<number, number>()
    for (const change of changes) {
      if (change.type !== type) continue
      const rects = side === 'a' ? change.rectsA : change.rectsB
      for (const rect of rects)
        changedCount.set(rect.page, (changedCount.get(rect.page) ?? 0) + 1)
    }
    const wholePages = doc.pages
      .filter(
        (page) =>
          page.tokenCount > 0 &&
          changedCount.get(page.page) === page.tokenCount,
      )
      .map((page) => page.page)
    for (const pageNumber of wholePages) {
      const members = changes.filter(
        (change) =>
          change.type === type &&
          (side === 'a' ? change.pagesA : change.pagesB).every(
            (p) => p === pageNumber,
          ),
      )
      if (!members.length) continue
      const first = members[0]
      const pageTokens = doc.tokens.filter((t) => t.page === pageNumber)
      const merged: DocumentChange = {
        ...first,
        category: 'page',
        field: null,
        newText: side === 'b' ? truncate(joinText(pageTokens), 600) : '',
        oldText: side === 'a' ? truncate(joinText(pageTokens), 600) : '',
        rectsA: side === 'a' ? members.flatMap((m) => m.rectsA) : first.rectsA,
        rectsB: side === 'b' ? members.flatMap((m) => m.rectsB) : first.rectsB,
        reviewReasons: [type === 'added' ? 'pageAdded' : 'pageRemoved'],
        reviewRequired: true,
      }
      const position = changes.indexOf(first)
      for (const member of members) changes.splice(changes.indexOf(member), 1)
      changes.splice(position, 0, merged)
    }
  }
  collapsePages(b, 'b', 'added')
  collapsePages(a, 'a', 'removed')

  // 5. Formatting changes.
  //    A style change on most of the matched words (e.g. the whole file re-exported with
  //    another font) is one document-level card; highlighting every word would hide the rest.
  const kindKey = (diff: FormatChange) =>
    diff.kind === 'size'
      ? `size:${diff.to > diff.from ? 'up' : 'down'}`
      : `${diff.kind}:${String(diff.from)}>${String(diff.to)}`
  const kindCounts = new Map<string, { count: number; diff: FormatChange }>()
  for (const item of styled) {
    for (const diff of item.diffs) {
      const key = kindKey(diff)
      const entry = kindCounts.get(key)
      if (entry) entry.count++
      else kindCounts.set(key, { count: 1, diff })
    }
  }
  const matchedWords = Math.max(1, equalTokens)
  const documentWide = [...kindCounts.entries()].filter(
    ([, entry]) => entry.count / matchedWords > DOCUMENT_WIDE_SHARE,
  )
  if (documentWide.length) {
    const wideKeys = new Set(documentWide.map(([key]) => key))
    const first = styled[0]
    const firstA = a.tokens[first.ai]
    const firstB = b.tokens[first.bi]
    changes.push({
      anchorA: { page: firstA.page, y: firstA.y },
      anchorB: { page: firstB.page, y: firstB.y },
      category: 'format',
      field: null,
      formatChanges: documentWide.map(([, entry]) => entry.diff),
      formatScope: 'document',
      formatWordCount: Math.max(...documentWide.map(([, e]) => e.count)),
      id: 'format-document',
      inTable: false,
      newContext: '',
      newText: '',
      number: 0,
      oldContext: '',
      oldText: '',
      pagesA: uniqueSorted(styled.map((item) => a.tokens[item.ai].page)),
      pagesB: uniqueSorted(styled.map((item) => b.tokens[item.bi].page)),
      rectsA: [],
      rectsB: [],
      reviewReasons: [],
      reviewRequired: false,
      section: null,
      type: 'modified',
    })
    // What is left per word after the document-wide change.
    for (let i = styled.length - 1; i >= 0; i--) {
      const rest = styled[i].diffs.filter(
        (diff) => !wideKeys.has(kindKey(diff)),
      )
      if (!rest.length) styled.splice(i, 1)
      else styled[i] = { ...styled[i], diffs: rest, key: formatKey(rest) }
    }
  }
  //    Then consecutive words (same page) with the same style change: one card each.
  styled.sort((p, q) => p.bi - q.bi)
  for (let i = 0; i < styled.length;) {
    let j = i + 1
    while (
      j < styled.length &&
      styled[j].key === styled[i].key &&
      styled[j].bi === styled[j - 1].bi + 1 &&
      styled[j].ai === styled[j - 1].ai + 1 &&
      b.tokens[styled[j].bi].page === b.tokens[styled[i].bi].page
    )
      j++
    const run = styled.slice(i, j)
    const oldTokens = run.map((item) => a.tokens[item.ai])
    const newTokens = run.map((item) => b.tokens[item.bi])
    const id = `format-${i}`
    changes.push({
      anchorA: { page: oldTokens[0].page, y: oldTokens[0].y },
      anchorB: { page: newTokens[0].page, y: newTokens[0].y },
      category: 'format',
      field: findField(b, run[0].bi),
      formatChanges: run[0].diffs,
      id,
      inTable: newTokens.some(
        (t) => Boolean(t.ref) || b.lines[t.line]?.isTableRow,
      ),
      newContext: lineContext(b, run[0].bi, run[run.length - 1].bi + 1),
      newText: truncate(joinText(newTokens), 600),
      number: 0,
      oldContext: lineContext(a, run[0].ai, run[run.length - 1].ai + 1),
      oldText: truncate(joinText(oldTokens), 600),
      pagesA: uniqueSorted(oldTokens.map((t) => t.page)),
      pagesB: uniqueSorted(newTokens.map((t) => t.page)),
      rectsA: rectsFor(oldTokens, id, 'format'),
      rectsB: rectsFor(newTokens, id, 'format'),
      reviewReasons: [],
      reviewRequired: false,
      section: findSection(b, run[0].bi),
      type: 'modified',
    })
    i = j
  }

  // Reading order of Doc 2, then renumber and keep ids aligned to the numbers.
  const order = new Map(changes.map((change, index) => [change, index]))
  changes.sort(
    (p, q) =>
      (p.pagesB[0] ?? 0) - (q.pagesB[0] ?? 0) ||
      p.anchorB.y - q.anchorB.y ||
      (order.get(p) ?? 0) - (order.get(q) ?? 0),
  )
  changes.forEach((change, index) => {
    const id = `change-${index + 1}`
    change.number = index + 1
    change.id = id
    change.rectsA = change.rectsA.map((rect) => ({ ...rect, changeId: id }))
    change.rectsB = change.rectsB.map((rect) => ({ ...rect, changeId: id }))
  })

  // 6. Pages without a text layer (scanned) could not be compared.
  const noText = (doc: ExtractedDocument) =>
    doc.pages.filter((page) => !page.hasText).map((page) => page.page)
  const noTextA = noText(a)
  const noTextB = noText(b)
  if (noTextA.length)
    warnings.push({
      code: 'noTextPages',
      doc: 'a',
      pages: noTextA,
    })
  if (noTextB.length)
    warnings.push({
      code: 'noTextPages',
      doc: 'b',
      pages: noTextB,
    })
  if (wholeDocFallback)
    warnings.push({
      code: 'lowConfidence',
      doc: 'both',
      pages: [],
    })

  const count = (type: DocumentChange['type']) =>
    changes.filter((change) => change.type === type).length
  const totalTokens = a.tokens.length + b.tokens.length
  return {
    alignment,
    changes,
    counts: {
      added: count('added'),
      modified: count('modified'),
      removed: count('removed'),
      total: changes.length,
    },
    similarity: totalTokens ? (2 * equalTokens) / totalTokens : 1,
    warnings,
  }
}

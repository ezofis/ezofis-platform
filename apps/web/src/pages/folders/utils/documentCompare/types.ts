/** Shared types for document version comparison. Coordinates are PDF points at scale 1, top-left origin. */

/** Same text in both documents: used to keep the two viewers scrolled to matching content. */
export type AlignmentAnchor = { a: DocPosition; b: DocPosition }

/** `visual` = found by comparing page images (no text layer): no text values. */
export type ChangeCategory =
  'date' | 'format' | 'number' | 'page' | 'text' | 'visual'

export type ChangeType = 'added' | 'modified' | 'removed'

export type ComparisonResult = {
  alignment: AlignmentAnchor[]
  changes: DocumentChange[]
  counts: { added: number; modified: number; removed: number; total: number }
  /**
   * How much of the content matches, 0..1 (text: share of words unchanged; images: share of
   * page content unchanged). Very low means the versions are different documents.
   */
  similarity: number
  warnings: ComparisonWarning[]
}

export type ComparisonWarning = {
  /** `visualMode` = pages were compared as images, so changes have no text values. */
  code: 'lowConfidence' | 'noTextPages' | 'partialText' | 'visualMode'
  doc: 'a' | 'b' | 'both'
  pages: number[]
}

export type DocPosition = { page: number; y: number }

export type DocumentChange = {
  anchorA: DocPosition
  anchorB: DocPosition
  category: ChangeCategory
  field: null | string
  /** Category `format`: what changed in the text's style. */
  formatChanges?: FormatChange[]
  /** `document`: the style changed across most of the document (one summary card). */
  formatScope?: 'document'
  /** Category `format` with scope `document`: how many words have the new style. */
  formatWordCount?: number
  id: string
  inTable: boolean
  newContext: string
  /** Visual changes: image of the changed area in Doc 2 (data URL). */
  newImage?: string
  newText: string
  /** 1-based, in document order. */
  number: number
  /** Full line(s) around the change in Doc 1, for context. */
  oldContext: string
  /** Visual changes: image of the changed area in Doc 1 (data URL). */
  oldImage?: string
  /** Changed text in Doc 1 (empty when added). */
  oldText: string
  pagesA: number[]
  pagesB: number[]
  rectsA: HighlightRect[]
  rectsB: HighlightRect[]
  reviewReasons: ReviewReason[]
  reviewRequired: boolean
  section: null | string
  type: ChangeType
}

export type ExtractedDocument = {
  lines: TextLine[]
  pages: PageInfo[]
  tokens: TextToken[]
}

/** A style difference on text that is otherwise the same (category `format`). */
export type FormatChange =
  | { from: boolean; kind: 'bold' | 'italic'; to: boolean }
  | { from: number; kind: 'size'; to: number }
  | { from: string; kind: 'font'; to: string }

export type HighlightRect = {
  changeId: string
  h: number
  /** `marker` = where text was added/removed in the other document. */
  /** `format` = same text, different style (light highlight). */
  kind: 'format' | 'marker' | ChangeType
  page: number
  w: number
  x: number
  y: number
}

export type PageInfo = {
  hasText: boolean
  height: number
  page: number
  tokenCount: number
  width: number
}

/** Why a change needs a person to check it (translated in the UI). */
export type ReviewReason =
  | 'date'
  | 'largeBlock'
  | 'lowConfidence'
  | 'number'
  | 'pageAdded'
  | 'pageRemoved'
  | 'unreadable'
  | 'visual'

export type TextLine = {
  fontSize: number
  isHeading: boolean
  /** Table-like: several large gaps between words on one baseline. */
  isTableRow: boolean
  page: number
  text: string
  tokenEnd: number
  tokenStart: number
  y: number
}

export type TextToken = {
  /** Bold / heavy weight (font name or CSS weight). */
  bold?: boolean
  /** Font family without subset prefix and style suffix, e.g. "Helvetica". */
  font?: string
  /** Font size (points). */
  fontSize: number
  h: number
  italic?: boolean
  /** Index of the token's line in ExtractedDocument.lines. */
  line: number
  /** Normalised text used for comparing (quotes/dashes/spaces unified). */
  norm: string
  /** 1-based page number. */
  page: number
  /** Spreadsheet cell address (Sheet1!C5) when the word is in a cell. */
  ref?: string
  /** Text as it appears in the PDF. */
  text: string
  w: number
  x: number
  y: number
}

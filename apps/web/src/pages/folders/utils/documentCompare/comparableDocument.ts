import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { getItemFilePreviewSource } from '@/api/v6/uploadAndIndex'
import type { ExtractedDocument } from './types'
import { extractDocumentText, type ExtractProgress } from './extractPdfText'
import {
  docxToHtml,
  measureHtmlDocument,
  plainTextToHtml,
  spreadsheetToHtml,
} from './htmlDocument'

/**
 * One stored version, opened for comparison in the browser. Files are read only through the
 * authenticated item-file API (Authorization + X-Tenant-Id, like the document viewer), which
 * checks the user's access on every request. No OCR and no server-side conversion.
 *
 * - pdf:   pdf.js (text layer for the text diff, page images for scanned pages)
 * - image: decoded bitmap, compared as an image
 * - html:  Word (.docx via mammoth), spreadsheets (SheetJS) and text files, laid out as HTML
 */

const PDF_WORKER_URL = new URL(
  'pdfjs-dist/build/pdf.worker.min.js',
  import.meta.url,
).toString()

type PdfJsModule = typeof import('pdfjs-dist')
let pdfjsPromise: null | Promise<PdfJsModule> = null

export const loadPdfJs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((mod) => {
      const pdfjs = mod as PdfJsModule
      if (pdfjs.GlobalWorkerOptions)
        pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL
      return pdfjs
    })
  }
  return pdfjsPromise
}

export type ComparableDocument = {
  /** Converted HTML (kind `html`), already sanitised. */
  html?: string
  kind: ComparableKind
  pageCount: number
  size: null | number
  /** Spreadsheet was cut at MAX_SHEET_ROWS / columns. */
  truncated?: boolean
  destroy: () => void
  /** Reads the text (PDF text layer / converted HTML); images have none. */
  extract: (options: {
    onProgress?: ExtractProgress
    signal?: AbortSignal
  }) => Promise<ExtractedDocument>
  /** Draws a page into the canvas at `scale` (canvas pixels per page unit). */
  renderPage?: (
    page: number,
    canvas: HTMLCanvasElement,
    scale: number,
  ) => PageRender
}

export type ComparableKind = 'html' | 'image' | 'pdf'

export type PageRender = { promise: Promise<void>; cancel: () => void }

export type VersionLoadErrorCode =
  'accessDenied' | 'failed' | 'notFound' | 'tooLarge' | 'unsupported'

export class VersionLoadError extends Error {
  code: VersionLoadErrorCode
  constructor(code: VersionLoadErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

const PDF_EXTS = new Set(['pdf'])
const IMAGE_EXTS = new Set(['avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'webp'])
const WORD_EXTS = new Set(['docx'])
const SHEET_EXTS = new Set(['csv', 'ods', 'xls', 'xlsb', 'xlsm', 'xlsx'])
const TEXT_EXTS = new Set([
  'htm',
  'html',
  'json',
  'log',
  'md',
  'tsv',
  'txt',
  'xml',
])

/** Largest non-PDF file read into the browser for comparison. */
const MAX_INLINE_BYTES = 60 * 1024 * 1024

export type ComparableFileType = 'image' | 'pdf' | 'sheet' | 'text' | 'word'

export const comparableFileType = (
  fileName: string,
  contentType = '',
): ComparableFileType | null => {
  const ext = (fileName.split('.').pop() || '').toLowerCase()
  if (PDF_EXTS.has(ext)) return 'pdf'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (WORD_EXTS.has(ext)) return 'word'
  if (SHEET_EXTS.has(ext)) return 'sheet'
  if (TEXT_EXTS.has(ext)) return 'text'
  const type = contentType.toLowerCase()
  if (type.includes('pdf')) return 'pdf'
  if (type.startsWith('image/') && !type.includes('tif')) return 'image'
  if (type.startsWith('text/')) return 'text'
  return null
}

const statusError = (status: number) => {
  if (status === 401 || status === 403)
    return new VersionLoadError('accessDenied', String(status))
  if (status === 404 || status === 410)
    return new VersionLoadError('notFound', String(status))
  return new VersionLoadError('failed', String(status))
}

const probe = async (
  url: string,
  httpHeaders: Record<string, string>,
  signal?: AbortSignal,
) => {
  let response: Response
  try {
    response = await fetch(url, {
      headers: { ...httpHeaders, Range: 'bytes=0-0' },
      signal,
    })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new VersionLoadError('failed', 'network')
  }
  // Never read the probe body (a server without Range support would send the whole file).
  void response.body?.cancel().catch(() => undefined)
  if (!response.ok) throw statusError(response.status)
  const total = response.headers.get('Content-Range')?.split('/')[1]
  return {
    contentType: (response.headers.get('Content-Type') || '').toLowerCase(),
    size: total && /^\d+$/.test(total) ? Number(total) : null,
  }
}

const openPdf = async (
  url: string,
  httpHeaders: Record<string, string>,
  size: null | number,
  signal?: AbortSignal,
): Promise<ComparableDocument> => {
  const pdfjs = await loadPdfJs()
  const task = pdfjs.getDocument({
    disableRange: false,
    disableStream: false,
    httpHeaders,
    isEvalSupported: false,
    url,
  })
  const abort = () => void task.destroy()
  signal?.addEventListener('abort', abort, { once: true })
  let pdf: PDFDocumentProxy
  try {
    pdf = await task.promise
  } catch (error) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    const name = (error as { name?: string })?.name
    if (name === 'InvalidPDFException')
      throw new VersionLoadError('unsupported', 'invalid pdf')
    if (name === 'MissingPDFException')
      throw new VersionLoadError('notFound', 'missing')
    throw new VersionLoadError('failed', name || 'load')
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  return {
    kind: 'pdf',
    pageCount: pdf.numPages,
    size,
    destroy: () => void pdf.destroy(),
    extract: (options) => extractDocumentText(pdf, options),
    renderPage: (pageNumber, canvas, scale) => {
      let task: null | RenderTask = null
      let cancelled = false
      const promise = (async () => {
        const page = await pdf.getPage(pageNumber)
        if (cancelled) return
        const viewport = page.getViewport({ scale })
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        const context = canvas.getContext('2d')
        if (!context) return
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        task = page.render({ canvasContext: context, viewport })
        await task.promise
      })()
      return {
        promise,
        cancel: () => {
          cancelled = true
          task?.cancel()
        },
      }
    },
  }
}

const fetchWhole = async (
  url: string,
  httpHeaders: Record<string, string>,
  signal?: AbortSignal,
) => {
  let response: Response
  try {
    response = await fetch(url, { headers: httpHeaders, signal })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new VersionLoadError('failed', 'network')
  }
  if (!response.ok) throw statusError(response.status)
  return response.blob()
}

const openImage = async (blob: Blob): Promise<ComparableDocument> => {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(blob)
  } catch {
    throw new VersionLoadError('unsupported', 'image decode')
  }
  const width = bitmap.width
  const height = bitmap.height
  return {
    kind: 'image',
    pageCount: 1,
    size: blob.size,
    destroy: () => bitmap.close(),
    extract: async () => ({
      lines: [],
      pages: [{ hasText: false, height, page: 1, tokenCount: 0, width }],
      tokens: [],
    }),
    renderPage: (_page, canvas, scale) => {
      canvas.width = Math.max(1, Math.floor(width * scale))
      canvas.height = Math.max(1, Math.floor(height * scale))
      const context = canvas.getContext('2d')
      if (context) {
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      }
      return { promise: Promise.resolve(), cancel: () => undefined }
    },
  }
}

const openHtml = async (
  blob: Blob,
  type: 'sheet' | 'text' | 'word',
  sheetLabel: (name: string) => string,
): Promise<ComparableDocument> => {
  let html: string
  let truncated = false
  try {
    if (type === 'word') {
      html = await docxToHtml(await blob.arrayBuffer())
    } else if (type === 'sheet') {
      const sheet = await spreadsheetToHtml(
        await blob.arrayBuffer(),
        sheetLabel,
      )
      html = sheet.html
      truncated = sheet.truncated
    } else {
      html = plainTextToHtml(await blob.text())
    }
  } catch {
    throw new VersionLoadError('unsupported', 'convert')
  }
  return {
    html,
    kind: 'html',
    pageCount: 1,
    size: blob.size,
    truncated,
    destroy: () => undefined,
    extract: async ({ onProgress }) => {
      const doc = await measureHtmlDocument(html)
      onProgress?.(1, 1)
      return doc
    },
  }
}

export const openComparableVersion = async (
  repositoryId: string,
  itemId: string,
  fileName: string,
  options: { signal?: AbortSignal; sheetLabel: (name: string) => string },
): Promise<ComparableDocument> => {
  const { httpHeaders, url } = getItemFilePreviewSource(repositoryId, itemId)
  const head = await probe(url, httpHeaders, options.signal)
  const type = comparableFileType(fileName, head.contentType)
  if (!type) throw new VersionLoadError('unsupported', head.contentType)
  if (type === 'pdf')
    return openPdf(url, httpHeaders, head.size, options.signal)
  if (head.size && head.size > MAX_INLINE_BYTES)
    throw new VersionLoadError('tooLarge', String(head.size))
  const blob = await fetchWhole(url, httpHeaders, options.signal)
  if (type === 'image') return openImage(blob)
  return openHtml(blob, type, options.sheetLabel)
}

import type { RawPage } from './buildTemplate'
import { PAGE_SIZES } from '../designerModel'
import { analyseImage } from './analyseImage'
import { extractDocx } from './extractDocx'
import { extractPdf } from './extractPdf'
import { loadImageFile } from './imageUtils'

// Upload Document: picks the reader for the file type. Everything runs in
// the browser; nothing is sent to a server. (OCR downloads its English
// language data the first time, like the rest of the app's OCR.)
export type ImportKind = 'docx' | 'image' | 'pdf'

export const IMPORT_ACCEPT =
  '.pdf,.docx,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg,application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export const MAX_IMPORT_BYTES = 25 * 1024 * 1024

export const importKind = (file: File): ImportKind | null => {
  const name = file.name.toLowerCase()
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (name.endsWith('.docx')) return 'docx'
  if (/^image\/(png|jpe?g)$/.test(file.type) || /\.(png|jpe?g)$/.test(name))
    return 'image'
  return null
}

export interface ReadProgress {
  phase: 'ocr' | 'read'
  /** 0–1 for OCR. */
  fraction?: number
  page?: number
  pages?: number
}

/** Page size for a photo or scan: A4/Letter/... when the shape matches. */
export const pageForImage = (width: number, height: number) => {
  const ratio = height / width
  for (const size of PAGE_SIZES) {
    const portrait = size.height / size.width
    if (Math.abs(ratio - portrait) / portrait < 0.04)
      return { height: size.height, width: size.width }
    if (Math.abs(ratio - 1 / portrait) * portrait < 0.04)
      return { height: size.width, width: size.height }
  }
  const pageWidth = ratio >= 1 ? 210 : 297
  return { height: Number((pageWidth * ratio).toFixed(1)), width: pageWidth }
}

export const readDocument = async (
  file: File,
  onProgress: (p: ReadProgress) => void,
): Promise<RawPage[]> => {
  const kind = importKind(file)
  if (kind === 'pdf') {
    return extractPdf(
      await file.arrayBuffer(),
      ({ page, pages, phase }) => onProgress({ page, pages, phase }),
      (fraction) => onProgress({ fraction, phase: 'ocr' }),
    )
  }
  if (kind === 'docx') {
    onProgress({ phase: 'read' })
    return extractDocx(await file.arrayBuffer())
  }
  if (kind === 'image') {
    onProgress({ page: 1, pages: 1, phase: 'read' })
    const img = await loadImageFile(file)
    const page = pageForImage(img.naturalWidth, img.naturalHeight)
    onProgress({ fraction: 0, phase: 'ocr' })
    return [
      await analyseImage(img, page, {
        onProgress: (fraction) => onProgress({ fraction, phase: 'ocr' }),
      }),
    ]
  }
  throw new Error('unsupported')
}

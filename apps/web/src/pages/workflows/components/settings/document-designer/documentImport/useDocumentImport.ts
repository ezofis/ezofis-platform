import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import showToast from '@/components/base/toast/showToast'
import type { DocTemplate } from '../designerModel'
import { buildTemplate } from './buildTemplate'
import { importKind, MAX_IMPORT_BYTES, readDocument } from './readDocument'

export interface ImportState {
  built: number
  /** Under the active step, e.g. "Page 2 of 4". */
  detail: string
  fileName: string
  /** 0–1 over the whole import. */
  progress: number
  step: ImportStep
  total: number
}

export type ImportStep = 'build' | 'done' | 'read' | 'structure' | 'text'

interface Args {
  templateRef: { current: DocTemplate }
  /** Shows a template without recording history (the build animation). */
  replace: (value: DocTemplate) => void
  showPage: (index: number) => void
  /** Puts the finished template in place as one undo step. */
  onFinish: (origin: DocTemplate, result: DocTemplate) => void
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Upload Document → read the file in the browser → build the template and
 * reveal its elements a few at a time, with a shimmer on each new one.
 */
export default function useDocumentImport({
  replace,
  showPage,
  templateRef,
  onFinish,
}: Args) {
  const { t } = useLingui()
  const [state, setState] = useState<ImportState | null>(null)
  const [appearing, setAppearing] = useState<Map<number, Set<string>>>(
    () => new Map(),
  )
  const cancelled = useRef(false)
  const running = useRef(false)

  const patch = (next: Partial<ImportState>) =>
    setState((prev) => (prev ? { ...prev, ...next } : prev))

  const start = async (file: File) => {
    if (running.current) return
    const kind = importKind(file)
    if (!kind) {
      showToast({
        message: t`Upload a PDF, Word (.docx), JPG or PNG file.`,
        variant: 'error',
      })
      return
    }
    if (file.size > MAX_IMPORT_BYTES) {
      showToast({
        message: t`That file is too large. Upload a file under 25 MB.`,
        variant: 'error',
      })
      return
    }
    running.current = true
    cancelled.current = false
    const origin = templateRef.current
    setState({
      built: 0,
      detail: '',
      fileName: file.name,
      progress: 0.03,
      step: 'read',
      total: 0,
    })
    try {
      const pages = await readDocument(file, (p) => {
        if (p.phase === 'ocr') {
          const pct = Math.round((p.fraction || 0) * 100)
          patch({
            detail: t`Reading the text in the picture… ${pct}%`,
            progress: 0.1 + (p.fraction || 0) * 0.45,
            step: 'text',
          })
          return
        }
        const page = p.page ?? 1
        const pages = p.pages ?? 1
        patch({
          detail: pages > 1 ? t`Page ${page} of ${pages}` : '',
          progress: 0.05 + (page / pages) * 0.35,
          step: kind === 'image' ? 'read' : 'text',
        })
      })
      if (cancelled.current) return
      patch({ detail: '', progress: 0.6, step: 'structure' })
      await wait(450)
      if (cancelled.current) return

      const result = buildTemplate(pages, origin, {
        box: t`Box`,
        image: t`Image`,
        line: t`Line`,
        table: t`Table`,
        text: t`Text`,
      })
      const total = result.schemas.reduce((n, els) => n + els.length, 0)
      if (!total) {
        showToast({
          message: t`Nothing could be read from that file. Try a clearer copy.`,
          variant: 'error',
        })
        return
      }

      // Reveal: empty pages first, then the elements a few at a time.
      const shown: DocTemplate = {
        ...result,
        schemas: result.schemas.map(() => []),
      }
      replace(shown)
      patch({ built: 0, progress: 0.65, step: 'build', total })
      await wait(120)
      const frames = Math.min(70, Math.max(12, Math.ceil(total / 3)))
      const batch = Math.max(1, Math.ceil(total / frames))
      const delay = Math.max(25, Math.min(70, 2600 / frames))
      let built = 0
      for (let p = 0; p < result.schemas.length; p++) {
        if (cancelled.current) return
        showPage(p)
        const els = result.schemas[p]
        for (let i = 0; i < els.length; i += batch) {
          if (cancelled.current) return
          const added = els.slice(i, i + batch)
          shown.schemas = shown.schemas.map((page, j) =>
            j === p ? els.slice(0, i + batch) : page,
          )
          replace({ ...shown })
          setAppearing((prev) => {
            const next = new Map(prev)
            next.set(
              p,
              new Set([...(prev.get(p) || []), ...added.map((e) => e.name)]),
            )
            return next
          })
          built += added.length
          patch({
            built,
            detail: t`Placing element ${built} of ${total}`,
            progress: 0.65 + (built / total) * 0.33,
          })
          await wait(delay)
        }
      }
      if (cancelled.current) return
      onFinish(origin, result)
      showPage(0)
      patch({ detail: '', progress: 1, step: 'done' })
      const fileName = file.name
      showToast({
        message: t`Template built from ${fileName}. Check it, then Save.`,
        variant: 'success',
      })
      await wait(1100)
    } catch (error) {
      console.warn('[document-designer] upload failed', error)
      replace(origin)
      showToast({
        message: t`That document could not be read. It may be damaged or password protected.`,
        variant: 'error',
      })
    } finally {
      if (cancelled.current) replace(origin)
      running.current = false
      setState(null)
      setAppearing(new Map())
    }
  }

  const cancel = () => {
    cancelled.current = true
  }

  return { appearing, cancel, start, state }
}

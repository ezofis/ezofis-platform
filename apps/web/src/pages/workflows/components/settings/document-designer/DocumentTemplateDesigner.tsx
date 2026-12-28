import { useLingui } from '@lingui/react/macro'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import DesignerCanvas from './DesignerCanvas'
import DesignerElementView from './DesignerElementView'
import {
  addPage,
  alignElements,
  bindElement,
  clone,
  computeLayout,
  copyElementToAllPages,
  createBoundElement,
  createElement,
  createPreset,
  distributeElements,
  type DocTemplate,
  type ElementKind,
  FIELDS_LINKED_KEY,
  fillWithField,
  getPageSize,
  isDataBound,
  isTypedText,
  keepsTableHead,
  MM_TO_PX,
  moveBy,
  movePage,
  parseTemplate,
  placeAt,
  type PresetKind,
  removePage,
  renameElement,
  serializeTemplate,
  type TemplateElement,
  unbindElement,
  uniqueName,
  updateElements,
  updatePage,
  withLayoutPositions,
  type WorkflowField,
} from './designerModel'
import DesignerProperties from './DesignerProperties'
import DesignerSidebar from './DesignerSidebar'
import DocumentImportCard from './documentImport/DocumentImportCard'
import { IMPORT_ACCEPT } from './documentImport/readDocument'
import useDocumentImport from './documentImport/useDocumentImport'
import { autoLinkFields, dropFieldOnElement, markValueSpots } from './fieldDrop'
import useWorkflowFields from './useWorkflowFields'

interface Props {
  initialJson: string
  opened: boolean
  /**
   * Settings › Document Designer: no workflow, so uploaded values become
   * empty value spots named after their labels instead of linked fields.
   */
  library?: boolean
  /** A dialog of the parent is open over the designer: keys are left alone. */
  paused?: boolean
  /** Toast after saving; null shows none (the parent reports it). */
  savedMessage?: null | string
  title?: string
  onClose: () => void
  /** Return false to keep the designer open (the parent asks something first). */
  onSave: (json: string) => boolean | void
}

const HISTORY_LIMIT = 60
const COALESCE_MS = 800
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2]

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

export default function DocumentTemplateDesigner({
  initialJson,
  library,
  opened,
  paused,
  savedMessage,
  title,
  onClose,
  onSave,
}: Props) {
  const { t } = useLingui()
  const workflowFields = useWorkflowFields()
  // The workflow store can still hold a workflow opened earlier: Settings
  // has no workflow fields.
  const fields = library ? [] : workflowFields.fields
  const hasForm = !library && workflowFields.hasForm
  const isLoading = !library && workflowFields.isLoading

  const [template, setTemplate] = useState<DocTemplate>(() =>
    parseTemplate(initialJson),
  )
  const [pageIndex, setPageIndex] = useState(0)
  const [selected, setSelected] = useState<string[]>([])
  const [zoom, setZoom] = useState(1)
  const [preview, setPreview] = useState(false)
  const [showGrid, setShowGrid] = useState(true)
  const [snapOn, setSnapOn] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [confirmDeletePage, setConfirmDeletePage] = useState(false)
  const [editing, setEditing] = useState<null | string>(null)
  const [pendingUpload, setPendingUpload] = useState<File | null>(null)
  const [, forceHistory] = useState(0)

  const undoRef = useRef<DocTemplate[]>([])
  const redoRef = useRef<DocTemplate[]>([])
  const lastEditRef = useRef<{ at: number; key: string } | null>(null)
  const originRef = useRef<DocTemplate | null>(null)
  const clipboardRef = useRef<TemplateElement[]>([])
  const importRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageRefs = useRef<(HTMLDivElement | null)[]>([])
  const pageIndexRef = useRef(0)
  const pendingScrollRef = useRef<null | number>(null)
  // Page of the text being typed into, so it saves there even if the
  // current page changes before the editor closes.
  const editingPageRef = useRef(0)

  // Reload the template each time the designer opens.
  useEffect(() => {
    if (!opened) return
    replace(parseTemplate(initialJson))
    setPageIndex(0)
    setSelected([])
    setEditing(null)
    setPreview(false)
    setDirty(false)
    undoRef.current = []
    redoRef.current = []
    lastEditRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])

  const page = getPageSize(template)
  const safePage = Math.min(pageIndex, template.schemas.length - 1)
  const elements = useMemo(
    () => template.schemas[safePage] || [],
    [template, safePage],
  )
  const selectedEls = elements.filter((el) => selected.includes(el.name))
  const scale = MM_TO_PX * zoom
  const snapStep = snapOn ? 0.5 : 0

  /** Apply a change and record it for undo. Same-key edits in a row merge. */
  const templateRef = useRef(template)
  templateRef.current = template

  const replace = useCallback((value: DocTemplate) => {
    templateRef.current = value
    setTemplate(value)
  }, [])

  const commit = useCallback(
    (
      next: DocTemplate | ((prev: DocTemplate) => DocTemplate),
      coalesceKey?: string,
    ) => {
      const prev = templateRef.current
      const value = typeof next === 'function' ? next(prev) : next
      if (value === prev) return
      const now = Date.now()
      const last = lastEditRef.current
      const merge =
        !!coalesceKey &&
        last?.key === coalesceKey &&
        now - last.at < COALESCE_MS
      if (!merge) {
        undoRef.current = [...undoRef.current, prev].slice(-HISTORY_LIMIT)
        redoRef.current = []
      }
      lastEditRef.current = coalesceKey ? { at: now, key: coalesceKey } : null
      replace(value)
      setDirty(true)
      forceHistory((n) => n + 1)
    },
    [replace],
  )

  const stepHistory = useCallback(
    (from: { current: DocTemplate[] }, to: { current: DocTemplate[] }) => {
      const target = from.current[from.current.length - 1]
      if (!target) return
      from.current = from.current.slice(0, -1)
      to.current = [...to.current, templateRef.current]
      lastEditRef.current = null
      replace(target)
      setSelected([])
      setDirty(true)
      forceHistory((n) => n + 1)
    },
    [replace],
  )
  const undo = useCallback(() => stepHistory(undoRef, redoRef), [stepHistory])

  // --- link fields by label ---------------------------------------------------

  /**
   * Put workflow fields into the values their labels name ("QUOTE #",
   * "Customer:") and into matching tables, on every page. One undo step.
   */
  const linkFields = (afterUpload: boolean) => {
    const tpl = templateRef.current
    const size = getPageSize(tpl)
    const linked: WorkflowField[] = []
    const schemas = tpl.schemas.map((els) => {
      const result = autoLinkFields(els, fields, size.width)
      linked.push(...result.linked)
      return result.page
    })
    if (!linked.length) {
      if (!afterUpload)
        showToast({
          message: t`No labels in the design match a workflow field name. Drag fields onto the values instead.`,
          variant: 'default',
        })
      return
    }
    commit({ ...tpl, schemas })
    setSelected([])
    const count = linked.length
    const names = linked
      .slice(0, 4)
      .map((f) => f.label)
      .join(', ')
    showToast({
      message:
        count > 4
          ? t`Linked ${count} workflow fields to their values (${names}…). Undo with Ctrl+Z.`
          : t`Linked ${count} workflow fields to their values (${names}). Undo with Ctrl+Z.`,
      variant: 'success',
    })
  }

  /**
   * Without workflow fields: turn the values beside labels into empty value
   * spots and give each table one empty row. One undo step.
   */
  const markSpots = (afterUpload: boolean) => {
    const tpl = templateRef.current
    const size = getPageSize(tpl)
    let count = 0
    const schemas = tpl.schemas.map((els) => {
      const result = markValueSpots(els, size.width)
      count += result.count
      return result.page
    })
    if (!count) {
      if (!afterUpload)
        showToast({
          message: t`No label and value pairs or tables were found. Add Text or Table elements for the values instead.`,
          variant: 'default',
        })
      return
    }
    commit({ ...tpl, schemas })
    setSelected([])
    showToast({
      message: t`Made ${count} value areas and tables empty, ready for values. Undo with Ctrl+Z.`,
      variant: 'success',
    })
  }

  // A saved template picked in a workflow: link its values to the workflow's
  // fields the first time it opens, if nothing is linked yet. Once the block
  // has been saved (FIELDS_LINKED_KEY) the design is left as the user made
  // it: fields they removed or values they typed stay that way.
  const autoLinkedRef = useRef(false)
  useEffect(() => {
    if (!opened) {
      autoLinkedRef.current = false
      return
    }
    if (library || autoLinkedRef.current || !fields.length) return
    autoLinkedRef.current = true
    if (templateRef.current[FIELDS_LINKED_KEY]) return
    const els = templateRef.current.schemas.flat()
    if (!els.length || els.some((el) => el.sourceFieldId)) return
    linkFields(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, library, fields])

  // --- upload document -------------------------------------------------------

  const importer = useDocumentImport({
    replace,
    templateRef,
    showPage: (index) => {
      pageIndexRef.current = index
      setPageIndex(index)
      requestAnimationFrame(() =>
        pageRefs.current[index]?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        }),
      )
    },
    onFinish: (origin, result) => {
      undoRef.current = [...undoRef.current, origin].slice(-HISTORY_LIMIT)
      redoRef.current = []
      lastEditRef.current = null
      replace(result)
      setSelected([])
      setDirty(true)
      forceHistory((n) => n + 1)
      // Values next to labels that name a workflow field are linked at once
      // (a separate undo step, so Ctrl+Z keeps the uploaded design). Without
      // a workflow they become empty value spots.
      if (library) markSpots(true)
      else linkFields(true)
    },
  })
  const importing = importer.state
  const scanning =
    !!importing && ['read', 'structure', 'text'].includes(importing.step)

  const uploadDocument = (file: File | undefined) => {
    if (!file) return
    setPreview(false)
    setSelected([])
    setEditing(null)
    if (templateRef.current.schemas.some((els) => els.length))
      setPendingUpload(file)
    else void importer.start(file)
  }
  const redo = useCallback(() => stepHistory(redoRef, undoRef), [stepHistory])

  // --- adding elements ---------------------------------------------------

  /**
   * Where a clicked component lands: the middle of the part of the page that
   * is on screen, nudged a little for each element so clicks don't stack.
   */
  const nextSpot = (pageIdx = safePage) => {
    const n = (template.schemas[pageIdx] || []).length % 6
    let x = 15
    let y = 20
    const box = scrollRef.current?.getBoundingClientRect()
    const sheet = pageRefs.current[pageIdx]
      ?.querySelector('[role="application"]')
      ?.getBoundingClientRect()
    if (box && sheet) {
      const top = Math.max(0, (box.top - sheet.top) / scale)
      const bottom = Math.min(page.height, (box.bottom - sheet.top) / scale)
      const left = Math.max(0, (box.left - sheet.left) / scale)
      if (bottom > top) {
        y = (top + bottom) / 2 - 10
        x = left + 15
      }
    }
    return {
      x: Math.round(Math.min(Math.max(0, x + n * 4), page.width - 30)),
      y: Math.round(Math.min(Math.max(0, y + n * 5), page.height - 15)),
    }
  }

  const insert = (added: TemplateElement[], pageIdx = safePage) => {
    if (!added.length) return
    commit((tpl) => updatePage(tpl, pageIdx, (els) => [...els, ...added]))
    if (pageIdx !== safePage) {
      pageIndexRef.current = pageIdx
      setPageIndex(pageIdx)
    }
    setSelected(added.map((el) => el.name))
    // A new text is ready to type into straight away.
    if (added.length === 1 && isTypedText(added[0])) {
      editingPageRef.current = pageIdx
      setEditing(added[0].name)
    }
  }

  const presetNames = () => ({
    footerLeft: t`Footer Left`,
    footerLeftText: t`Company name  |  Address`,
    footerLine: t`Footer Line`,
    footerRight: t`Footer Right`,
    footerRightText: t`www.example.com`,
    headerBand: t`Header Band`,
    headerTitle: t`Header Title`,
    headerTitleText: t`DOCUMENT TITLE`,
    label: t`Label`,
    labelText: t`LABEL`,
    notes: t`Notes`,
    notesLabel: t`Notes Label`,
    signature: t`Signature`,
    signatureLabel: t`Signature Label`,
    signatureLine: t`Signature Line`,
    signatureText: t`Authorised signature`,
    value: t`Value`,
    watermark: t`Watermark`,
    watermarkText: t`DRAFT`,
  })

  const addPreset = (
    kind: PresetKind,
    at?: { x: number; y: number },
    pageIdx = safePage,
  ) =>
    insert(
      createPreset(
        kind,
        at ?? nextSpot(pageIdx),
        template.schemas[pageIdx] || [],
        page,
        presetNames(),
      ),
      pageIdx,
    )

  const componentLabel = (kind: ElementKind) =>
    ({
      image: t`Image`,
      line: t`Line`,
      multiLineText: t`Multi-Line Text`,
      rectangle: t`Rectangle`,
      smartText: t`Smart Text`,
      table: t`Table`,
      text: t`Text`,
    })[kind]

  const addComponent = (
    kind: ElementKind,
    at?: { x: number; y: number },
    pageIdx = safePage,
  ) =>
    insert(
      [
        createElement(
          kind,
          at ?? nextSpot(pageIdx),
          template.schemas[pageIdx] || [],
          componentLabel(kind),
        ),
      ],
      pageIdx,
    )

  const addField = (
    field: WorkflowField,
    at?: { x: number; y: number },
    pageIdx = safePage,
  ) =>
    insert(
      [
        createBoundElement(
          field,
          at ?? nextSpot(pageIdx),
          template.schemas[pageIdx] || [],
        ),
      ],
      pageIdx,
    )

  /** A field dropped onto an element: that element now shows the field. */
  const fillElement = (field: WorkflowField, name: string, pageIdx: number) => {
    const result = dropFieldOnElement(
      template.schemas[pageIdx] || [],
      name,
      field,
      page.width,
    )
    if (!result) return false
    commit((tpl) => updatePage(tpl, pageIdx, () => result.page))
    if (pageIdx !== safePage) {
      pageIndexRef.current = pageIdx
      setPageIndex(pageIdx)
    }
    setEditing(null)
    setSelected([result.name])
    const label = field.label
    showToast({
      message: result.table
        ? t`“${label}” columns mapped to the table headers. Rows come from the request.`
        : t`“${label}” now fills this spot when the PDF is generated.`,
      variant: 'success',
    })
    return true
  }

  const onDropItem = (
    payload: string,
    at: { x: number; y: number },
    pageIdx: number,
    target?: string,
  ) => {
    const [kind, id] = payload.split(':')
    if (kind === 'component') addComponent(id as ElementKind, at, pageIdx)
    if (kind === 'preset') addPreset(id as PresetKind, at, pageIdx)
    if (kind === 'field') {
      const field = fields.find((f) => f.id === id)
      if (!field) return
      if (target && fillElement(field, target, pageIdx)) return
      addField(field, at, pageIdx)
    }
  }

  const startEditing = (pageIdx: number, name: string) => {
    const el = template.schemas[pageIdx]?.find((x) => x.name === name)
    if (!el) return
    if (isTypedText(el)) {
      if (pageIdx !== safePage) {
        pageIndexRef.current = pageIdx
        setPageIndex(pageIdx)
      }
      setSelected([name])
      editingPageRef.current = pageIdx
      setEditing(name)
      return
    }
    if (el.type === 'smartText') {
      showToast({
        message: t`Edit a Smart Text's parts in the Data tab on the right.`,
        variant: 'default',
      })
    } else if (isDataBound(el)) {
      showToast({
        message: t`This value comes from a workflow field when the PDF is generated, so it can't be typed.`,
        variant: 'default',
      })
    }
  }

  const commitEditing = (name: string, value: null | string) => {
    setEditing(null)
    if (value == null) return
    commit((tpl) =>
      updateElements(tpl, editingPageRef.current, [name], (el) =>
        el.content === value ? el : { ...el, content: value },
      ),
    )
  }

  // --- editing selection -------------------------------------------------

  const updateSelected = (
    update: (el: TemplateElement) => TemplateElement,
    key?: string,
  ) => commit((tpl) => updateElements(tpl, safePage, selected, update), key)

  const deleteSelected = () => {
    if (!selected.length) return
    commit((tpl) =>
      updatePage(tpl, safePage, (els) =>
        els
          .filter((el) => !selected.includes(el.name))
          .map((el) => {
            if (!el.flowAfter || !selected.includes(el.flowAfter)) return el
            const next = { ...el }
            delete next.flowAfter
            delete next.flowGap
            return next
          }),
      ),
    )
    setSelected([])
  }

  const pasteElements = (source: TemplateElement[], offset: number) => {
    if (!source.length) return
    const names: string[] = []
    commit((tpl) =>
      updatePage(tpl, safePage, (els) => {
        const out = [...els]
        for (const el of source) {
          const copy = moveBy(clone(el), offset, offset)
          copy.name = uniqueName(el.name, out)
          // A copied element no longer follows its original's anchor.
          if (copy.flowAfter && !out.some((x) => x.name === copy.flowAfter))
            delete copy.flowAfter
          out.push(copy)
          names.push(copy.name)
        }
        return out
      }),
    )
    setSelected(names)
  }

  const duplicateSelected = () => pasteElements(selectedEls, 4)

  const reorder = (name: string, direction: 'down' | 'up') =>
    commit((tpl) =>
      updatePage(tpl, safePage, (els) => {
        const i = els.findIndex((el) => el.name === name)
        // "up" = towards the front = later in the array.
        const j = direction === 'up' ? i + 1 : i - 1
        if (i < 0 || j < 0 || j >= els.length) return els
        const next = [...els]
        ;[next[i], next[j]] = [next[j], next[i]]
        return next
      }),
    )

  const applyPositions = (positions: Map<string, { x: number; y: number }>) => {
    if (!positions.size) return
    commit((tpl) =>
      updatePage(tpl, safePage, (els) => {
        const layout = computeLayout(els)
        return els.map((el) => {
          const at = positions.get(el.name)
          return at ? placeAt(el, at.x, at.y, layout, els) : el
        })
      }),
    )
  }

  // Selected elements at the place they are drawn (flowing ones included).
  const selectedDrawn = () =>
    withLayoutPositions(selectedEls, computeLayout(elements))

  // --- pages -------------------------------------------------------------

  pageIndexRef.current = safePage

  const activatePage = (index: number) => {
    if (index === pageIndexRef.current) return
    pageIndexRef.current = index
    setPageIndex(index)
    setSelected([])
    setEditing(null)
  }

  const goToPage = (index: number) => {
    const target = Math.max(0, Math.min(index, template.schemas.length - 1))
    activatePage(target)
    pageRefs.current[target]?.scrollIntoView({ block: 'start' })
  }

  /** The page in view becomes the current page while scrolling. */
  const onCanvasScroll = () => {
    const box = scrollRef.current
    if (!box) return
    const line = box.getBoundingClientRect().top + box.clientHeight * 0.35
    let current = 0
    pageRefs.current.forEach((node, i) => {
      if (node && node.getBoundingClientRect().top <= line) current = i
    })
    activatePage(current)
  }

  // Bring a newly added page into view once it is rendered.
  useEffect(() => {
    const target = pendingScrollRef.current
    if (target == null) return
    pendingScrollRef.current = null
    pageRefs.current[target]?.scrollIntoView({ block: 'start' })
  }, [template.schemas.length])

  const handleAddPage = (mode: 'blank' | 'duplicate') => {
    const kept = template.schemas
      .flat()
      .filter((el) => el.keepOnEveryPage).length
    commit((tpl) => addPage(tpl, safePage, mode))
    pageIndexRef.current = safePage + 1
    pendingScrollRef.current = safePage + 1
    setPageIndex(safePage + 1)
    setSelected([])
    setEditing(null)
    if (mode === 'blank' && kept) {
      showToast({
        message: t`The new page starts with the elements marked "Keep on every page". Change them on this page if needed.`,
        variant: 'success',
      })
    }
  }

  const handleDeletePage = () => {
    commit((tpl) => removePage(tpl, safePage))
    setPageIndex(Math.max(0, safePage - 1))
    setSelected([])
    setConfirmDeletePage(false)
  }

  // --- zoom --------------------------------------------------------------

  const fitWidth = () => {
    const width = scrollRef.current?.clientWidth || 800
    const fit = (width - 96) / (page.width * MM_TO_PX)
    setZoom(Math.max(0.4, Math.min(2.5, Number(fit.toFixed(2)))))
  }

  const stepZoom = (dir: 1 | -1) => {
    const steps = dir === 1 ? ZOOM_STEPS : [...ZOOM_STEPS].reverse()
    const next = steps.find((z) =>
      dir === 1 ? z > zoom + 0.01 : z < zoom - 0.01,
    )
    if (next) setZoom(next)
  }

  // --- save / close / import / export ------------------------------------

  const handleSave = () => {
    // A workflow block's copy remembers it was saved, so its fields are never
    // linked by label again (see the open effect above).
    const saved: DocTemplate = library
      ? { ...template }
      : { ...template, [FIELDS_LINKED_KEY]: true }
    if (library) delete saved[FIELDS_LINKED_KEY]
    if (onSave(serializeTemplate(saved)) === false) return
    setDirty(false)
    const message =
      savedMessage === undefined
        ? t`Template saved to the Document Generator block.`
        : savedMessage
    if (message) showToast({ message, variant: 'success' })
    onClose()
  }

  const requestClose = () => (dirty ? setConfirmClose(true) : onClose())

  const exportJson = () => {
    const blob = new Blob([serializeTemplate(template)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${String(template.template || 'document-template')}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const importJson = async (file: File | undefined) => {
    if (!file) return
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      if (!parsed || !Array.isArray(parsed.schemas))
        throw new Error('no schemas')
      commit(parseTemplate(parsed))
      setPageIndex(0)
      setSelected([])
      showToast({
        message: t`Template imported. Save to keep it.`,
        variant: 'success',
      })
    } catch {
      showToast({
        message: t`That file is not a template JSON with "schemas".`,
        variant: 'error',
      })
    }
  }

  // --- keyboard ----------------------------------------------------------

  useEffect(() => {
    if (!opened) return
    const onKey = (e: KeyboardEvent) => {
      if (paused || importing || pendingUpload) return
      if (isTyping(e.target) || confirmClose || confirmDeletePage) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault()
        return undo()
      }
      if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault()
        return redo()
      }
      if (mod && key === 's') {
        e.preventDefault()
        return handleSave()
      }
      if (preview) {
        if (key === 'escape') setPreview(false)
        return
      }
      if (mod && key === 'a') {
        e.preventDefault()
        return setSelected(elements.map((el) => el.name))
      }
      if (mod && key === 'c' && selectedEls.length) {
        clipboardRef.current = clone(selectedEls)
        return
      }
      if (mod && key === 'v' && clipboardRef.current.length) {
        e.preventDefault()
        // Same page: offset the copy. Another page: keep the same spot.
        const samePage = clipboardRef.current.every((c) =>
          elements.some((el) => el.name === c.name),
        )
        return pasteElements(clipboardRef.current, samePage ? 4 : 0)
      }
      if (mod && key === 'd') {
        e.preventDefault()
        return duplicateSelected()
      }
      if (key === 'escape') return setSelected([])
      if ((key === 'delete' || key === 'backspace') && selected.length) {
        e.preventDefault()
        return deleteSelected()
      }
      const arrows: Record<string, [number, number]> = {
        arrowdown: [0, 1],
        arrowleft: [-1, 0],
        arrowright: [1, 0],
        arrowup: [0, -1],
      }
      if (arrows[key] && selected.length) {
        e.preventDefault()
        const step = e.shiftKey ? 5 : 1
        const [dx, dy] = arrows[key]
        updateSelected((el) => moveBy(el, dx * step, dy * step), 'nudge')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    if (!opened) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [opened])

  if (!opened) return null

  const single = selected.length === 1 ? selectedEls[0] : undefined
  const pageCount = template.schemas.length
  const singleName = single?.name ?? ''
  const currentPageNumber = safePage + 1

  return createPortal(
    <div
      aria-label={t`Document template designer`}
      aria-modal='true'
      className='animate-in fade-in fixed inset-0 z-[199] flex flex-col bg-gray-2 font-sans duration-150'
      role='dialog'
    >
      {/* Top bar */}
      <header className='flex min-h-16 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-4 bg-white px-4 py-2'>
        <div className='flex shrink-0 items-center gap-2.5'>
          <span className='flex size-9 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
            <Icon className='size-5' name='lucide:file-text' />
          </span>
          <div className='max-w-56 min-w-0'>
            <div className='truncate text-15 font-semibold text-gray-12'>
              {t`Document Designer`}
              {dirty && (
                <span className='ml-2 text-11 font-medium text-orange-11'>{t`Unsaved`}</span>
              )}
            </div>
            <div className='truncate text-12 text-gray-10'>
              {title || String(template.template || '')}
            </div>
          </div>
        </div>

        <div className='mx-auto flex shrink-0 items-center gap-1 rounded-xl border border-gray-4 bg-gray-1 px-1.5 py-1'>
          <IconButton
            ariaLabel={t`Previous page`}
            disabled={safePage === 0}
            icon='lucide:chevron-left'
            size='sm'
            variant='ghost'
            onClick={() => goToPage(safePage - 1)}
          />
          <span className='min-w-12 text-center text-13 font-medium text-gray-12 tabular-nums'>
            {safePage + 1} / {pageCount}
          </span>
          <IconButton
            ariaLabel={t`Next page`}
            disabled={safePage >= pageCount - 1}
            icon='lucide:chevron-right'
            size='sm'
            variant='ghost'
            onClick={() => goToPage(safePage + 1)}
          />
          <span className='mx-1 h-5 w-px bg-gray-5' />
          <Button
            icon='lucide:plus'
            label={t`Add Page`}
            size='xs'
            variant='ghost'
            onClick={() => handleAddPage('blank')}
          />
          <IconButton
            ariaLabel={t`Duplicate page`}
            icon='lucide:copy'
            size='sm'
            tooltip={t`Duplicate page`}
            variant='ghost'
            onClick={() => handleAddPage('duplicate')}
          />
          <IconButton
            ariaLabel={t`Delete page`}
            color='red'
            disabled={pageCount <= 1 && !elements.length}
            icon='lucide:file-x'
            size='sm'
            tooltip={t`Delete page`}
            variant='ghost'
            onClick={() => setConfirmDeletePage(true)}
          />
          <span className='mx-1 h-5 w-px bg-gray-5' />
          <IconButton
            ariaLabel={t`Zoom out`}
            icon='lucide:zoom-out'
            size='sm'
            variant='ghost'
            onClick={() => stepZoom(-1)}
          />
          <button
            className='min-w-12 rounded px-1 text-13 font-medium text-gray-12 tabular-nums hover:bg-gray-3'
            title={t`Fit to width`}
            type='button'
            onClick={fitWidth}
          >
            {Math.round(zoom * 100)}%
          </button>
          <IconButton
            ariaLabel={t`Zoom in`}
            icon='lucide:zoom-in'
            size='sm'
            variant='ghost'
            onClick={() => stepZoom(1)}
          />
          <span className='mx-1 h-5 w-px bg-gray-5' />
          <IconButton
            ariaLabel={t`Grid`}
            color={showGrid ? 'primary' : 'gray'}
            icon='lucide:grid-3x3'
            size='sm'
            tooltip={t`Show grid`}
            variant={showGrid ? 'subtle' : 'ghost'}
            onClick={() => setShowGrid((v) => !v)}
          />
          <IconButton
            ariaLabel={t`Snap`}
            color={snapOn ? 'primary' : 'gray'}
            icon='lucide:magnet'
            size='sm'
            tooltip={t`Snap to grid and other elements`}
            variant={snapOn ? 'subtle' : 'ghost'}
            onClick={() => setSnapOn((v) => !v)}
          />
        </div>

        <div className='ml-auto flex shrink-0 items-center gap-1.5'>
          <IconButton
            ariaLabel={t`Undo`}
            disabled={!undoRef.current.length}
            icon='lucide:undo-2'
            size='md'
            tooltip={t`Undo (Ctrl+Z)`}
            variant='ghost'
            onClick={undo}
          />
          <IconButton
            ariaLabel={t`Redo`}
            disabled={!redoRef.current.length}
            icon='lucide:redo-2'
            size='md'
            tooltip={t`Redo (Ctrl+Y)`}
            variant='ghost'
            onClick={redo}
          />
          <Button
            color='primary'
            label={t`Upload Document`}
            leftSection={<AiBrandIcon className='size-4' />}
            size='sm'
            title={t`Upload a PDF, Word, JPG or PNG and AI rebuilds it as an editable template`}
            variant='outline'
            onClick={() => uploadRef.current?.click()}
          />
          {library ? (
            <IconButton
              ariaLabel={t`Find value areas`}
              icon='lucide:text-cursor-input'
              size='md'
              tooltip={t`Empty the values beside labels and the table rows, so they are filled in when the document is made`}
              variant='ghost'
              onClick={() => markSpots(false)}
            />
          ) : (
            <IconButton
              ariaLabel={t`Link fields to values`}
              disabled={!fields.length}
              icon='lucide:link-2'
              size='md'
              tooltip={t`Link workflow fields to the values their labels name`}
              variant='ghost'
              onClick={() => linkFields(false)}
            />
          )}
          <IconButton
            ariaLabel={t`Import JSON`}
            icon='lucide:file-up'
            size='md'
            tooltip={t`Import template JSON`}
            variant='ghost'
            onClick={() => importRef.current?.click()}
          />
          <IconButton
            ariaLabel={t`Export JSON`}
            icon='lucide:file-down'
            size='md'
            tooltip={t`Download template JSON`}
            variant='ghost'
            onClick={exportJson}
          />
          <Button
            color='secondary'
            icon={preview ? 'lucide:pencil' : 'lucide:eye'}
            label={preview ? t`Edit` : t`Preview`}
            size='sm'
            variant={preview ? 'outline' : 'solid'}
            onClick={() => {
              setPreview((v) => !v)
              setSelected([])
            }}
          />
          <Button
            icon='lucide:save'
            label={t`Save`}
            size='sm'
            onClick={handleSave}
          />
          <IconButton
            ariaLabel={t`Close`}
            icon='lucide:x'
            size='md'
            tooltip={t`Close`}
            variant='ghost'
            onClick={requestClose}
          />
        </div>
      </header>

      <div className='flex min-h-0 flex-1'>
        {!preview && (
          <DesignerSidebar
            elements={elements}
            fields={fields}
            fieldsLoading={isLoading}
            hasForm={hasForm}
            selected={selected}
            onAddComponent={(kind) => addComponent(kind)}
            onAddField={(f) => addField(f)}
            onAddPreset={(kind) => addPreset(kind)}
            onDelete={(name) => {
              setSelected([name])
              commit((tpl) =>
                updatePage(tpl, safePage, (els) =>
                  els.filter((el) => el.name !== name),
                ),
              )
              setSelected([])
            }}
            onReorder={reorder}
            onSelect={setSelected}
          />
        )}

        <div className='flex min-w-0 flex-1 flex-col'>
          <div
            className='min-h-0 flex-1 overflow-auto'
            ref={scrollRef}
            onScroll={onCanvasScroll}
          >
            <div className='flex min-h-full min-w-max flex-col items-center gap-12 px-12 pt-6 pb-16'>
              {template.schemas.map((pageEls, i) => {
                const pageNumber = i + 1
                const elementCount = pageEls.length
                const active = i === safePage
                return (
                  <div
                    data-page-index={i}
                    key={i}
                    ref={(node) => {
                      pageRefs.current[i] = node
                    }}
                  >
                    <div
                      className={cn(
                        'mb-7 flex items-center gap-2 text-12 font-medium',
                        active ? 'text-primary-11' : 'text-gray-10',
                      )}
                    >
                      <span
                        className={cn(
                          'rounded-full px-2 py-0.5',
                          active ? 'bg-primary-3' : 'bg-gray-3',
                        )}
                      >
                        {t`Page ${pageNumber}`}
                      </span>
                      <span className='text-gray-9'>
                        {t`${elementCount} elements`}
                      </span>
                    </div>
                    <DesignerCanvas
                      appearing={importer.appearing.get(i)}
                      editing={active ? editing : null}
                      elements={pageEls}
                      fields={fields}
                      page={page}
                      preview={preview}
                      scale={scale}
                      scanning={scanning && active}
                      selected={active ? selected : []}
                      showGrid={showGrid}
                      snapStep={snapStep}
                      onBeginChange={() => {
                        originRef.current = templateRef.current
                      }}
                      onDropItem={(payload, at, target) =>
                        onDropItem(payload, at, i, target)
                      }
                      onEditCommit={commitEditing}
                      onEditStart={(name) => startEditing(i, name)}
                      onEndChange={(changed) => {
                        const origin = originRef.current
                        originRef.current = null
                        if (!changed || !origin) return
                        undoRef.current = [...undoRef.current, origin].slice(
                          -HISTORY_LIMIT,
                        )
                        redoRef.current = []
                        lastEditRef.current = null
                        setDirty(true)
                        forceHistory((n) => n + 1)
                      }}
                      onLiveChange={(update) => {
                        const origin = originRef.current
                        if (origin) replace(updatePage(origin, i, update))
                      }}
                      onSelect={(names) => {
                        if (i !== pageIndexRef.current) {
                          pageIndexRef.current = i
                          setPageIndex(i)
                          setEditing(null)
                        } else if (editing && !names.includes(editing)) {
                          // Another element picked: close (and save) the text.
                          setEditing(null)
                        }
                        setSelected(names)
                      }}
                    />
                  </div>
                )
              })}
            </div>
          </div>

          {/* Page strip */}
          <div className='flex shrink-0 items-center gap-2 overflow-x-auto border-t border-gray-4 bg-white px-4 py-2'>
            {template.schemas.map((els, i) => {
              const pageNumber = i + 1
              const thumbScale = 56 / page.width
              return (
                <div className='group relative shrink-0' key={i}>
                  <button
                    aria-label={t`Page ${pageNumber}`}
                    type='button'
                    className={cn(
                      'relative block overflow-hidden rounded border bg-white transition-all hover:shadow-md active:scale-95',
                      i === safePage
                        ? 'border-primary-9 ring-2 ring-primary-5'
                        : 'border-gray-5',
                    )}
                    style={{
                      height: page.height * thumbScale,
                      width: page.width * thumbScale,
                    }}
                    onClick={() => goToPage(i)}
                  >
                    {withLayoutPositions(els, computeLayout(els)).map((el) => (
                      <div
                        className='pointer-events-none absolute'
                        key={el.name}
                        style={{
                          height: (Number(el.height) || 4) * thumbScale,
                          left: el.position.x * thumbScale,
                          top: el.position.y * thumbScale,
                          width: (Number(el.width) || 0) * thumbScale,
                        }}
                      >
                        <DesignerElementView
                          el={el}
                          scale={thumbScale}
                          preview
                        />
                      </div>
                    ))}
                    <span className='absolute right-0.5 bottom-0.5 rounded bg-gray-12/70 px-1 text-[9px] text-white'>
                      {i + 1}
                    </span>
                  </button>
                  {pageCount > 1 && (
                    <div className='absolute -top-1 left-1/2 hidden -translate-x-1/2 gap-0.5 group-hover:flex'>
                      <button
                        aria-label={t`Move page left`}
                        className='rounded bg-white p-0.5 shadow ring-1 ring-gray-5 hover:bg-gray-2 disabled:opacity-40'
                        disabled={i === 0}
                        type='button'
                        onClick={() => {
                          commit((tpl) => movePage(tpl, i, i - 1))
                          setPageIndex(i - 1)
                        }}
                      >
                        <Icon className='size-3' name='lucide:chevron-left' />
                      </button>
                      <button
                        aria-label={t`Move page right`}
                        className='rounded bg-white p-0.5 shadow ring-1 ring-gray-5 hover:bg-gray-2 disabled:opacity-40'
                        disabled={i === pageCount - 1}
                        type='button'
                        onClick={() => {
                          commit((tpl) => movePage(tpl, i, i + 1))
                          setPageIndex(i + 1)
                        }}
                      >
                        <Icon className='size-3' name='lucide:chevron-right' />
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
            <button
              aria-label={t`Add page`}
              className='flex shrink-0 items-center justify-center rounded border border-dashed border-gray-6 text-gray-10 transition-colors hover:border-primary-8 hover:text-primary-11'
              style={{ height: page.height * (56 / page.width), width: 56 }}
              title={t`Add page`}
              type='button'
              onClick={() => handleAddPage('blank')}
            >
              <Icon className='size-4' name='lucide:plus' />
            </button>
          </div>
        </div>

        {!preview && (
          <aside className='flex w-80 shrink-0 flex-col border-l border-gray-4 bg-white'>
            <div className='flex h-12 shrink-0 items-center gap-2 border-b border-gray-4 px-4'>
              <Icon
                className='size-4 text-gray-11'
                name={single ? 'lucide:sliders-horizontal' : 'lucide:file-cog'}
              />
              <span className='truncate text-14 font-semibold text-gray-12'>
                {single
                  ? t`Edit: ${singleName}`
                  : selected.length > 1
                    ? t`Selection`
                    : t`Page & document`}
              </span>
            </div>
            <div className='min-h-0 flex-1 overflow-y-auto'>
              <DesignerProperties
                element={single}
                fields={fields}
                fixedName={library ? title : undefined}
                key={single?.name || `none-${selected.length}`}
                pageCount={pageCount}
                pageElements={elements}
                pageIndex={safePage}
                selectedCount={selected.length}
                template={template}
                onAlign={(mode) =>
                  applyPositions(alignElements(selectedDrawn(), mode, page))
                }
                onBind={(field) =>
                  updateSelected((el) =>
                    !field
                      ? unbindElement(el)
                      : keepsTableHead(el)
                        ? fillWithField(el, field)
                        : bindElement(el, field),
                  )
                }
                onChange={updateSelected}
                onCopyToAllPages={() => {
                  if (!single) return
                  commit((tpl) =>
                    copyElementToAllPages(tpl, safePage, single.name),
                  )
                  showToast({
                    message: t`Copied to every page.`,
                    variant: 'success',
                  })
                }}
                onDelete={deleteSelected}
                onDistribute={(axis) =>
                  applyPositions(distributeElements(selectedDrawn(), axis))
                }
                onDuplicate={duplicateSelected}
                onRename={(name) => {
                  if (!single) return
                  commit((tpl) =>
                    renameElement(tpl, safePage, single.name, name),
                  )
                  setSelected([name])
                }}
                onTemplateChange={commit}
              />
            </div>
          </aside>
        )}
      </div>

      <input
        accept='application/json,.json,.txt'
        className='hidden'
        ref={importRef}
        type='file'
        onChange={(e) => {
          void importJson(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <input
        accept={IMPORT_ACCEPT}
        className='hidden'
        ref={uploadRef}
        type='file'
        onChange={(e) => {
          uploadDocument(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {importing && (
        <>
          <div
            className='absolute inset-0 z-[60] cursor-progress'
            aria-hidden
          />
          <div className='pointer-events-none absolute inset-x-0 top-20 z-[61] flex justify-center px-4'>
            <DocumentImportCard state={importing} onCancel={importer.cancel} />
          </div>
        </>
      )}

      <ConfirmDialog
        cancelLabel={t`Keep my design`}
        confirmLabel={t`Replace with document`}
        description={t`The pages built from the document replace the current design. You can undo this with Ctrl+Z.`}
        opened={!!pendingUpload}
        title={t`Replace the current design?`}
        onCancel={() => setPendingUpload(null)}
        onConfirm={() => {
          const file = pendingUpload
          setPendingUpload(null)
          if (file) void importer.start(file)
        }}
      />
      <ConfirmDialog
        cancelLabel={t`Keep editing`}
        confirmLabel={t`Discard changes`}
        description={t`Your changes to this template are not saved.`}
        opened={confirmClose}
        title={t`Close without saving?`}
        variant='danger'
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => {
          setConfirmClose(false)
          onClose()
        }}
      />
      <ConfirmDialog
        confirmLabel={t`Delete page`}
        description={t`Page ${currentPageNumber} and everything on it will be removed.`}
        opened={confirmDeletePage}
        title={t`Delete this page?`}
        variant='danger'
        onCancel={() => setConfirmDeletePage(false)}
        onConfirm={handleDeletePage}
      />
    </div>,
    document.body,
  )
}

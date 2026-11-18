import { useLingui } from '@lingui/react/macro'
import {
  forwardRef,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import type { ComparableDocument } from '../utils/documentCompare/comparableDocument'
import type {
  DocPosition,
  ExtractedDocument,
  HighlightRect,
} from '../utils/documentCompare/types'
import {
  HTML_DOC_CLASS,
  HTML_DOC_WIDTH,
} from '../utils/documentCompare/htmlDocument'

const PAGE_GAP = 12
/** Hover card size (ChangeHoverCard is w-72) and the room it needs above a highlight. */
const HOVER_CARD_WIDTH = 288
const HOVER_CARD_ROOM = 200
/** Space under the last page for the floating page/zoom bar. */
const OVERLAY_SPACE = 64
const PAD = 16
const MIN_SCALE = 0.25
const MAX_SCALE = 4
const ZOOM_STEP = 1.2

export type ComparePaneHandle = {
  /** Document position at a fraction of the viewport height (0 = top). */
  getPositionAt: (fraction: number) => DocPosition | null
  scrollToPosition: (
    position: DocPosition,
    options?: { fraction?: number; silent?: boolean; smooth?: boolean },
  ) => void
}

type Props = {
  doc: ExtractedDocument
  highlights: HighlightRect[]
  selectedChangeId: null | string
  source: ComparableDocument
  /** Header content: file name / version picker. */
  title: ReactNode
  onHighlightClick?: (changeId: string) => void
  /** Fired for scrolls the user made (not ones this pane was told to make). */
  onUserScroll?: () => void
  /** Card shown while a highlight is hovered (what / who / when). */
  renderHover?: (changeId: string) => ReactNode
}

type ZoomMode = 'custom' | 'fitPage' | 'fitWidth'

/**
 * Highlighter-pen style: a yellow fill behind the text, the same for every kind of change
 * (the card's coloured edge says added / removed / modified). multiply keeps the text crisp.
 */
const HIGHLIGHT = 'ez-compare-highlight'
const highlightClass: Record<HighlightRect['kind'], string> = {
  added: HIGHLIGHT,
  format: HIGHLIGHT,
  // Where text was added/removed in the other version: a thin yellow caret.
  marker: 'ez-compare-highlight-marker',
  modified: HIGHLIGHT,
  removed: HIGHLIGHT,
}

/** One page: placeholder sized to the page, canvas only while near the viewport. */
const CanvasPage = memo(function CanvasPage({
  active,
  height,
  pageNumber,
  scale,
  source,
  width,
}: {
  active: boolean
  height: number
  pageNumber: number
  scale: number
  source: ComparableDocument
  width: number
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [rendered, setRendered] = useState(false)

  useEffect(() => {
    if (!active || !source.renderPage || !canvasRef.current) {
      setRendered(false)
      return
    }
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    // Cap the bitmap so very high zoom on a large page doesn't exhaust memory.
    const renderScale = Math.min(scale * ratio, 4096 / Math.max(width, height))
    const render = source.renderPage(pageNumber, canvasRef.current, renderScale)
    let cancelled = false
    render.promise
      .then(() => {
        if (!cancelled) setRendered(true)
      })
      .catch(() => {
        // Cancelled renders reject; a page that fails to draw keeps its placeholder.
      })
    return () => {
      cancelled = true
      render.cancel()
    }
  }, [active, height, pageNumber, scale, source, width])

  return (
    <>
      {active ? (
        <canvas
          className='absolute inset-0 size-full'
          ref={canvasRef}
          style={{ height: height * scale, width: width * scale }}
        />
      ) : null}
      {!rendered ? (
        <div className='absolute inset-0 flex items-center justify-center text-xs text-gray-9'>
          {pageNumber}
        </div>
      ) : null}
    </>
  )
})

/** Word / Excel / text: the converted HTML at its layout width, scaled like a page. */
const HtmlPage = memo(function HtmlPage({
  html,
  scale,
}: {
  html: string
  scale: number
}) {
  return (
    <div
      className={HTML_DOC_CLASS}
      // Converter output, sanitised in htmlDocument.ts (no scripts, handlers or styles).
      dangerouslySetInnerHTML={{ __html: html }}
      style={{
        transform: `scale(${scale})`,
        transformOrigin: '0 0',
        width: HTML_DOC_WIDTH,
      }}
    />
  )
})

export const CompareDocumentPane = forwardRef<ComparePaneHandle, Props>(
  function CompareDocumentPane(
    {
      doc,
      highlights,
      renderHover,
      selectedChangeId,
      source,
      title,
      onHighlightClick,
      onUserScroll,
    },
    ref,
  ) {
    const { t } = useLingui()
    const containerRef = useRef<HTMLDivElement | null>(null)
    const [containerSize, setContainerSize] = useState({ height: 0, width: 0 })
    const [zoomMode, setZoomMode] = useState<ZoomMode>('fitWidth')
    const [customScale, setCustomScale] = useState(1)
    const [currentPage, setCurrentPage] = useState(1)
    const [pageInput, setPageInput] = useState('1')
    const [visiblePages, setVisiblePages] = useState<Set<number>>(
      () => new Set([1, 2]),
    )
    const suppressScrollUntil = useRef(0)
    const restoreRef = useRef<DocPosition | null>(null)

    const [searchOpen, setSearchOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [matchIndex, setMatchIndex] = useState(0)
    /** Hovered highlight, in scroll-content pixels. */
    const [hover, setHover] = useState<null | {
      bottom: number
      changeId: string
      left: number
      top: number
    }>(null)

    const pages = doc.pages
    const maxWidth = Math.max(1, ...pages.map((page) => page.width))

    const scale = useMemo(() => {
      if (zoomMode === 'custom' || !containerSize.width) return customScale
      // -2: rounding must never add a horizontal scrollbar (which would resize the pane again).
      const fitWidth = (containerSize.width - PAD * 2 - 2) / maxWidth
      if (zoomMode === 'fitWidth') return Math.max(MIN_SCALE, fitWidth)
      const firstHeight =
        pages[currentPage - 1]?.height || pages[0]?.height || 1
      return Math.max(
        MIN_SCALE,
        Math.min(fitWidth, (containerSize.height - PAD * 2) / firstHeight),
      )
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [containerSize, customScale, maxWidth, pages, zoomMode])

    const pageTops = useMemo(() => {
      const tops: number[] = []
      let top = PAD
      for (const page of pages) {
        tops.push(top)
        top += page.height * scale + PAGE_GAP
      }
      return { tops, total: top + PAD - PAGE_GAP + OVERLAY_SPACE }
    }, [pages, scale])

    useLayoutEffect(() => {
      const element = containerRef.current
      if (!element) return
      const observer = new ResizeObserver(() =>
        setContainerSize((current) => {
          const next = {
            height: element.clientHeight,
            width: element.clientWidth,
          }
          // Ignore 1px jitter so fit-width zoom can't feed back into another resize.
          return Math.abs(current.width - next.width) > 1 ||
            Math.abs(current.height - next.height) > 1
            ? next
            : current
        }),
      )
      observer.observe(element)
      return () => observer.disconnect()
    }, [])

    const positionAt = useCallback(
      (fraction: number): DocPosition | null => {
        const element = containerRef.current
        if (!element || !pages.length) return null
        const line = element.scrollTop + element.clientHeight * fraction
        let index = 0
        for (let i = 0; i < pageTops.tops.length; i++) {
          if (pageTops.tops[i] <= line) index = i
        }
        const y = (line - pageTops.tops[index]) / scale
        return {
          page: index + 1,
          y: Math.max(0, Math.min(pages[index].height, y)),
        }
      },
      [pageTops, pages, scale],
    )

    const scrollToPosition = useCallback<ComparePaneHandle['scrollToPosition']>(
      (position, options = {}) => {
        const element = containerRef.current
        if (!element) return
        const top =
          (pageTops.tops[position.page - 1] ?? 0) +
          position.y * scale -
          element.clientHeight * (options.fraction ?? 0.3)
        if (options.silent)
          suppressScrollUntil.current = performance.now() + 120
        element.scrollTo({
          behavior: options.smooth ? 'smooth' : 'auto',
          top: Math.max(0, top),
        })
      },
      [pageTops, scale],
    )

    useImperativeHandle(
      ref,
      () => ({ scrollToPosition, getPositionAt: positionAt }),
      [positionAt, scrollToPosition],
    )

    // Keep the same content in view when the zoom changes.
    const changeZoom = (apply: () => void) => {
      restoreRef.current = positionAt(0)
      apply()
    }
    useLayoutEffect(() => {
      if (!restoreRef.current) return
      scrollToPosition(restoreRef.current, { fraction: 0, silent: true })
      restoreRef.current = null
    }, [scale, scrollToPosition])

    const updateVisible = useCallback(() => {
      const element = containerRef.current
      if (!element) return
      const top = element.scrollTop - 800
      const bottom = element.scrollTop + element.clientHeight + 800
      const next = new Set<number>()
      pageTops.tops.forEach((pageTop, index) => {
        const pageBottom = pageTop + pages[index].height * scale
        if (pageBottom >= top && pageTop <= bottom) next.add(index + 1)
      })
      setVisiblePages((current) =>
        current.size === next.size &&
        [...next].every((page) => current.has(page))
          ? current
          : next,
      )
      const position = positionAt(0.3)
      if (position) {
        setCurrentPage(position.page)
        setPageInput(String(position.page))
      }
    }, [pageTops, pages, positionAt, scale])

    useEffect(() => {
      updateVisible()
    }, [updateVisible])

    const handleScroll = () => {
      updateVisible()
      if (performance.now() < suppressScrollUntil.current) return
      onUserScroll?.()
    }

    const goToPage = (page: number) => {
      const target = Math.max(1, Math.min(pages.length, page))
      scrollToPosition({ page: target, y: 0 }, { fraction: 0 })
      setPageInput(String(target))
    }

    // Search over this document's text layer.
    const matches = useMemo(() => {
      const needle = query.trim().toLowerCase().replace(/\s+/g, ' ')
      if (!needle) return [] as Array<{ end: number; start: number }>
      const starts: number[] = []
      let haystack = ''
      for (const token of doc.tokens) {
        starts.push(haystack.length)
        haystack += `${token.norm.toLowerCase()} `
      }
      const found: Array<{ end: number; start: number }> = []
      let from = 0
      while (found.length < 1000) {
        const at = haystack.indexOf(needle, from)
        if (at < 0) break
        // Token range covering [at, at + needle.length).
        let low = 0
        let high = starts.length - 1
        while (low < high) {
          const mid = (low + high + 1) >> 1
          if (starts[mid] <= at) low = mid
          else high = mid - 1
        }
        let end = low
        while (end + 1 < starts.length && starts[end + 1] < at + needle.length)
          end++
        found.push({ end: end + 1, start: low })
        from = at + 1
      }
      return found
    }, [doc.tokens, query])

    const matchCount = matches.length
    const matchPosition = Math.min(matchIndex, matches.length - 1) + 1
    const activeMatch = matches.length
      ? matches[Math.min(matchIndex, matches.length - 1)]
      : null

    const goToMatch = (index: number) => {
      if (!matches.length) return
      const next = (index + matches.length) % matches.length
      setMatchIndex(next)
      const token = doc.tokens[matches[next].start]
      scrollToPosition(
        { page: token.page, y: token.y },
        { fraction: 0.4, smooth: true },
      )
    }

    const searchRects = useMemo(() => {
      const rects: Array<{
        active: boolean
        h: number
        page: number
        w: number
        x: number
        y: number
      }> = []
      matches.forEach((match) => {
        for (let i = match.start; i < match.end; i++) {
          const token = doc.tokens[i]
          rects.push({
            active: match === activeMatch,
            h: token.h,
            page: token.page,
            w: token.w,
            x: token.x,
            y: token.y,
          })
        }
      })
      return rects
    }, [activeMatch, doc.tokens, matches])

    const highlightsByPage = useMemo(() => {
      const map = new Map<number, HighlightRect[]>()
      for (const rect of highlights) {
        const list = map.get(rect.page) ?? []
        list.push(rect)
        map.set(rect.page, list)
      }
      return map
    }, [highlights])

    return (
      <div className='flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-surface-primary'>
        <div className='flex h-12 shrink-0 items-center gap-2 border-b border-gray-3 px-3.5'>
          {title}
          <IconButton
            ariaLabel={t`Search in this document`}
            icon='lucide:search'
            size='sm'
            tooltip={t`Search`}
            variant={searchOpen ? 'subtle' : 'ghost'}
            onClick={() => setSearchOpen((open) => !open)}
          />
        </div>
        {searchOpen ? (
          <div className='flex h-10 shrink-0 items-center gap-1.5 border-b border-gray-3 px-3'>
            <Icon className='size-3.5 text-gray-9' name='lucide:search' />
            <input
              aria-label={t`Search text`}
              className='h-7 min-w-0 flex-1 bg-transparent text-xs text-gray-12 outline-none'
              placeholder={t`Search in this document`}
              value={query}
              autoFocus
              onChange={(event) => {
                setQuery(event.target.value)
                setMatchIndex(0)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter')
                  goToMatch(matchIndex + (event.shiftKey ? -1 : 1))
                if (event.key === 'Escape') setSearchOpen(false)
              }}
            />
            <span className='text-[11px] whitespace-nowrap text-gray-10 tabular-nums'>
              {query.trim()
                ? matches.length
                  ? t`${matchPosition} of ${matchCount}`
                  : t`No matches`
                : ''}
            </span>
            <IconButton
              ariaLabel={t`Previous match`}
              disabled={!matches.length}
              icon='lucide:chevron-up'
              size='xs'
              variant='ghost'
              onClick={() => goToMatch(matchIndex - 1)}
            />
            <IconButton
              ariaLabel={t`Next match`}
              disabled={!matches.length}
              icon='lucide:chevron-down'
              size='xs'
              variant='ghost'
              onClick={() => goToMatch(matchIndex + 1)}
            />
          </div>
        ) : null}
        <div className='relative min-h-0 flex-1'>
          <div
            className='absolute inset-0 [scrollbar-gutter:stable] overflow-auto bg-gray-2'
            ref={containerRef}
            onScroll={handleScroll}
          >
            <div
              className='relative mx-auto'
              style={{
                height: pageTops.total,
                width: Math.max(maxWidth * scale + PAD * 2, 0),
              }}
            >
              {hover && renderHover ? (
                <div
                  className='pointer-events-none absolute z-40'
                  style={{
                    left: Math.max(
                      8,
                      Math.min(
                        hover.left,
                        maxWidth * scale + PAD * 2 - HOVER_CARD_WIDTH - 8,
                      ),
                    ),
                    // Above the highlight when there is room, else below it.
                    ...(hover.top - (containerRef.current?.scrollTop ?? 0) >
                    HOVER_CARD_ROOM
                      ? { bottom: pageTops.total - hover.top + 8 }
                      : { top: hover.bottom + 8 }),
                  }}
                >
                  {renderHover(hover.changeId)}
                </div>
              ) : null}
              {pages.map((page, index) => {
                const pageHighlights = highlightsByPage.get(page.page) ?? []
                return (
                  <div
                    className='absolute overflow-hidden bg-white shadow-sm ring-1 ring-gray-4'
                    data-page={page.page}
                    key={page.page}
                    style={{
                      height: page.height * scale,
                      left: PAD + ((maxWidth - page.width) * scale) / 2,
                      top: pageTops.tops[index],
                      width: page.width * scale,
                    }}
                  >
                    {source.kind === 'html' && source.html ? (
                      <HtmlPage html={source.html} scale={scale} />
                    ) : (
                      <CanvasPage
                        active={visiblePages.has(page.page)}
                        height={page.height}
                        pageNumber={page.page}
                        scale={scale}
                        source={source}
                        width={page.width}
                      />
                    )}
                    {source.kind === 'pdf' && !page.hasText ? (
                      <div className='absolute top-2 right-2 z-20 rounded bg-blue-3 px-1.5 py-0.5 text-[10px] font-semibold text-blue-11'>
                        {t`Scanned page · compared as image`}
                      </div>
                    ) : null}
                    {visiblePages.has(page.page)
                      ? pageHighlights.map((rect, rectIndex) => {
                          const selected = rect.changeId === selectedChangeId
                          // Wide markers are areas (visual changes): outline where it is in this version.
                          const area = rect.kind === 'marker' && rect.w > 4
                          return (
                            <button
                              aria-label={t`Show change`}
                              key={`${rect.changeId}-${rectIndex}`}
                              type='button'
                              className={cn(
                                'absolute cursor-pointer rounded-[2px] transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-yellow-10',
                                area
                                  ? 'border-2 border-dashed border-yellow-10 bg-yellow-4/40'
                                  : highlightClass[rect.kind],
                                selected &&
                                  'ez-compare-highlight-selected z-10',
                              )}
                              style={{
                                height: rect.h * scale,
                                left: rect.x * scale,
                                top: rect.y * scale,
                                width: rect.w * scale,
                              }}
                              onClick={() => onHighlightClick?.(rect.changeId)}
                              onMouseEnter={() => {
                                const pageLeft =
                                  PAD + ((maxWidth - page.width) * scale) / 2
                                const pageTop = pageTops.tops[index]
                                setHover({
                                  bottom: pageTop + (rect.y + rect.h) * scale,
                                  changeId: rect.changeId,
                                  left: pageLeft + rect.x * scale,
                                  top: pageTop + rect.y * scale,
                                })
                              }}
                              onMouseLeave={() => setHover(null)}
                            />
                          )
                        })
                      : null}
                    {visiblePages.has(page.page)
                      ? searchRects
                          .filter((rect) => rect.page === page.page)
                          .map((rect, rectIndex) => (
                            <div
                              key={`search-${rectIndex}`}
                              className={cn(
                                'pointer-events-none absolute rounded-[2px] ring-1',
                                rect.active
                                  ? 'bg-blue-9/35 ring-blue-9'
                                  : 'bg-blue-9/15 ring-blue-7',
                              )}
                              style={{
                                height: rect.h * scale,
                                left: rect.x * scale,
                                top: rect.y * scale,
                                width: rect.w * scale,
                              }}
                            />
                          ))
                      : null}
                  </div>
                )
              })}
            </div>
          </div>
          <div className='pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-3'>
            <div className='pointer-events-auto flex items-center gap-1 rounded-2xl border border-gray-3 bg-surface-primary/95 px-2 py-1.5 text-xs whitespace-nowrap text-gray-11 shadow-lg backdrop-blur-sm'>
              <IconButton
                ariaLabel={t`Previous page`}
                disabled={currentPage <= 1}
                icon='lucide:chevron-up'
                size='sm'
                variant='ghost'
                onClick={() => goToPage(currentPage - 1)}
              />
              <input
                aria-label={t`Page number`}
                className='h-7 w-8 rounded-md border border-transparent bg-transparent text-center text-xs font-medium text-gray-12 outline-none hover:border-gray-4 focus:border-primary-8'
                value={pageInput}
                onBlur={() => setPageInput(String(currentPage))}
                onChange={(event) =>
                  setPageInput(event.target.value.replace(/\D/g, ''))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter') goToPage(Number(pageInput) || 1)
                }}
              />
              <span>/ {pages.length}</span>
              <IconButton
                ariaLabel={t`Next page`}
                disabled={currentPage >= pages.length}
                icon='lucide:chevron-down'
                size='sm'
                variant='ghost'
                onClick={() => goToPage(currentPage + 1)}
              />
              <span className='mx-1.5 h-5 w-px bg-gray-4' />
              <IconButton
                ariaLabel={t`Zoom out`}
                disabled={scale <= MIN_SCALE}
                icon='lucide:zoom-out'
                size='sm'
                variant='ghost'
                onClick={() =>
                  changeZoom(() => {
                    setCustomScale(Math.max(MIN_SCALE, scale / ZOOM_STEP))
                    setZoomMode('custom')
                  })
                }
              />
              <span className='w-10 text-center tabular-nums'>
                {Math.round(scale * 100)}%
              </span>
              <IconButton
                ariaLabel={t`Zoom in`}
                disabled={scale >= MAX_SCALE}
                icon='lucide:zoom-in'
                size='sm'
                variant='ghost'
                onClick={() =>
                  changeZoom(() => {
                    setCustomScale(Math.min(MAX_SCALE, scale * ZOOM_STEP))
                    setZoomMode('custom')
                  })
                }
              />
              <span className='mx-1.5 h-5 w-px bg-gray-4' />
              <IconButton
                ariaLabel={t`Fit width`}
                icon='lucide:move-horizontal'
                size='sm'
                tooltip={t`Fit width`}
                variant={zoomMode === 'fitWidth' ? 'subtle' : 'ghost'}
                onClick={() => changeZoom(() => setZoomMode('fitWidth'))}
              />
              <IconButton
                ariaLabel={t`Fit page`}
                icon='lucide:scan'
                size='sm'
                tooltip={t`Fit page`}
                variant={zoomMode === 'fitPage' ? 'subtle' : 'ghost'}
                onClick={() => changeZoom(() => setZoomMode('fitPage'))}
              />
            </div>
          </div>
        </div>
      </div>
    )
  },
)

import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { addRepositoryItemTimelineEvent } from '@/api/v6/folder/versions'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import cn from '@/utils/cn'
import { formatUtcToLocalDateTime } from '@/utils/utcDate'
import type { VersionLoadErrorCode } from '../utils/documentCompare/comparableDocument'
import type {
  ComparisonResult,
  DocumentChange,
} from '../utils/documentCompare/types'
import type { DocumentVersion } from '../utils/versionFamily'
import useFoldersTopbar from '../hooks/useFoldersTopbar'
import { useVersionFamily } from '../hooks/useVersionFamily'
import { loadCompareFolderPath } from '../utils/compareBreadcrumbs'
import { createAligner } from '../utils/documentCompare/alignment'
import {
  ComparisonError,
  isCompletelyDifferent,
  runComparison,
} from '../utils/documentCompare/runComparison'
import { ChangeAnalysisPanel } from './ChangeAnalysisPanel'
import { ChangeHoverCard } from './ChangeHoverCard'
import {
  CompareDocumentPane,
  type ComparePaneHandle,
} from './CompareDocumentPane'
import {
  type LoadedVersionState,
  useLoadedVersion,
  useVersionCache,
} from './useLoadedVersion'
import { VersionPicker } from './VersionPicker'

/** Result of comparing one pair; only valid while that pair is shown. */
type PairResult =
  | { code: 'failed' | 'mixedTypes'; key: string; status: 'error' }
  | { fraction: number; key: string; status: 'running' }
  | { key: string; result: ComparisonResult; status: 'done' }

type Props = {
  folderId?: string
  itemId: string
  left: string
  repositoryId: string
  right: string
}

export default function DocumentComparePage({
  folderId,
  itemId,
  left,
  repositoryId,
  right,
}: Props) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const {
    accessDenied,
    error: familyError,
    family,
    isLoading,
    refetch,
  } = useVersionFamily({ itemId, repositoryId })

  const [pairResult, setPairResult] = useState<null | PairResult>(null)
  const [selectedId, setSelectedId] = useState<null | string>(null)
  const [panelCollapsed, setPanelCollapsed] = useState(false)
  const [syncScroll, setSyncScroll] = useState(true)
  const [compareAttempt, setCompareAttempt] = useState(0)
  const paneA = useRef<ComparePaneHandle | null>(null)
  const paneB = useRef<ComparePaneHandle | null>(null)
  const programmaticUntil = useRef(0)
  const audited = useRef(new Set<string>())

  const versionById = useMemo(() => {
    const map = new Map<string, DocumentVersion>()
    for (const version of family?.versions ?? []) map.set(version.id, version)
    return map
  }, [family])
  const leftVersion = versionById.get(left) ?? null
  const rightVersion = versionById.get(right) ?? null
  /** The newer of the two versions: where the changes were made, and by whom. */
  const newerVersion =
    leftVersion && rightVersion
      ? leftVersion.index > rightVersion.index
        ? leftVersion
        : rightVersion
      : null
  const olderVersion =
    newerVersion && leftVersion && rightVersion
      ? newerVersion === leftVersion
        ? rightVersion
        : leftVersion
      : null
  /**
   * Changes always read older → newer (Before → After), whichever viewer each version is in.
   * When the newer version is on the left, the comparison's Doc A/B are the right/left panes.
   */
  const swapped = Boolean(newerVersion && newerVersion === leftVersion)

  // Each viewer loads its own version; switching one side loads only that file.
  const cache = useVersionCache()
  const sheetLabel = useCallback((name: string) => t`Sheet: ${name}`, [t])
  const sideA = useLoadedVersion(leftVersion, cache, sheetLabel)
  const sideB = useLoadedVersion(rightVersion, cache, sheetLabel)
  const readyA = sideA.state.status === 'ready' ? sideA.state.side : null
  const readyB = sideB.state.status === 'ready' ? sideB.state.side : null
  const pairKey = `${left}|${right}`

  const backToDocument = () =>
    void navigate({
      search: { folderId, itemId, repositoryId },
      to: '/folders',
    })
  // Top bar: Folders › … › folder › document › Compare versions (same breadcrumb as Folders).
  const openedName = versionById.get(itemId)?.fileName ?? ''
  const breadcrumbNavigate = useCallback(
    (key: string) => {
      if (key === 'folders-root') {
        void navigate({ search: {}, to: '/folders' })
      } else if (key === 'compare-document') {
        void navigate({
          search: { folderId, itemId, repositoryId },
          to: '/folders',
        })
      } else {
        void navigate({
          search: { folderId: key, repositoryId },
          to: '/folders',
        })
      }
    },
    [folderId, itemId, navigate, repositoryId],
  )
  const topbar = useMemo(
    () => ({
      items: [
        { key: 'folders-root', label: t`Folders` },
        ...loadCompareFolderPath(itemId),
        ...(openedName ? [{ key: 'compare-document', label: openedName }] : []),
        { label: t`Compare versions` },
      ],
      onNavigate: breadcrumbNavigate,
    }),
    [breadcrumbNavigate, itemId, openedName, t],
  )
  useFoldersTopbar(topbar)

  const setPair = (nextLeft: string, nextRight: string) =>
    void navigate({
      replace: true,
      search: {
        folderId,
        itemId,
        left: nextLeft,
        repositoryId,
        right: nextRight,
      },
      to: '/folders/compare',
    })

  // Compare once both sides are loaded (reuses the text already read for each side).
  useEffect(() => {
    if (!readyA || !readyB) return
    const controller = new AbortController()
    setSelectedId(null)
    setPairResult({ fraction: 0, key: pairKey, status: 'running' })
    void (async () => {
      try {
        // Older version first, so "added" / "removed" and Before / After follow the versions.
        const [older, newer] = swapped ? [readyB, readyA] : [readyA, readyB]
        const comparison = await runComparison(older.source, newer.source, {
          extracted: { a: older.doc, b: newer.doc },
          signal: controller.signal,
          onProgress: (_stage, fraction) =>
            setPairResult({ fraction, key: pairKey, status: 'running' }),
        })
        if (controller.signal.aborted) return
        setPairResult({
          key: pairKey,
          result: comparison.result,
          status: 'done',
        })
      } catch (error) {
        if (controller.signal.aborted) return
        setPairResult({
          code:
            error instanceof ComparisonError && error.code === 'mixedTypes'
              ? 'mixedTypes'
              : 'failed',
          key: pairKey,
          status: 'error',
        })
      }
    })()
    return () => controller.abort()
  }, [compareAttempt, pairKey, readyA, readyB, swapped])

  const current = pairResult?.key === pairKey ? pairResult : null
  const result = current?.status === 'done' ? current.result : null

  // Audit: one timeline entry on the newer version per compared pair.
  useEffect(() => {
    if (!result || !leftVersion || !rightVersion) return
    if (audited.current.has(pairKey)) return
    audited.current.add(pairKey)
    const newer =
      leftVersion.index > rightVersion.index ? leftVersion : rightVersion
    const leftLabel = leftVersion.label
    const leftName = leftVersion.fileName
    const rightLabel = rightVersion.label
    const rightName = rightVersion.fileName
    const total = result.counts.total
    void addRepositoryItemTimelineEvent({
      description: t`Compared ${leftLabel} (${leftName}) with ${rightLabel} (${rightName}): ${total} changes found.`,
      itemId: newer.id,
      repositoryId: newer.repositoryId,
      title: t`Versions compared`,
    })
  }, [leftVersion, pairKey, result, rightVersion, t])

  const aligner = useMemo(
    () =>
      result && readyA && readyB
        ? swapped
          ? createAligner(result.alignment, readyB.doc.pages, readyA.doc.pages)
          : createAligner(result.alignment, readyA.doc.pages, readyB.doc.pages)
        : null,
    [readyA, readyB, result, swapped],
  )

  const syncFrom = useCallback(
    (from: 'a' | 'b') => {
      if (!syncScroll || !aligner) return
      if (performance.now() < programmaticUntil.current) return
      const source = from === 'a' ? paneA.current : paneB.current
      const target = from === 'a' ? paneB.current : paneA.current
      const position = source?.getPositionAt(0.3)
      if (!position || !target) return
      // Pane a/b → comparison a/b (older/newer).
      const docSide = swapped ? (from === 'a' ? 'b' : 'a') : from
      target.scrollToPosition(aligner(docSide, position), {
        fraction: 0.3,
        silent: true,
      })
    },
    [aligner, swapped, syncScroll],
  )

  const selectChange = useCallback(
    (change: DocumentChange) => {
      setSelectedId(change.id)
      programmaticUntil.current = performance.now() + 900
      paneA.current?.scrollToPosition(
        swapped ? change.anchorB : change.anchorA,
        { fraction: 0.35, silent: true, smooth: true },
      )
      paneB.current?.scrollToPosition(
        swapped ? change.anchorA : change.anchorB,
        { fraction: 0.35, silent: true, smooth: true },
      )
    },
    [swapped],
  )

  const selectById = useCallback(
    (id: string) => {
      const change = result?.changes.find((item) => item.id === id)
      if (change) selectChange(change)
    },
    [result, selectChange],
  )

  const changesById = useMemo(
    () => new Map((result?.changes ?? []).map((change) => [change.id, change])),
    [result],
  )
  /** Set when the versions are completely different documents (hover card says so). */
  const differentPercent =
    result && isCompletelyDifferent(result)
      ? Math.round(result.similarity * 100)
      : undefined
  /** When / who for every change: upload time and uploader of the newer version. */
  const changedAt = newerVersion
    ? formatUtcToLocalDateTime(newerVersion.createdAtUtc, '')
    : undefined
  const changedBy = newerVersion?.createdBy || undefined

  // Highlights only for the pair they were computed for.
  // Left / right pane highlights (the comparison's A/B are older/newer).
  const highlightsA = useMemo(
    () =>
      result?.changes.flatMap((change) =>
        swapped ? change.rectsB : change.rectsA,
      ) ?? [],
    [result, swapped],
  )
  const highlightsB = useMemo(
    () =>
      result?.changes.flatMap((change) =>
        swapped ? change.rectsA : change.rectsB,
      ) ?? [],
    [result, swapped],
  )
  /** "Before · V6" / "After · V7" for the cards and the hover card. */
  const olderLabel = olderVersion?.label ?? ''
  const newerLabel = newerVersion?.label ?? ''
  const beforeLabel = olderLabel ? t`Before · ${olderLabel}` : t`Before`
  const afterLabel = newerLabel ? t`After · ${newerLabel}` : t`After`

  const loadError = (code: VersionLoadErrorCode) => {
    switch (code) {
      case 'accessDenied':
        return {
          icon: 'lucide:lock',
          message: t`You don't have permission to view this version.`,
          retry: false,
          title: t`Access denied`,
        }
      case 'notFound':
        return {
          icon: 'lucide:file-x',
          message: t`This version was deleted or is no longer available.`,
          retry: true,
          title: t`Version unavailable`,
        }
      case 'tooLarge':
        return {
          icon: 'lucide:file-warning',
          message: t`This file is too large to compare in the browser (over 60 MB).`,
          retry: false,
          title: t`File too large`,
        }
      case 'unsupported':
        return {
          icon: 'lucide:file-warning',
          message: t`This file type can't be compared. Supported: PDF, Word (.docx), Excel and CSV, text, and image files.`,
          retry: false,
          title: t`Unsupported file type`,
        }
      default:
        return {
          icon: 'lucide:file-warning',
          message: t`We couldn't open or read this version.`,
          retry: true,
          title: t`Couldn't load`,
        }
    }
  }

  const stateBlock = (
    icon: string,
    title: string,
    message: string,
    action?: ReactNode,
  ) => (
    <div className='flex h-full flex-col items-center justify-center gap-2.5 px-6 text-center'>
      <Icon className='size-8 text-gray-8' name={icon} />
      <p className='text-sm font-semibold text-gray-12'>{title}</p>
      <p className='max-w-xs text-xs text-gray-10'>{message}</p>
      {action}
    </div>
  )

  const progressBlock = (label: string, fraction: number) => (
    <div
      aria-busy='true'
      className='flex h-full flex-col items-center justify-center gap-3 px-6 text-center'
    >
      <Icon
        className='size-7 animate-spin text-primary-9'
        name='lucide:loader-circle'
      />
      <p className='text-xs font-medium text-gray-11'>{label}</p>
      <div className='h-1 w-40 overflow-hidden rounded-full bg-gray-3'>
        <div
          className='h-full rounded-full bg-primary-9 transition-all duration-300'
          style={{ width: `${Math.max(6, Math.round(fraction * 100))}%` }}
        />
      </div>
    </div>
  )

  /** One viewer column: the version picker always, then the file or its state. */
  const renderViewer = (
    side: 'a' | 'b',
    version: DocumentVersion | null,
    loader: ReturnType<typeof useLoadedVersion>,
  ) => {
    const title = (
      <>
        {side === 'a' ? (
          <Tooltip content={t`Back to document`} position='bottom'>
            <button
              aria-label={t`Back to document`}
              className='-ml-1 inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-13 active:scale-95'
              type='button'
              onClick={backToDocument}
            >
              <Icon className='size-4' name='lucide:arrow-left' />
            </button>
          </Tooltip>
        ) : null}
        <VersionPicker
          otherId={side === 'a' ? right : left}
          value={version}
          versions={family?.versions ?? []}
          onChange={(id) =>
            side === 'a' ? setPair(id, right) : setPair(left, id)
          }
        />
      </>
    )
    const state: LoadedVersionState = loader.state
    if (state.status === 'ready') {
      return (
        <CompareDocumentPane
          doc={state.side.doc}
          highlights={side === 'a' ? highlightsA : highlightsB}
          ref={side === 'a' ? paneA : paneB}
          selectedChangeId={selectedId}
          source={state.side.source}
          title={title}
          renderHover={(changeId) => {
            const change = changesById.get(changeId)
            return change ? (
              <ChangeHoverCard
                afterLabel={afterLabel}
                beforeLabel={beforeLabel}
                change={change}
                changedAt={changedAt}
                changedBy={changedBy}
                differentPercent={differentPercent}
              />
            ) : null
          }}
          onHighlightClick={selectById}
          onUserScroll={() => syncFrom(side)}
        />
      )
    }
    const largePages = state.status === 'large' ? state.pages : 0
    return (
      <div className='flex h-full min-h-0 min-w-0 flex-col bg-surface-primary'>
        <div className='flex h-12 shrink-0 items-center gap-2 border-b border-gray-3 px-3.5'>
          {title}
        </div>
        <div className='min-h-0 flex-1 bg-gray-2'>
          {state.status === 'loading'
            ? progressBlock(t`Loading this version…`, state.fraction)
            : state.status === 'large'
              ? stateBlock(
                  'lucide:file-stack',
                  t`Large document`,
                  t`This version has ${largePages} pages. Reading every page may take a while.`,
                  <Button
                    icon='lucide:play'
                    label={t`Load anyway`}
                    size='sm'
                    onClick={loader.confirmLarge}
                  />,
                )
              : (() => {
                  const content = loadError(state.code)
                  return stateBlock(
                    content.icon,
                    content.title,
                    content.message,
                    content.retry ? (
                      <Button
                        icon='lucide:refresh-cw'
                        label={t`Retry`}
                        size='sm'
                        variant='outline'
                        onClick={loader.retry}
                      />
                    ) : undefined,
                  )
                })()}
        </div>
      </div>
    )
  }

  /** Right column: the analysis for the current pair, or what it's waiting for. */
  const renderAnalysis = () => {
    if (result) {
      return (
        <ChangeAnalysisPanel
          afterLabel={afterLabel}
          beforeLabel={beforeLabel}
          changedAt={changedAt}
          changedBy={changedBy}
          collapsed={panelCollapsed}
          result={result}
          selectedId={selectedId}
          syncScroll={syncScroll}
          onCollapsedChange={setPanelCollapsed}
          onSelect={selectChange}
          onSyncScrollChange={setSyncScroll}
        />
      )
    }
    const body =
      current?.status === 'error'
        ? stateBlock(
            'lucide:file-warning',
            current.code === 'mixedTypes'
              ? t`Different file types`
              : t`Comparison failed`,
            current.code === 'mixedTypes'
              ? t`These versions are different kinds of file and can't be compared with each other.`
              : t`Something went wrong while comparing these versions.`,
            current.code === 'failed' ? (
              <Button
                icon='lucide:refresh-cw'
                label={t`Retry`}
                size='sm'
                variant='outline'
                onClick={() => setCompareAttempt((value) => value + 1)}
              />
            ) : undefined,
          )
        : sideA.state.status === 'error' || sideB.state.status === 'error'
          ? stateBlock(
              'lucide:file-warning',
              t`Not compared`,
              t`One of the versions couldn't be loaded.`,
            )
          : progressBlock(
              current?.status === 'running'
                ? t`Comparing…`
                : t`Waiting for both versions…`,
              current?.status === 'running' ? current.fraction : 0,
            )
    if (panelCollapsed) return <div className='bg-surface-primary' />
    return (
      <div className='flex h-full min-h-0 flex-col bg-surface-primary'>
        <div className='flex h-12 shrink-0 items-center border-b border-gray-3 px-3.5'>
          <h2 className='text-sm font-semibold text-gray-13'>
            {t`Change Analysis`}
          </h2>
        </div>
        <div className='min-h-0 flex-1'>{body}</div>
      </div>
    )
  }

  const renderBody = () => {
    if (accessDenied)
      return stateBlock(
        'lucide:lock',
        t`Access denied`,
        t`You don't have permission to view this document's versions.`,
      )
    if (familyError && !family)
      return stateBlock(
        'lucide:circle-alert',
        t`Couldn't load versions`,
        t`The document's versions could not be loaded.`,
        <Button
          icon='lucide:refresh-cw'
          label={t`Retry`}
          size='sm'
          variant='outline'
          onClick={() => void refetch()}
        />,
      )
    if (isLoading || !family) return progressBlock(t`Loading versions…`, 0)
    if (!left || !right || left === right)
      return stateBlock(
        'lucide:files',
        t`Select two versions`,
        t`Choose two different versions to compare.`,
      )
    if (!leftVersion || !rightVersion)
      return stateBlock(
        'lucide:file-x',
        t`Version unavailable`,
        t`One of the selected versions was deleted or is no longer available.`,
      )

    return (
      <div
        className={cn(
          'grid h-full min-h-0 divide-x divide-gray-3',
          panelCollapsed
            ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px]'
            : 'grid-cols-[minmax(0,38fr)_minmax(0,38fr)_minmax(300px,24fr)]',
        )}
      >
        {renderViewer('a', leftVersion, sideA)}
        {renderViewer('b', rightVersion, sideB)}
        {renderAnalysis()}
      </div>
    )
  }

  return (
    <main className='h-full min-h-0 bg-surface-primary'>{renderBody()}</main>
  )
}

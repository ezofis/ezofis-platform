import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useEmbedMode from '@/hooks/useEmbedMode'
import authUserStore from '@/stores/authUserStore'
import type { BreadcrumbItem } from '../components/Breadcrumbs'
import type {
  AppView,
  ExplorerView,
  FileItem,
  FolderItem,
  RepositoryDetail,
  RepositoryFilePage,
  TreeNode,
} from '../types/folderTypes'
import {
  decodeRepositoryNodeId,
  type DynamicRepositoryColumn,
  encodeRepositoryNodeId,
  folderApi,
  foldersToTreeNodes,
  getFolderContextFilters,
  type RepositoryItemFilterField,
} from '../api/folderApi'
import { matchesSearchText } from '../components/FolderFilterBar'
import { setFolderExplorerSearchSnapshot } from '../stores/folderExplorerSearchCache'
import {
  clearAskAiFolderExplorerQuery,
  clearFolderExplorerAskAiQueryMarker,
  FOLDER_EXPLORER_SESSION_KEY,
  hasFolderExplorerAskAiQueryMarker,
  markFolderExplorerAskAiQuery,
  readFolderExplorerStoredState,
  writeFolderExplorerStoredState,
} from '../utils/folderExplorerSession'
import {
  buildFilterOptionsCacheFromData,
  DEFAULT_FOLDER_PAGE_SIZE,
  DEFAULT_PAGE_SIZE,
  findNodeById,
  findPathToNode,
  FOLDER_SEARCH_DEBOUNCE_MS,
  type FolderPageMeta,
  getChildIds,
  getFileId,
  getFolderPageMeta,
  getRepositoryIdFromFolder,
  getRepositoryRootNodeId,
  mergeFilesById,
  mergeFolderFilterOptionsCache,
  mergeFoldersById,
  syncTreeChildren,
  updateTreeNode,
} from '../utils/folderExplorerUtils'
import { resolveShareContext } from '../utils/shareContextStorage'

export type UseFolderExplorerReturn = ReturnType<typeof useFolderExplorer>

/** Normal (unsearched) listing, kept apart from search results. */
type BaseListingSnapshot = {
  filePage?: RepositoryFilePage
  files: FileItem[]
  filterKey: string
  folderId: string
  folderPage: FolderPageMeta
  folders: FolderItem[]
  listAllFiles: boolean
}

const toFilterKey = (
  file: Record<string, string>,
  folder: Record<string, string>,
) => JSON.stringify({ file, folder })

/**
 * Keep already-loaded matches, then append only API records not yet present.
 * When the API result is paged, local-only matches may sit on a later API
 * page, so only matches the API also returned are kept to avoid duplicates.
 */
const mergeSearchResults = <T>(
  existingMatches: T[],
  apiResults: T[],
  getId: (item: T) => string,
  isComplete: boolean,
) => {
  const apiIds = new Set(apiResults.map(getId).filter(Boolean))
  const merged = new Map<string, T>()
  const withoutId: T[] = []

  for (const item of existingMatches) {
    const id = getId(item)
    if (id && (isComplete || apiIds.has(id))) merged.set(id, item)
  }
  for (const item of apiResults) {
    const id = getId(item)
    if (!id) withoutId.push(item)
    else if (!merged.has(id)) merged.set(id, item)
  }

  return [...merged.values(), ...withoutId]
}

export function useFolderExplorer() {
  const embedMode = useEmbedMode()
  const storedState = useMemo(() => {
    const stored = readFolderExplorerStoredState()
    if (!stored) return null

    // Only chatbot-applied search/filters are ephemeral.
    if (
      stored.filterSource === 'ask-ai' ||
      hasFolderExplorerAskAiQueryMarker()
    ) {
      clearAskAiFolderExplorerQuery()
      return {
        ...stored,
        fileFilters: {},
        fileSearch: '',
        filterSource: null,
        folderFilters: {},
        folderSearch: '',
      }
    }

    return stored
  }, [])

  const [tree, setTree] = useState<TreeNode[]>([])
  const [activeFolder, setActiveFolder] = useState(
    storedState?.activeFolder ?? '',
  )
  const [selectedRepository, setSelectedRepository] =
    useState<RepositoryDetail | null>(null)
  const [viewMode, setViewModeState] = useState<ExplorerView>(
    ((embedMode.isEmbed ? embedMode.viewMode : undefined) ||
      storedState?.viewMode ||
      'grid') as ExplorerView,
  )
  const initialAppView: AppView = (() => {
    const raw = storedState?.appView as AppView
    if (raw === 'details' && storedState?.selectedFile) {
      return 'details'
    }
    return 'explorer'
  })()
  const [appView, setAppView] = useState<AppView>(initialAppView)
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([])
  const [folders, setFolders] = useState<FolderItem[]>([])
  const [files, setFiles] = useState<FileItem[]>([])
  const [fileColumns, setFileColumns] = useState<DynamicRepositoryColumn[]>([])
  const [itemFilterFields, setItemFilterFields] = useState<
    RepositoryItemFilterField[]
  >([])
  const [filePage, setFilePage] = useState<RepositoryFilePage | undefined>()
  const [folderPage, setFolderPage] = useState<FolderPageMeta | undefined>()
  const [selectedFile, setSelectedFile] = useState(
    storedState?.selectedFile ?? '',
  )
  const [expandedIds, setExpandedIds] = useState<string[]>(
    storedState?.expandedIds ?? [],
  )
  const [loading, setLoading] = useState(false)
  // Separate from `loading`: the tree can arrive while the folder's content is
  // still on its way, and must not switch that flag off.
  const [loadingTree, setLoadingTree] = useState(true)
  const [loadingPage, setLoadingPage] = useState(false)
  const [loadingFolders, setLoadingFolders] = useState(false)
  const [treeLoadingId, setTreeLoadingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pageSize, setPageSize] = useState(
    storedState?.pageSize ?? DEFAULT_PAGE_SIZE,
  )
  const [folderSearch, setFolderSearchState] = useState(
    storedState?.folderSearch ?? '',
  )
  const [fileSearch, setFileSearchState] = useState(
    storedState?.fileSearch ?? '',
  )
  const [fileFilters, setFileFiltersState] = useState<Record<string, string>>(
    (embedMode.isEmbed ? embedMode.filters : undefined) ||
      storedState?.fileFilters ||
      {},
  )

  const [folderFilters, setFolderFiltersState] = useState<
    Record<string, string>
  >(storedState?.folderFilters || {})
  const [folderFilterOptionSource, setFolderFilterOptionSource] = useState<
    FolderItem[]
  >([])
  const [filterOptionsCache, setFilterOptionsCache] = useState<
    Record<string, { label: string; value: string }[]>
  >({})
  const [currentFolderGroupField, setCurrentFolderGroupField] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  /** Search terms the current files/folders were resolved for by the API. */
  const [appliedSearch, setAppliedSearch] = useState({
    fileSearch: '',
    folderSearch: '',
  })
  const baseListingRef = useRef<BaseListingSnapshot | null>(null)
  const cursorByFolderRef = useRef<
    Record<string, Record<number, string | null>>
  >({})
  const requestSeqRef = useRef(0)
  const folderLoadLockRef = useRef(false)
  const lastRequestedFolderPageRef = useRef<Record<string, number>>({})
  const loadedRepositoryIdRef = useRef<string | null>(null)
  const pageSizeRef = useRef(pageSize)
  const fileFiltersRef = useRef(fileFilters)
  const folderFiltersRef = useRef(folderFilters)
  const folderSearchRef = useRef(folderSearch)
  const fileSearchRef = useRef(fileSearch)
  const skipFilterReloadRef = useRef(false)
  const lastExecutedSearchRef = useRef({ fileSearch: '', folderSearch: '' })
  const deferFilterApiRef = useRef(false)
  const deferFilterSnapshotRef = useRef('')
  const treeRef = useRef(tree)
  const lastDeepFolderRef = useRef<string | null>(null)
  /** Ask AI filters should not survive leaving /folders via the side menu. */
  const filtersEphemeralRef = useRef(storedState?.filterSource === 'ask-ai')
  const filterSourceRef = useRef<'ask-ai' | 'manual' | null>(
    storedState?.filterSource === 'ask-ai'
      ? 'ask-ai'
      : storedState?.filterSource === 'manual'
        ? 'manual'
        : null,
  )

  treeRef.current = tree
  pageSizeRef.current = pageSize
  fileFiltersRef.current = fileFilters
  folderFiltersRef.current = folderFilters
  folderSearchRef.current = folderSearch
  fileSearchRef.current = fileSearch

  const getFilterSnapshot = () =>
    toFilterKey(fileFiltersRef.current, folderFiltersRef.current)

  type FilterWriteOptions = { fromAskAi?: boolean; manual?: boolean }

  const markFilterSource = (source: 'ask-ai' | 'manual' | null) => {
    filterSourceRef.current = source
    filtersEphemeralRef.current = source === 'ask-ai'
    if (source === 'ask-ai') {
      markFolderExplorerAskAiQuery()
    } else {
      writeFolderExplorerStoredState({ filterSource: source })
      clearFolderExplorerAskAiQueryMarker()
    }
  }

  const setFileFilters = useCallback(
    (next: Record<string, string>, options?: FilterWriteOptions) => {
      fileFiltersRef.current = next
      if (options?.fromAskAi) markFilterSource('ask-ai')
      else if (options?.manual) markFilterSource('manual')
      setFileFiltersState(next)
    },
    [],
  )

  const setFileSearch = useCallback(
    (value: string, options?: FilterWriteOptions) => {
      const wasAskAi = filterSourceRef.current === 'ask-ai'
      fileSearchRef.current = value
      if (options?.fromAskAi) markFilterSource('ask-ai')
      else if (options?.manual) markFilterSource('manual')
      setFileSearchState(value)

      if (wasAskAi && options?.manual && !value.trim()) {
        fileFiltersRef.current = {}
        setFileFiltersState({})
        folderFiltersRef.current = {}
        setFolderFiltersState({})
      }
    },
    [],
  )

  const setFolderFilters = useCallback(
    (next: Record<string, string>, options?: FilterWriteOptions) => {
      folderFiltersRef.current = next
      if (options?.fromAskAi) markFilterSource('ask-ai')
      else if (options?.manual) markFilterSource('manual')
      setFolderFiltersState(next)
    },
    [],
  )

  const setFolderSearch = useCallback(
    (value: string, options?: FilterWriteOptions) => {
      const wasAskAi = filterSourceRef.current === 'ask-ai'
      folderSearchRef.current = value
      if (options?.fromAskAi) markFilterSource('ask-ai')
      else if (options?.manual) markFilterSource('manual')
      setFolderSearchState(value)

      if (wasAskAi && options?.manual && !value.trim()) {
        fileFiltersRef.current = {}
        setFileFiltersState({})
        folderFiltersRef.current = {}
        setFolderFiltersState({})
      }
    },
    [],
  )

  const hasActiveFolderBrowseQuery = (
    nextFolderFilters: Record<string, string> = folderFiltersRef.current,
    nextFolderSearch = folderSearchRef.current,
  ) =>
    Object.values(nextFolderFilters).some(Boolean) ||
    Boolean(nextFolderSearch.trim())

  const syncFolderFilterOptionSource = (
    incomingFolders: FolderItem[] = [],
    {
      append = false,
      folderFilters: nextFolderFilters = folderFiltersRef.current,
      folderSearch: nextFolderSearch = folderSearchRef.current,
    }: {
      append?: boolean
      folderFilters?: Record<string, string>
      folderSearch?: string
    } = {},
  ) => {
    if (hasActiveFolderBrowseQuery(nextFolderFilters, nextFolderSearch)) return

    setFolderFilterOptionSource((previous) =>
      append ? mergeFoldersById(previous, incomingFolders) : incomingFolders,
    )
  }

  useEffect(() => {
    try {
      sessionStorage.setItem(
        FOLDER_EXPLORER_SESSION_KEY,
        JSON.stringify({
          activeFolder,
          appView: appView === 'details' ? 'details' : 'explorer',
          expandedIds,
          fileFilters,
          fileSearch,
          filterSource: filterSourceRef.current,
          folderFilters,
          folderSearch,
          pageSize,
          selectedFile,
          viewMode,
        }),
      )
    } catch {
      // ignore
    }
  }, [
    activeFolder,
    appView,
    selectedFile,
    viewMode,
    expandedIds,
    folderSearch,
    fileSearch,
    folderFilters,
    pageSize,
  ])

  const syncFilterOptionsCache = ({
    columns = [],
    files = [],
    folders = [],
  }: {
    columns?: DynamicRepositoryColumn[]
    files?: FileItem[]
    folders?: FolderItem[]
  }) => {
    if (!folders.length && !files.length) return

    const hasActiveFilters =
      Object.values(fileFiltersRef.current).some(Boolean) ||
      Object.values(folderFiltersRef.current).some(Boolean)

    // Keep baseline cache for currently saved filters; don't merge filtered results.
    if (hasActiveFilters) return

    const extracted = buildFilterOptionsCacheFromData({
      columns,
      files: files as Array<Record<string, any>>,
      folders,
    })

    setFilterOptionsCache((previous) =>
      mergeFolderFilterOptionsCache(previous, extracted),
    )
  }

  const getSelectedFileRow = useCallback(
    (selectedFileId: string) =>
      files.find((file) => getFileId(file) === selectedFileId),
    [files],
  )

  const folderContextFilters = useMemo(
    () => getFolderContextFilters(activeFolder),
    [activeFolder],
  )

  const loadSelectedRepository = async (
    folderId: string,
    options?: { force?: boolean },
  ) => {
    const decoded = decodeRepositoryNodeId(folderId)

    if (!decoded || decoded.kind === 'static') {
      loadedRepositoryIdRef.current = null
      setSelectedRepository(null)
      setItemFilterFields([])
      return null
    }

    const repositoryId = decoded.repositoryId

    // Only hit /repositories/{id} when the repository id changes
    // (or when an explicit refresh is requested).
    if (!options?.force && loadedRepositoryIdRef.current === repositoryId) {
      return null
    }

    try {
      const [repository, filterFieldsResult] = await Promise.all([
        folderApi.getRepositoryFullData(repositoryId, {
          force: options?.force,
        }),
        folderApi.getItemFilterFields(repositoryId).catch(() => []),
      ])
      loadedRepositoryIdRef.current = repositoryId
      setSelectedRepository(repository as RepositoryDetail)
      setItemFilterFields(filterFieldsResult)
      return repository
    } catch (exception: any) {
      const isCanceled =
        exception?.code === 'ERR_CANCELED' ||
        exception?.name === 'CanceledError' ||
        /cancel/i.test(String(exception?.message || ''))

      if (isCanceled) return null

      loadedRepositoryIdRef.current = null
      setSelectedRepository(null)
      setItemFilterFields([])
      setError(exception?.message || 'Unable to load repository details')
      return null
    }
  }

  const loadFolderContent = async ({
    appendFolders = false,
    cursor = null,
    fileFilters,
    fileSearch,
    folderFilters,
    folderId,
    folderPageOnly = false,
    folderSearch,
    includeFiles,
    listAllFiles,
    page = 1,
    pageOnly = false,
    pageSizeValue = pageSize,
    syncTree = true,
  }: {
    appendFolders?: boolean
    cursor?: string | null
    fileFilters?: Record<string, string>
    fileSearch?: string
    folderFilters?: Record<string, string>
    folderId: string
    folderPageOnly?: boolean
    folderSearch?: string
    includeFiles?: boolean
    listAllFiles?: boolean
    page?: number
    pageOnly?: boolean
    pageSizeValue?: number
    syncTree?: boolean
  }) => {
    const requestId = ++requestSeqRef.current

    const isSearchCall = Boolean(
      (folderSearch !== undefined
        ? folderSearch
        : folderSearchRef.current
      ).trim() ||
      (fileSearch !== undefined ? fileSearch : fileSearchRef.current).trim(),
    )

    if (folderPageOnly) setLoadingFolders(true)
    else if (pageOnly) setLoadingPage(true)
    else if (isSearchCall) setRefreshing(true)
    else setLoading(true)

    setError('')

    const effectiveFileFilters = fileFilters ?? fileFiltersRef.current
    const effectiveFolderFilters = folderFilters ?? folderFiltersRef.current
    const effectiveListAllFiles = listAllFiles ?? viewMode === 'list'

    try {
      const response = await folderApi.getFolderContent(folderId, {
        cursor,
        fileFilters: effectiveFileFilters,
        fileSearch:
          fileSearch !== undefined
            ? fileSearch
            : fileSearchRef.current.trim() || undefined,
        folderFilters: effectiveFolderFilters,
        folderSearch:
          folderSearch !== undefined
            ? folderSearch
            : folderSearchRef.current.trim() || undefined,
        includeFiles,
        listAllFiles: effectiveListAllFiles,
        page,
        pageSize: pageSizeValue,
      })

      if (requestId !== requestSeqRef.current) return response

      const nextFolderPage = getFolderPageMeta(response)

      setBreadcrumbs(response.breadcrumbs)
      const activeFileSearch = (
        fileSearch !== undefined ? fileSearch : fileSearchRef.current
      ).trim()
      const activeFolderSearch = (
        folderSearch !== undefined ? folderSearch : folderSearchRef.current
      ).trim()

      const filterKey = toFilterKey(
        effectiveFileFilters,
        effectiveFolderFilters,
      )
      let apiFolders = response.folders || []
      let apiFiles = (response.files || []).filter(
        (file) => !file.isStaged && !file.stageFileId,
      )
      let resolvedFilePage = response.filePage
      let resolvedFolderPage = nextFolderPage

      // First page of a search: merge with matches already loaded in this
      // folder's normal listing so existing rows are kept and only new,
      // unique records are added.
      const base = baseListingRef.current
      if (
        isSearchCall &&
        !folderPageOnly &&
        !appendFolders &&
        (response.filePage?.page ?? page) === 1 &&
        base?.folderId === folderId &&
        base.filterKey === filterKey
      ) {
        if (activeFileSearch) {
          const filesComplete =
            !response.filePage ||
            (!response.filePage.hasMore && response.filePage.totalPages <= 1)
          apiFiles = mergeSearchResults(
            base.files.filter((file) =>
              matchesSearchText(file, activeFileSearch),
            ),
            apiFiles,
            getFileId,
            filesComplete,
          )
          if (filesComplete && resolvedFilePage) {
            resolvedFilePage = {
              ...resolvedFilePage,
              totalCount: apiFiles.length,
            }
          }
        }
        if (activeFolderSearch) {
          const foldersComplete = !nextFolderPage.hasMore
          apiFolders = mergeSearchResults(
            base.folders.filter((folder) =>
              matchesSearchText(folder, activeFolderSearch),
            ),
            apiFolders,
            (folder) => String(folder.id || ''),
            foldersComplete,
          )
          if (foldersComplete) {
            resolvedFolderPage = {
              ...resolvedFolderPage,
              totalCount: apiFolders.length,
            }
          }
        }
      }

      // Cache the normal listing separately so clearing search can restore it
      // without mixing in search results.
      if (!isSearchCall && !folderPageOnly && !appendFolders) {
        baseListingRef.current = {
          filePage: response.filePage,
          files: apiFiles,
          filterKey,
          folderId,
          folderPage: nextFolderPage,
          folders: apiFolders,
          listAllFiles: effectiveListAllFiles,
        }
      }

      if (!folderPageOnly) {
        setAppliedSearch({
          fileSearch: isSearchCall ? activeFileSearch : '',
          folderSearch: isSearchCall ? activeFolderSearch : '',
        })
      }

      setFolders((previous) => {
        if (appendFolders) {
          return mergeFoldersById(previous, apiFolders)
        }
        return apiFolders
      })

      syncFolderFilterOptionSource(response.folders || [], {
        append: appendFolders,
        folderFilters: folderFilters ?? folderFiltersRef.current,
        folderSearch:
          folderSearch !== undefined ? folderSearch : folderSearchRef.current,
      })
      syncFilterOptionsCache({
        columns: response.fileColumns || [],
        files: folderPageOnly ? [] : response.files || [],
        folders: response.folders || [],
      })

      setFiles((previous) => {
        if (folderPageOnly) return previous
        return apiFiles
      })
      setFileColumns(response.fileColumns || [])
      setCurrentFolderGroupField(response.currentFolderGroupField || '')
      setFilePage(resolvedFilePage)
      setFolderPage(resolvedFolderPage)

      if (folderPageOnly) {
        lastRequestedFolderPageRef.current[folderId] = nextFolderPage.page
      }

      if (response.filePage) {
        if (!cursorByFolderRef.current[folderId]) {
          cursorByFolderRef.current[folderId] = { 1: null }
        }
        if (response.filePage.nextCursor) {
          cursorByFolderRef.current[folderId][response.filePage.page + 1] =
            response.filePage.nextCursor
        }
      }

      if (syncTree && !appendFolders && !isSearchCall) {
        setTree((previous) =>
          syncTreeChildren(previous, folderId, response.folders || []),
        )
      }

      return response
    } catch (exception: any) {
      const isCanceled =
        exception?.code === 'ERR_CANCELED' ||
        exception?.name === 'CanceledError' ||
        /cancel/i.test(String(exception?.message || ''))

      // Aborted duplicate requests must not wipe explorer state.
      if (isCanceled) return undefined

      if (requestId === requestSeqRef.current) {
        if (folderPageOnly) {
          setError('')
        } else {
          setBreadcrumbs([])
          setFolders([])
          setFiles([])
          setFileColumns([])
          setCurrentFolderGroupField('')
          setFilePage(undefined)
          setFolderPage(undefined)
          setError(exception?.message || 'Unable to load folder content')
        }
      }
      throw exception
    } finally {
      if (requestId === requestSeqRef.current) {
        setLoading(false)
        setLoadingPage(false)
        setLoadingFolders(false)
        setRefreshing(false)
        if (folderPageOnly) folderLoadLockRef.current = false
      }
    }
  }

  const ensureTreeChildrenLoaded = async (folderId: string) => {
    const node = findNodeById(tree, folderId)
    if (!node || !node.hasChildren || node.isLoaded) return

    setTreeLoadingId(folderId)
    setTree((previous) =>
      updateTreeNode(previous, folderId, (item) => ({
        ...item,
        isLoading: true,
      })),
    )

    try {
      const response = await folderApi.getFolderChildren(folderId, {
        page: 1,
        pageSize: DEFAULT_FOLDER_PAGE_SIZE,
      })
      setTree((previous) =>
        syncTreeChildren(previous, folderId, response.folders),
      )
    } catch {
      // Ignore failures here (including aborted duplicate children calls).
      // Selecting a folder reloads content via the activeFolder effect.
    } finally {
      setTreeLoadingId(null)
      setTree((previous) =>
        updateTreeNode(previous, folderId, (item) => ({
          ...item,
          isLoading: false,
        })),
      )
    }
  }

  useEffect(() => {
    let mounted = true
    const openedShareRef = { current: false }

    const bootstrap = async () => {
      setLoadingTree(true)
      setError('')

      const shareCtx = resolveShareContext(
        authUserStore.getState().shareContext,
      )
      const shareRepoId = String(shareCtx?.sourceRepositoryId || '').trim()
      const shareItemId = String(shareCtx?.sourceItemId || '').trim()
      const isFileShare =
        Boolean(shareCtx) &&
        !shareCtx?.workflowInstanceId &&
        Boolean(shareRepoId) &&
        Boolean(shareItemId)

      // A shared file opens straight away: show its details before the
      // folder tree arrives, so the guest never sees the folder list first.
      const fallbackShareNodeId = isFileShare
        ? encodeRepositoryNodeId({
            kind: 'repository',
            label: 'Shared repository',
            repositoryId: shareRepoId,
          })
        : ''
      if (isFileShare && !openedShareRef.current) {
        openedShareRef.current = true
        if (shareCtx && !authUserStore.getState().shareContext) {
          authUserStore.getState().setShareContext(shareCtx)
        }
        setActiveFolder(fallbackShareNodeId)
        setExpandedIds([fallbackShareNodeId])
        cursorByFolderRef.current[fallbackShareNodeId] = { 1: null }
        setSelectedFile(shareItemId)
        setAppView('details')
      }

      try {
        const response = await folderApi.getTree()
        if (!mounted) return

        setTree(response)

        if (isFileShare) {
          const sharedRepoNode = response.find((node) => {
            const decoded = decodeRepositoryNodeId(node.id)
            return (
              decoded?.kind === 'repository' &&
              String(decoded.repositoryId) === shareRepoId
            )
          })
          if (sharedRepoNode && sharedRepoNode.id !== fallbackShareNodeId) {
            setActiveFolder(sharedRepoNode.id)
            setExpandedIds([sharedRepoNode.id])
            cursorByFolderRef.current[sharedRepoNode.id] = { 1: null }
          }
          return
        }

        const firstRepository =
          response.find((node) => !node.isStatic) || response[0]
        const storedFolderId = String(storedState?.activeFolder || '').trim()
        if (firstRepository && !storedFolderId) {
          setActiveFolder(firstRepository.id)
          setExpandedIds([firstRepository.id])
          cursorByFolderRef.current[firstRepository.id] = { 1: null }
        }
      } catch (exception: any) {
        if (!mounted) return
        setError(exception?.message || 'Unable to load repositories')
      } finally {
        if (mounted) setLoadingTree(false)
      }
    }

    bootstrap()

    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (!tree.length || !breadcrumbs.length) return

    let mounted = true
    const loadMissingTreePath = async () => {
      for (const crumb of breadcrumbs) {
        if (!crumb.id || !mounted) continue

        const node = findNodeById(treeRef.current, crumb.id)
        if (node && (node.isLoaded || node.isLoading)) continue

        setTree((prev) =>
          updateTreeNode(prev, crumb.id, (n) => ({ ...n, isLoading: true })),
        )

        try {
          const response = await folderApi.getFolderChildren(crumb.id, {
            page: 1,
            pageSize: DEFAULT_FOLDER_PAGE_SIZE,
          })
          if (!mounted) return
          setTree((prev) => syncTreeChildren(prev, crumb.id, response.folders))
        } catch {
          if (!mounted) return
          setTree((prev) =>
            updateTreeNode(prev, crumb.id, (n) => ({ ...n, isLoading: false })),
          )
          break
        }
      }
    }

    loadMissingTreePath()

    return () => {
      mounted = false
    }
  }, [breadcrumbs, tree.length])

  const initialUrlFiltersAppliedRef = useRef(false)
  const isInitialMountRef = useRef(true)
  const prevActiveFolderRef = useRef(activeFolder)
  const isViewChangingRef = useRef(false)
  // Grid view + a filter applied: switch to list view, whose load fetches
  // every matching file. Returns true when it switched (the view change
  // runs the load, so the caller skips its own).
  const switchToListForFiltersRef = useRef<() => boolean>(() => false)

  useEffect(() => {
    if (!activeFolder) return

    const isInitialMount = isInitialMountRef.current
    if (isInitialMount) {
      isInitialMountRef.current = false
    }

    const isViewChanging = isViewChangingRef.current
    if (isViewChanging) {
      isViewChangingRef.current = false
    }

    const folderChanged = prevActiveFolderRef.current !== activeFolder
    prevActiveFolderRef.current = activeFolder

    let nextFileFilters: Record<string, string> = {}
    let nextFolderFilters: Record<string, string> = {}
    let nextFolderSearch = ''
    let nextFileSearch = ''
    let filtersStateUpdated = false

    if (folderChanged && !isInitialMount && !isViewChanging) {
      markFilterSource(null)
      folderSearchRef.current = ''
      setFolderSearchState('')
      fileSearchRef.current = ''
      setFileSearchState('')
      setFolderFiltersState({})
      fileFiltersRef.current = {}
      setFileFiltersState({})
      setFolderFilterOptionSource([])
      setFilterOptionsCache({})
      filtersStateUpdated = true
    } else if (isInitialMount) {
      nextFileFilters = fileFiltersRef.current
      nextFolderFilters = folderFiltersRef.current
      nextFolderSearch = folderSearchRef.current
      nextFileSearch = fileSearchRef.current

      if (
        !initialUrlFiltersAppliedRef.current &&
        embedMode.isEmbed &&
        embedMode.filters &&
        Object.keys(embedMode.filters).length > 0
      ) {
        nextFileFilters = embedMode.filters
        setFileFiltersState(embedMode.filters)
        fileFiltersRef.current = embedMode.filters
        initialUrlFiltersAppliedRef.current = true
        filtersStateUpdated = true
      }
    } else {
      nextFileFilters = fileFiltersRef.current
      nextFolderFilters = folderFiltersRef.current
      nextFolderSearch = folderSearchRef.current
      nextFileSearch = fileSearchRef.current
    }

    cursorByFolderRef.current[activeFolder] = { 1: null }
    folderLoadLockRef.current = false
    lastRequestedFolderPageRef.current[activeFolder] = 1

    // Always skip the filters effect once after this load so mount / folder
    // changes do not immediately fire a second unscoped getFolderContent.
    if (filtersStateUpdated || isInitialMount) {
      skipFilterReloadRef.current = true
    }

    lastExecutedSearchRef.current = {
      fileSearch: nextFileSearch,
      folderSearch: nextFolderSearch,
    }

    loadSelectedRepository(activeFolder)
    loadFolderContent({
      fileFilters: nextFileFilters,
      fileSearch: nextFileSearch,
      folderFilters: nextFolderFilters,
      folderId: activeFolder,
      folderSearch: nextFolderSearch,
      listAllFiles:
        viewMode === 'list' || Boolean(nextFileSearch || nextFolderSearch),
      page: 1,
      pageSizeValue: pageSizeRef.current,
      syncTree: viewMode === 'grid' && !nextFileSearch && !nextFolderSearch,
    }).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeFolder, viewMode])

  const restoreBaseListing = () => {
    const base = baseListingRef.current
    if (
      !base ||
      base.folderId !== activeFolder ||
      base.listAllFiles !== (viewMode === 'list') ||
      base.filterKey !== getFilterSnapshot() ||
      (base.filePage?.page ?? 1) !== 1
    ) {
      return false
    }

    // Invalidate any in-flight search response so it can't overwrite this.
    requestSeqRef.current += 1

    cursorByFolderRef.current[activeFolder] = { 1: null }
    if (base.filePage?.nextCursor) {
      cursorByFolderRef.current[activeFolder][2] = base.filePage.nextCursor
    }
    folderLoadLockRef.current = false
    lastRequestedFolderPageRef.current[activeFolder] = base.folderPage.page

    setFiles(base.files)
    setFolders(base.folders)
    setFilePage(base.filePage)
    setFolderPage(base.folderPage)
    setAppliedSearch({ fileSearch: '', folderSearch: '' })
    syncFolderFilterOptionSource(base.folders, { folderSearch: '' })
    setError('')
    setLoading(false)
    setLoadingPage(false)
    setLoadingFolders(false)
    setRefreshing(false)
    return true
  }

  useEffect(() => {
    if (!activeFolder) return

    const trimmedFolder = folderSearch.trim()
    const trimmedFile = fileSearch.trim()
    const lastExecuted = lastExecutedSearchRef.current

    if (
      lastExecuted.folderSearch === trimmedFolder &&
      lastExecuted.fileSearch === trimmedFile
    ) {
      return
    }

    // Cleared search: show the cached normal listing right away instead of
    // stale search results, and refetch the unfiltered list without debounce.
    const isCleared = !trimmedFolder && !trimmedFile
    if (isCleared) restoreBaseListing()

    const timer = window.setTimeout(
      async () => {
        cursorByFolderRef.current[activeFolder] = { 1: null }
        folderLoadLockRef.current = false
        lastRequestedFolderPageRef.current[activeFolder] = 1
        lastExecutedSearchRef.current = {
          fileSearch: trimmedFile,
          folderSearch: trimmedFolder,
        }

        try {
          await loadFolderContent({
            fileFilters: fileFiltersRef.current,
            fileSearch: trimmedFile,
            folderFilters: folderFiltersRef.current,
            folderId: activeFolder,
            folderSearch: trimmedFolder,
            listAllFiles:
              viewMode === 'list' || Boolean(trimmedFile || trimmedFolder),
            page: 1,
            pageSizeValue: pageSizeRef.current,
            syncTree: viewMode === 'grid' && !trimmedFile && !trimmedFolder,
          })
        } catch {
          // Error is handled safely inside loadFolderContent
        }
      },
      isCleared ? 0 : FOLDER_SEARCH_DEBOUNCE_MS,
    )

    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderSearch, fileSearch])

  useEffect(() => {
    if (!activeFolder) return

    if (skipFilterReloadRef.current) {
      skipFilterReloadRef.current = false
      return
    }

    // Multi-select: keep local filtering while menu is open; API runs on close.
    if (deferFilterApiRef.current) return

    if (switchToListForFiltersRef.current()) return

    cursorByFolderRef.current[activeFolder] = { 1: null }
    folderLoadLockRef.current = false
    lastRequestedFolderPageRef.current[activeFolder] = 1

    loadFolderContent({
      fileFilters,
      fileSearch: fileSearchRef.current.trim(),
      folderFilters,
      folderId: activeFolder,
      folderSearch: folderSearchRef.current.trim(),
      listAllFiles:
        viewMode === 'list' ||
        Boolean(fileSearchRef.current.trim() || folderSearchRef.current.trim()),
      page: 1,
      pageSizeValue: pageSizeRef.current,
      syncTree: viewMode === 'grid',
    }).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileFilters, folderFilters])

  const beginFilterDefer = useCallback(() => {
    deferFilterApiRef.current = true
    deferFilterSnapshotRef.current = getFilterSnapshot()
  }, [])

  const commitFilterDefer = useCallback(() => {
    if (!deferFilterApiRef.current) return

    // Wait one tick so the last checkbox selection is in refs before commit.
    queueMicrotask(() => {
      if (!deferFilterApiRef.current) return
      deferFilterApiRef.current = false

      if (getFilterSnapshot() === deferFilterSnapshotRef.current) return

      if (!activeFolder) return

      if (switchToListForFiltersRef.current()) return

      cursorByFolderRef.current[activeFolder] = { 1: null }
      folderLoadLockRef.current = false
      lastRequestedFolderPageRef.current[activeFolder] = 1

      loadFolderContent({
        fileFilters: fileFiltersRef.current,
        fileSearch: fileSearchRef.current.trim(),
        folderFilters: folderFiltersRef.current,
        folderId: activeFolder,
        folderSearch: folderSearchRef.current.trim(),
        listAllFiles:
          viewMode === 'list' ||
          Boolean(
            fileSearchRef.current.trim() || folderSearchRef.current.trim(),
          ),
        page: 1,
        pageSizeValue: pageSizeRef.current,
        syncTree: viewMode === 'grid',
      }).catch(() => undefined)
    })
  }, [activeFolder, viewMode])

  const selectFolder = useCallback(
    (id: string) => {
      if (!id) {
        setActiveFolder('')
        setBreadcrumbs([])
        setExpandedIds([])
        setAppView('explorer')
        return
      }

      // Always restore explorer selection (used after Upload / archive).
      // Bypasses the loading guard in openFolder so grid tree + list
      // repository dropdown keep the folder that was selected before upload.
      setActiveFolder(id)
      setAppView('explorer')

      const path = findPathToNode(tree, id)
      setExpandedIds((previous) =>
        Array.from(new Set([...(path.length ? path : previous), id])),
      )
    },
    [tree],
  )

  const openFolder = async (id: string) => {
    if (id === activeFolder) {
      setAppView('explorer')
      return
    }

    // Selection only — content + repository details load in the activeFolder
    // effect. Do not block on loading; that prevented opening folders on a
    // fresh render while the tree bootstrap was still finishing.
    selectFolder(id)
  }

  /**
   * Breadcrumb click: always shows that folder without any filters or
   * search, including the top "Folders" level (id ''), which the
   * activeFolder effect does not reset. The same folder reloads its plain
   * listing.
   */
  const openFolderFromBreadcrumb = (id: string) => {
    setAppView('explorer')

    const hasSearch = Boolean(
      fileSearchRef.current.trim() || folderSearchRef.current.trim(),
    )
    const hasFilters = [fileFiltersRef.current, folderFiltersRef.current].some(
      (filters) =>
        Object.values(filters || {}).some((value) =>
          String(value ?? '').trim(),
        ),
    )
    if (!hasSearch && !hasFilters) {
      if (id !== activeFolder) selectFolder(id)
      return
    }

    markFilterSource(null)
    deferFilterApiRef.current = false
    // Same folder: when a search is cleared the search effect reloads
    // (reading the emptied filter refs), so skip the filter effect's
    // duplicate load.
    if (id === activeFolder && hasSearch && hasFilters) {
      skipFilterReloadRef.current = true
    }
    // Another folder: its own load runs with the cleared state, so neither
    // the search nor the filter effect should load the old folder again.
    if (id !== activeFolder) {
      lastExecutedSearchRef.current = { fileSearch: '', folderSearch: '' }
      skipFilterReloadRef.current = true
    }
    fileSearchRef.current = ''
    folderSearchRef.current = ''
    fileFiltersRef.current = {}
    folderFiltersRef.current = {}
    setFileSearchState('')
    setFolderSearchState('')
    setFileFiltersState({})
    setFolderFiltersState({})
    setFolderFilterOptionSource([])
    setFilterOptionsCache({})
    // Another folder (or the top level): the cleared state loads with it.
    if (id !== activeFolder) selectFolder(id)
  }

  const toggleFolder = async (id: string) => {
    const node = findNodeById(tree, id)
    const shouldLoad = !expandedIds.includes(id)

    setExpandedIds((previous) => {
      const isOpen = previous.includes(id)

      if (isOpen) {
        const childIds = node ? getChildIds(node) : []
        return previous.filter(
          (item) => item !== id && !childIds.includes(item),
        )
      }

      const path = findPathToNode(tree, id)
      return Array.from(new Set([...previous, ...path, id]))
    })

    if (shouldLoad) await ensureTreeChildrenLoaded(id)
  }

  const loadMoreFolders = async () => {
    const totalFoldersFromApi = folderPage?.totalCount ?? folders.length
    const alreadyFetchedAllFolders =
      totalFoldersFromApi > 0 && folders.length >= totalFoldersFromApi

    if (
      !activeFolder ||
      loading ||
      loadingPage ||
      loadingFolders ||
      !folderPage?.hasMore ||
      alreadyFetchedAllFolders
    )
      return

    if (folderLoadLockRef.current) return

    const effectivePageSize = folderPage.pageSize || DEFAULT_FOLDER_PAGE_SIZE
    const nextPage = Math.max(
      folderPage.page + 1,
      Math.floor(folders.length / effectivePageSize) + 1,
    )

    const lastRequestedPage =
      lastRequestedFolderPageRef.current[activeFolder] || folderPage.page
    if (nextPage <= lastRequestedPage) return

    folderLoadLockRef.current = true
    lastRequestedFolderPageRef.current[activeFolder] = nextPage
    setLoadingFolders(true)

    try {
      const response = await folderApi.getFolderChildren(activeFolder, {
        folderFilters: folderFiltersRef.current,
        folderSearch: folderSearch.trim(),
        page: nextPage,
        pageSize: effectivePageSize,
      })

      const incomingFolders = response?.folders || []
      const nextFolderPage = getFolderPageMeta(response)

      setFolders((previous) => mergeFoldersById(previous, incomingFolders))
      syncFolderFilterOptionSource(incomingFolders, {
        append: true,
        folderFilters: folderFiltersRef.current,
        folderSearch: folderSearchRef.current,
      })
      syncFilterOptionsCache({
        folders: incomingFolders,
      })
      setFolderPage(nextFolderPage)
      lastRequestedFolderPageRef.current[activeFolder] = nextFolderPage.page

      setTree((previous) =>
        updateTreeNode(previous, activeFolder, (node) => ({
          ...node,
          children: foldersToTreeNodes(
            mergeFoldersById(folders, incomingFolders),
          ),
          hasChildren: folders.length + incomingFolders.length > 0,
          isLoaded: true,
          isLoading: false,
        })),
      )
    } catch {
      setError('')
    } finally {
      setLoadingFolders(false)
      folderLoadLockRef.current = false
    }
  }

  const changeServerPage = async (
    targetPage: number,
    cursor?: string | null,
  ) => {
    if (!activeFolder || loadingPage) return

    const safePage = Math.max(
      1,
      Math.min(targetPage, filePage?.totalPages || targetPage),
    )
    const cachedCursor = cursorByFolderRef.current[activeFolder]?.[safePage]

    await loadFolderContent({
      cursor: cursor ?? cachedCursor ?? null,
      fileFilters: fileFiltersRef.current,
      fileSearch: fileSearchRef.current.trim() || undefined,
      folderFilters: folderFiltersRef.current,
      folderId: activeFolder,
      folderSearch: folderSearchRef.current.trim() || undefined,
      listAllFiles:
        viewMode === 'list' ||
        Boolean(fileSearchRef.current.trim() || folderSearchRef.current.trim()),
      page: safePage,
      pageOnly: true,
      pageSizeValue: pageSizeRef.current,
      syncTree: false,
    }).catch(() => undefined)
  }

  const changePageSize = (nextPageSize: number) => {
    if (!activeFolder || loadingPage) return

    pageSizeRef.current = nextPageSize
    setPageSize(nextPageSize)
    cursorByFolderRef.current[activeFolder] = { 1: null }

    void loadFolderContent({
      cursor: null,
      fileFilters: fileFiltersRef.current,
      fileSearch: fileSearchRef.current.trim() || undefined,
      folderFilters: folderFiltersRef.current,
      folderId: activeFolder,
      folderSearch: folderSearchRef.current.trim() || undefined,
      listAllFiles: viewMode === 'list',
      page: 1,
      pageOnly: true,
      pageSizeValue: nextPageSize,
      syncTree: false,
    }).catch(() => undefined)
  }

  const changeViewMode = (nextView: ExplorerView) => {
    isViewChangingRef.current = true
    if (nextView === 'list') {
      const rootNodeId = getRepositoryRootNodeId(activeFolder, tree)
      if (rootNodeId && rootNodeId !== activeFolder) {
        lastDeepFolderRef.current = activeFolder
        cursorByFolderRef.current[rootNodeId] = { 1: null }
        selectFolder(rootNodeId)
      }
    } else if (nextView === 'grid') {
      if (lastDeepFolderRef.current) {
        const rootNodeId = getRepositoryRootNodeId(
          lastDeepFolderRef.current,
          tree,
        )
        if (rootNodeId === activeFolder) {
          cursorByFolderRef.current[lastDeepFolderRef.current] = { 1: null }
          selectFolder(lastDeepFolderRef.current)
        }
        lastDeepFolderRef.current = null
      }
    }

    setViewModeState(nextView)
    setAppView('explorer')
  }

  switchToListForFiltersRef.current = () => {
    if (viewMode !== 'grid' || embedMode.isEmbed) return false
    const hasFilter = [fileFiltersRef.current, folderFiltersRef.current].some(
      (filters) =>
        Object.values(filters || {}).some((value) =>
          String(value ?? '').trim(),
        ),
    )
    if (!hasFilter) return false
    changeViewMode('list')
    return true
  }

  const openFile = (id: string) => {
    setSelectedFile(id)
    if (
      id.startsWith('staged-') ||
      files.some((f) => f.id === id && (f.isStaged || f.stageFileId))
    ) {
      setAppView('Upload')
      return
    }
    setAppView('details')
  }

  const openFileAction = (id: string, view: AppView) => {
    setSelectedFile(id)
    if (
      id.startsWith('staged-') ||
      files.some((f) => f.id === id && (f.isStaged || f.stageFileId))
    ) {
      setAppView('Upload')
      return
    }
    setAppView(view)
  }

  const goBackInExplorer = () => {
    if (breadcrumbs.length > 1) {
      const parent = breadcrumbs[breadcrumbs.length - 2]
      openFolder(parent.id)
      return
    }
    const root = tree.find((node) => !node.isStatic) || tree[0]
    if (root && root.id !== activeFolder) {
      openFolder(root.id)
    }
  }

  const currentTitle = useMemo(() => {
    if (breadcrumbs.length) return breadcrumbs[breadcrumbs.length - 1].label
    const node = findNodeById(tree, activeFolder)
    return node?.title || 'Folders'
  }, [breadcrumbs, tree, activeFolder])

  // Mirror loaded explorer data for Global Search local cache.
  useEffect(() => {
    setFolderExplorerSearchSnapshot({
      activeFolder,
      contextFilters: folderContextFilters || {},
      files,
      folders,
      repositoryId:
        selectedRepository?.id || getRepositoryIdFromFolder(activeFolder) || '',
      repositoryName: selectedRepository?.name || currentTitle || '',
      tree,
    })
  }, [
    activeFolder,
    currentTitle,
    files,
    folderContextFilters,
    folders,
    selectedRepository,
    tree,
  ])

  const canGoBackInExplorer = useMemo(() => {
    if (breadcrumbs.length > 1) return true
    const root = tree.find((node) => !node.isStatic) || tree[0]
    return Boolean(root && root.id !== activeFolder)
  }, [breadcrumbs, tree, activeFolder])

  /** True when files/folders on screen are the API results for the current search. */
  const searchResultsCurrent =
    Boolean(appliedSearch.fileSearch || appliedSearch.folderSearch) &&
    appliedSearch.fileSearch === fileSearch.trim() &&
    appliedSearch.folderSearch === folderSearch.trim()

  const folderHasMore = useMemo(
    () =>
      Boolean(folderPage?.hasMore) &&
      folders.length < Number(folderPage?.totalCount ?? 0),
    [folderPage, folders.length],
  )

  const repositoryNodes = useMemo(
    () => tree.filter((node) => !node.isStatic),
    [tree],
  )

  const refreshData = useCallback(async () => {
    if (!activeFolder || refreshing) return

    setRefreshing(true)
    setLoading(true)
    setError('')

    try {
      cursorByFolderRef.current[activeFolder] = { 1: null }
      folderLoadLockRef.current = false
      lastRequestedFolderPageRef.current[activeFolder] = 1

      // Data may have changed; don't restore a stale listing on search clear.
      if (fileSearchRef.current.trim() || folderSearchRef.current.trim()) {
        baseListingRef.current = null
      }

      await loadSelectedRepository(activeFolder, { force: true })

      await loadFolderContent({
        appendFolders: false,
        cursor: null,
        fileFilters: fileFiltersRef.current,
        fileSearch: fileSearchRef.current.trim() || undefined,
        folderFilters: folderFiltersRef.current,
        folderId: activeFolder,
        folderPageOnly: false,
        folderSearch: folderSearchRef.current.trim() || undefined,
        listAllFiles: viewMode === 'list',
        page: filePage?.page || 1,
        pageOnly: false,
        pageSizeValue: pageSizeRef.current,
        syncTree: viewMode === 'grid',
      })
    } catch {
      // error already handled inside loadFolderContent
    } finally {
      setRefreshing(false)
    }
  }, [activeFolder, refreshing, filePage?.page, viewMode])
  return {
    activeFolder,
    appView,
    beginFilterDefer,
    breadcrumbs,
    canGoBackInExplorer,
    changePageSize,
    changeServerPage,
    changeViewMode,
    commitFilterDefer,
    currentFolderGroupField,
    currentTitle,
    error,
    expandedIds,
    fileColumns,
    fileFilters,
    filePage,
    files,
    fileSearch,
    filterOptionsCache,
    folderContextFilters,
    folderFilterOptionSource,
    folderFilters,
    folderHasMore,
    folderPage,
    folders,
    folderSearch,
    goBackInExplorer,
    itemFilterFields,
    loading: loading || loadingTree,
    loadingFolders,
    loadingPage,
    loadMoreFolders,
    loadSelectedRepository,
    openFile,
    openFileAction,
    openFolder,
    openFolderFromBreadcrumb,
    pageSize,
    refreshData,
    refreshing,
    repositoryNodes,
    searchResultsCurrent,
    selectedFile,
    selectedRepository,
    selectFolder,
    toggleFolder,
    tree,
    treeLoadingId,
    viewMode,
    getRepositoryIdFromFolder,
    getSelectedFileRow,
    setAppView,
    setFileFilters,
    setFileSearch,
    setFolderFilters,
    setFolderSearch,
    setSelectedFile,
  }
}

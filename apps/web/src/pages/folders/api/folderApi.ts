import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import type { BreadcrumbItem } from '../components/Breadcrumbs'
import type {
  AiSummaryData,
  FileItem,
  FolderItem,
  MetadataSection,
  RepositoryFilePage,
  ShareData,
  TreeNode,
  WorkflowData,
} from '../types/folderTypes'
import {
  addRepositoryItemComment,
  authApiV6,
  type BrowseChildrenDto,
  type BrowseStructureDto,
  deleteRepositoryItem,
  deleteRepositoryItemRelatedSaved,
  getRepositoryItemAiSummary,
  getRepositoryItemComments,
  getRepositoryItemFacets,
  getRepositoryItemFilterFields,
  getRepositoryItemRelatedSaved,
  getRepositoryItems,
  getRepositoryItemShares,
  getRepositoryItemTimeline,
  getRepositoryItemWorkspace,
  getSharedWithMe,
  type PagedDto,
  type RelatedDocumentItem,
  type RelatedDocumentsResponse,
  type RelatedSavedLinkItem,
  type RepositoryDto,
  type RepositoryFieldDto,
  type RepositoryItemFacet,
  type RepositoryItemFilterField,
  type RepositoryShareResult,
  revokeRepositoryShare,
  saveRepositoryItemRelated,
  type SharedWithMeItem,
  shareFilter,
  shareRepositoryItem,
} from '../../../api/v6/folder/folder'
import { mapAiSummaryResponse } from '../utils/mapAiSummaryResponse'
import { splitFilterValues } from '../utils/multiFilterValues'

const getErrorMessage = (error: any): string => {
  if (!error) return 'Unknown error'
  if (typeof error === 'string') return error
  if (typeof error === 'object') {
    return (
      error.error ||
      error.message ||
      error.title ||
      error.detail ||
      JSON.stringify(error)
    )
  }
  return String(error)
}

export type { RepositoryItemFacet, RepositoryItemFilterField }

/** Folders at or below this count also show the files section beneath them. */
export const FOLDER_FILES_SECTION_MAX_FOLDERS = 10

export interface DynamicRepositoryColumn {
  key: string
  label: string
  dataType?: string
  fieldId?: string
  includeInFolderStructure?: boolean
  isMandatory?: boolean
  level?: number
}

export interface FolderContentRequest {
  append?: boolean
  cursor?: string | null
  /** UI filters for repository items Filters only */
  fileFilters?: Record<string, string>
  /** Search for repository items */
  fileSearch?: string
  /**
   * @deprecated Prefer folderFilters / fileFilters.
   * Kept as a fallback merged into both when specific props are omitted.
   */
  filters?: Record<string, string>
  /** UI filters for browse/children ParentFilters only */
  folderFilters?: Record<string, string>
  /** Search for browse/children */
  folderSearch?: string
  /** Grid tree sync: skip file fetch when only loading folder children */
  includeFiles?: boolean
  /** List view: load all repository files without folder filters */
  listAllFiles?: boolean
  page?: number
  pageSize?: number
  /** @deprecated Prefer folderSearch / fileSearch */
  search?: string
  sortBy?: string
  sortOrder?: 'asc' | 'desc' | string
}

const normalizeFilterKey = (key: string) =>
  String(key || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/** Prefer sqlColumnName (e.g. PONumber) as the Filters API key. */
const resolveApiFilterKey = (
  uiKey: string,
  fields: Array<{ name?: string; sqlColumnName?: string }> = [],
  fieldKeys: string[] = [],
): string => {
  const lookupKey = uiKey === '__status' ? 'status' : uiKey
  const normalizedLookup = normalizeFilterKey(lookupKey)

  for (const field of fields) {
    const sqlKey = String(field.sqlColumnName || '').trim()
    const nameKey = String(field.name || '').trim()
    const candidates = [sqlKey, nameKey].filter(Boolean)

    if (
      candidates.some(
        (candidate) => normalizeFilterKey(candidate) === normalizedLookup,
      )
    ) {
      return sqlKey || nameKey
    }
  }

  const matchedFieldKey = fieldKeys.find(
    (fieldKey) => normalizeFilterKey(fieldKey) === normalizedLookup,
  )
  if (matchedFieldKey) return matchedFieldKey

  if (lookupKey === 'status') return 'Status'

  // camelCase item keys (poNumber) → PascalCase API keys (PoNumber / PONumber-style)
  if (/^[a-z]/.test(lookupKey)) {
    return lookupKey.charAt(0).toUpperCase() + lookupKey.slice(1)
  }

  return lookupKey.replace(/\s+/g, '')
}

/** Map UI filter ids to API field names and drop empty values.
 * Multi-select values become a string array so the API can OR-match.
 */
export const buildApiFilters = (
  filters: Record<string, string> = {},
  fieldKeys: string[] = [],
  fields: Array<{ name?: string; sqlColumnName?: string }> = [],
): Record<string, string | string[]> => {
  const apiFilters: Record<string, string | string[]> = {}

  Object.entries(filters).forEach(([key, rawValue]) => {
    const parts = splitFilterValues(rawValue)
    if (!parts.length) return

    const apiKey = resolveApiFilterKey(key, fields, fieldKeys)
    if (!apiKey) return

    apiFilters[apiKey] = parts.length === 1 ? parts[0] : parts
  })

  return apiFilters
}

const mergeFilters = (
  ...groups: Array<Record<string, string | string[]> | undefined>
): Record<string, string | string[]> => {
  const merged: Record<string, string | string[]> = {}
  groups.forEach((group) => {
    Object.entries(group || {}).forEach(([key, value]) => {
      if (Array.isArray(value)) {
        const parts = value
          .map((part) => String(part ?? '').trim())
          .filter(Boolean)
        if (parts.length) merged[key] = parts.length === 1 ? parts[0] : parts
        return
      }

      const trimmed = String(value ?? '').trim()
      if (trimmed) merged[key] = trimmed
    })
  })
  return merged
}

const FOLDER_TABLE_FILTER_IDS = new Set([
  '__folderName',
  '__folderItems',
  '__folderModified',
])

/** Folder-table-only filters (Name, Items, Date Modified) must not hit the items API. */
export const getFileRelevantFolderFilters = (
  folderFilters: Record<string, string> = {},
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(folderFilters).filter(
      ([key, value]) =>
        !FOLDER_TABLE_FILTER_IDS.has(key) &&
        Boolean(String(value ?? '').trim()),
    ),
  )

export const mergeFileExplorerFilters = (
  folderFilters: Record<string, string> = {},
  fileFilters: Record<string, string> = {},
) => ({
  ...getFileRelevantFolderFilters(folderFilters),
  ...fileFilters,
})

const buildFileUiFilters = (
  request: FolderContentRequest,
  fieldKeys: string[],
  fields: Array<{ name?: string; sqlColumnName?: string }>,
) => {
  const fileRelevantFolderFilters = getFileRelevantFolderFilters(
    request.folderFilters,
  )
  const explicitFileFilters = request.fileFilters ?? {}
  const legacyFilters =
    !request.folderFilters && !request.fileFilters && request.filters
      ? request.filters
      : {}

  return buildApiFilters(
    {
      ...fileRelevantFolderFilters,
      ...explicitFileFilters,
      ...legacyFilters,
    },
    fieldKeys,
    fields,
  )
}

type BrowseFolderNode = {
  groupField: string
  groupValue: string
  isLeaf?: boolean
  kind: 'browse'
  label: string
  level: number
  parentFilters: Record<string, string>
  pathId: string
  pathLabel?: string
  repositoryId: string
  repositoryName: string
}
type BrowsePathFolderNode = {
  kind: 'browsePath'
  label: string
  pathId: string
  repositoryId: string
  repositoryName: string
}
type FolderNodePayload =
  | RepositoryFolderNode
  | BrowsePathFolderNode
  | BrowseFolderNode
  | StaticFolderNode
type RepositoryFolderNode = {
  kind: 'repository'
  label: string
  repositoryId: string
}
type StaticFolderNode = {
  kind: 'static'
  label: string
  staticId: 'recent'
}

const structureCache = new Map<string, BrowseStructureDto>()

const getBrowseFolderFieldCount = (structure?: BrowseStructureDto | null) =>
  structure?.folderFields?.length ?? 0

const isBrowseLeafNode = (
  payload: FolderNodePayload,
  structure?: BrowseStructureDto | null,
) => {
  if (payload.kind !== 'browse') return false

  const folderFieldCount = getBrowseFolderFieldCount(structure)
  const filterCount = Object.keys(payload.parentFilters || {}).length

  // Grid /items only at the deepest browse folder (all folder fields present).
  // Do not trust premature isLeaf flags from intermediate browse levels.
  if (folderFieldCount > 0) {
    return filterCount >= folderFieldCount
  }

  return Boolean(payload.isLeaf)
}

const nodePrefix = 'repo-node:'
const defaultPage = 1
const defaultGroupPageSize = 100
const defaultItemPageSize = DEFAULT_PAGE_SIZE

const throwIfCanceled = (result: { canceled?: boolean }) => {
  if (!result.canceled) return
  const cancelError = new Error('canceled')
  ;(cancelError as any).code = 'ERR_CANCELED'
  ;(cancelError as any).name = 'CanceledError'
  throw cancelError
}

export const encodeRepositoryNodeId = (payload: FolderNodePayload) => {
  const json = JSON.stringify(payload)
  const encoded =
    typeof window === 'undefined'
      ? Buffer.from(json, 'utf8').toString('base64')
      : window.btoa(unescape(encodeURIComponent(json)))
  return `${nodePrefix}${encoded}`
}

export const decodeRepositoryNodeId = (
  id: string,
): FolderNodePayload | null => {
  if (!id.startsWith(nodePrefix)) return null

  try {
    const raw = id.slice(nodePrefix.length)
    const json =
      typeof window === 'undefined'
        ? Buffer.from(raw, 'base64').toString('utf8')
        : decodeURIComponent(escape(window.atob(raw)))
    return JSON.parse(json) as FolderNodePayload
  } catch (error) {
    console.error('Invalid repository node id', error)
    return null
  }
}

/** Browse-path field values (Supplier, Document Type, etc.) for the active folder. */
export const getFolderContextFilters = (
  folderId: string,
): Record<string, string> => {
  const decoded = decodeRepositoryNodeId(folderId)
  if (!decoded || decoded.kind !== 'browse') return {}

  return Object.fromEntries(
    Object.entries(decoded.parentFilters).filter(
      ([, value]) => String(value ?? '').trim().length > 0,
    ),
  )
}

export const resolveCurrentFolderGroupField = (
  structure:
    | {
        folderFields?: Array<{
          level: number
          name: string
          sqlColumnName: string
        }>
      }
    | null
    | undefined,
  parentFilters: Record<string, string | string[]> = {},
  apiGroupField?: string,
) => {
  if (apiGroupField) return apiGroupField

  const folderFields = structure?.folderFields ?? []
  if (!folderFields.length) return ''

  const sorted = [...folderFields].sort(
    (left, right) => left.level - right.level,
  )
  const depth = Object.keys(parentFilters).length
  const field = sorted[depth]

  return field?.sqlColumnName || field?.name || ''
}

export const getPagedData = <T>(paged: any): T[] => {
  if (Array.isArray(paged)) return paged
  if (Array.isArray(paged?.data)) return paged.data
  if (Array.isArray(paged?.items)) return paged.items
  return []
}

export const toPage = (paged?: PagedDto<any> | null): RepositoryFilePage => {
  const totalCount = Number(paged?.totalCount ?? 0)
  const pageSize = Number(paged?.pageSize ?? defaultItemPageSize)
  const totalPagesFromApi = Number(paged?.totalPages ?? 0)

  return {
    hasMore: Boolean(paged?.hasMore),
    nextCursor: paged?.nextCursor ?? null,
    page: Math.max(1, Number(paged?.page ?? defaultPage)),
    pageSize,
    totalCount,
    totalPages: Math.max(
      1,
      totalPagesFromApi || Math.ceil(totalCount / pageSize),
    ),
  }
}

export const toFileColumns = (
  fields: RepositoryFieldDto[] = [],
): DynamicRepositoryColumn[] =>
  fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => field.sqlColumnName || field.name)
    .sort((a, b) => {
      const mandatoryDiff =
        Number(Boolean(b.field.isMandatory)) -
        Number(Boolean(a.field.isMandatory))
      if (mandatoryDiff !== 0) return mandatoryDiff
      return a.index - b.index
    })
    .map(({ field }) => ({
      dataType: field.dataType,
      fieldId: field.id,
      includeInFolderStructure: field.includeInFolderStructure,
      isMandatory: field.isMandatory,
      key: field.sqlColumnName || field.name,
      label: field.name || field.sqlColumnName,
      level: field.level,
    }))

const detailSectionIconMap: Record<string, string> = {
  aiAnalysis: 'bot',
  documentInfo: 'fileText',
  supplierDetails: 'building',
  systemInfo: 'settings',
}

const toWorkspaceDetail = (workspace: any): any => {
  const sections = Array.isArray(workspace?.DetailsRow)
    ? workspace.DetailsRow
    : []
  const lineItems = Array.isArray(workspace?.lineItems)
    ? workspace.lineItems
    : []

  return {
    alert: null,
    // Raw sections too: the folder's TABLE fields (sectionKey "tables") are drawn as tables,
    // and the metadata editor reads values by field key from here.
    DetailsRow: sections,
    documentId: String(workspace?.id ?? ''),
    fileName: String(
      workspace?.fileName ?? workspace?.name ?? 'Untitled document',
    ),
    fileType: String(workspace?.fileType ?? 'pdf').toUpperCase(),
    fileUrl: workspace?.fileUrl || '',
    infoCards: sections
      .filter(
        (section: any) =>
          section?.sectionKey !== 'tables' &&
          Array.isArray(section?.fields) &&
          section.fields.length > 0,
      )
      .map((section: any, index: number) => ({
        iconKey: detailSectionIconMap[String(section.sectionKey)] || 'fileText',
        id: String(section.sectionKey || `section-${index}`),
        rows: section.fields
          .filter(
            (field: any) =>
              field &&
              field.value !== null &&
              field.value !== undefined &&
              field.value !== '',
          )
          .map((field: any) => ({
            label: String(field.label || field.key || '-'),
            value: String(field.value),
          })),
        title: String(
          section.title || section.sectionKey || `Section ${index + 1}`,
        ),
      }))
      .filter((card: any) => card.rows.length > 0),
    lineItems,
    tabs: { comments: [], relatedDocs: [], timeline: [] },
  }
}

export const toFileItem = (
  row: Record<string, any>,
  index: number,
): FileItem => {
  const id = String(
    row.id ??
      row.Id ??
      row.itemId ??
      row.ItemId ??
      row.documentId ??
      row.DocumentId ??
      row.fileId ??
      row.FileId ??
      `file-${index}`,
  )

  return {
    id,
    ...(row as any),
  } as FileItem
}

const getRepositoryBrowseStructure = async (repositoryId: string) => {
  if (structureCache.has(repositoryId)) {
    return structureCache.get(repositoryId)!
  }

  const result = await authApiV6.getRepositoryBrowseStructure(repositoryId)
  throwIfCanceled(result)
  if (result.error) throw new Error(getErrorMessage(result.error))

  const structure = (result.data || {
    browsePaths: [],
    folderFields: [],
  }) as BrowseStructureDto

  structureCache.set(repositoryId, structure)
  return structure
}

export const resolveFolderDisplayIcon = (
  title: string,
  iconKey?: string,
  level = 0,
) => {
  const normalizedTitle = (title || '').trim().toLowerCase()

  if (normalizedTitle === 'by supplier') return 'building'
  if (normalizedTitle === 'by document type') return 'fileText'
  if (normalizedTitle === 'email attachments') return 'mail'

  if (level >= 2) return 'folder'

  return iconKey || 'folder'
}

const toBrowsePathItem = (args: {
  label: string
  pathId: string
  repositoryId: string
  repositoryName: string
}): FolderItem => ({
  hasChildren: true,
  iconKey: resolveFolderDisplayIcon(args.label),
  id: encodeRepositoryNodeId({
    kind: 'browsePath',
    label: args.label,
    pathId: args.pathId,
    repositoryId: args.repositoryId,
    repositoryName: args.repositoryName,
  }),
  itemsText: '-',
  modifiedText: '-',
  sizeText: '-',
  title: args.label,
})

const buildFieldIconMap = (fields: Array<Record<string, any>> = []) => {
  const map = new Map<string, string>()

  fields.forEach((field) => {
    if (!field.includeInFolderStructure || !field.iconKey) return

    if (field.sqlColumnName) {
      map.set(String(field.sqlColumnName), String(field.iconKey))
    }

    if (field.name) {
      map.set(String(field.name), String(field.iconKey))
    }
  })

  return map
}

const toFolderItem = (args: {
  dateModified?: string | null
  groupField: string
  groupValue: string
  hasChildren?: boolean
  iconKey?: string
  isLeaf?: boolean
  itemCount?: number
  level: number
  parentFilters: Record<string, string>
  pathId: string
  pathLabel?: string
  repositoryId: string
  repositoryName: string
}): FolderItem => {
  const nextFilters = {
    ...args.parentFilters,
    [args.groupField]: args.groupValue,
  }

  return {
    hasChildren: args.hasChildren ?? true,
    iconKey: args.iconKey || 'folder',
    id: encodeRepositoryNodeId({
      groupField: args.groupField,
      groupValue: args.groupValue,
      isLeaf: args.isLeaf,
      kind: 'browse',
      label: args.groupValue,
      level: args.level,
      parentFilters: nextFilters,
      pathId: args.pathId,
      pathLabel: args.pathLabel,
      repositoryId: args.repositoryId,
      repositoryName: args.repositoryName,
    }),
    itemsText: `${args.itemCount ?? 0} items`,
    modifiedText: args.dateModified || '-',
    sizeText: '-',
    title: args.groupValue,
  }
}

const repositoryByIdCache = new Map<string, RepositoryDto>()
const repositoryByIdInflight = new Map<string, Promise<RepositoryDto>>()

const fetchRepositoryById = async (
  repositoryId: string,
  options?: { force?: boolean },
): Promise<RepositoryDto> => {
  const force = Boolean(options?.force)

  if (force) {
    invalidateRepositoryByIdCache(repositoryId)
  } else {
    const cached = repositoryByIdCache.get(repositoryId)
    if (cached) return cached

    const inflight = repositoryByIdInflight.get(repositoryId)
    if (inflight) return inflight
  }

  const request = (async () => {
    const result = await authApiV6.getRepositoryById(repositoryId)
    throwIfCanceled(result)
    if (result.error) throw new Error(getErrorMessage(result.error))
    const repository = result.data as RepositoryDto
    repositoryByIdCache.set(repositoryId, repository)
    return repository
  })().finally(() => {
    repositoryByIdInflight.delete(repositoryId)
  })

  repositoryByIdInflight.set(repositoryId, request)

  return request
}

const invalidateRepositoryByIdCache = (repositoryId?: string) => {
  if (!repositoryId) {
    repositoryByIdCache.clear()
    repositoryByIdInflight.clear()
    return
  }
  repositoryByIdCache.delete(repositoryId)
  repositoryByIdInflight.delete(repositoryId)
}

const getRepositoryFields = async (
  repositoryId: string,
  fallback?: RepositoryDto,
) => {
  if (fallback?.fields?.length) return fallback.fields
  const repository = await fetchRepositoryById(repositoryId)
  return repository.fields ?? []
}

const buildBreadcrumbs = (payload: FolderNodePayload): BreadcrumbItem[] => {
  if (payload.kind === 'static')
    return [{ id: encodeRepositoryNodeId(payload), label: payload.label }]

  if (payload.kind === 'repository') {
    return [{ id: encodeRepositoryNodeId(payload), label: payload.label }]
  }

  if (payload.kind === 'browsePath') {
    return [
      {
        id: encodeRepositoryNodeId({
          kind: 'repository',
          label: payload.repositoryName,
          repositoryId: payload.repositoryId,
        }),
        label: payload.repositoryName,
      },
      {
        id: encodeRepositoryNodeId(payload),
        label: payload.label,
      },
    ]
  }

  const crumbs: BreadcrumbItem[] = [
    {
      id: encodeRepositoryNodeId({
        kind: 'repository',
        label: payload.repositoryName,
        repositoryId: payload.repositoryId,
      }),
      label: payload.repositoryName,
    },
  ]

  if (payload.pathLabel) {
    crumbs.push({
      id: encodeRepositoryNodeId({
        kind: 'browsePath',
        label: payload.pathLabel,
        pathId: payload.pathId,
        repositoryId: payload.repositoryId,
        repositoryName: payload.repositoryName,
      }),
      label: payload.pathLabel,
    })
  }

  Object.entries(payload.parentFilters).forEach(
    ([field, value], index, entries) => {
      const filters = Object.fromEntries(entries.slice(0, index + 1))
      crumbs.push({
        id: encodeRepositoryNodeId({
          groupField: field,
          groupValue: value,
          isLeaf: index === entries.length - 1 ? payload.isLeaf : false,
          kind: 'browse',
          label: value,
          level: index + 1,
          parentFilters: filters,
          pathId: payload.pathId,
          pathLabel: payload.pathLabel,
          repositoryId: payload.repositoryId,
          repositoryName: payload.repositoryName,
        }),
        label: value,
      })
    },
  )

  return crumbs
}

const normalizeChildren = (
  response: BrowseChildrenDto,
  payload: FolderNodePayload,
  folderFieldCount = 0,
  fieldIconMap: Map<string, string> = new Map(),
) => {
  const repositoryId =
    payload.kind === 'repository'
      ? payload.repositoryId
      : payload.kind === 'browse' || payload.kind === 'browsePath'
        ? payload.repositoryId
        : ''
  const repositoryName =
    payload.kind === 'repository'
      ? payload.label
      : payload.kind === 'browse'
        ? payload.repositoryName
        : payload.kind === 'browsePath'
          ? payload.repositoryName
          : ''
  const currentFilters = payload.kind === 'browse' ? payload.parentFilters : {}
  const pathId =
    response.pathId ||
    (payload.kind === 'browse'
      ? payload.pathId
      : payload.kind === 'browsePath'
        ? payload.pathId
        : 'default')
  const pathLabel =
    payload.kind === 'browse'
      ? payload.pathLabel
      : payload.kind === 'browsePath'
        ? payload.label
        : undefined
  const groups = getPagedData<any>(response.groups)
  const groupField = response.groupField || response.groupFieldName || 'Folder'
  const childIsLeaf = response.isLeafLevel === true

  return groups.map((group) => {
    const nextFilters = {
      ...currentFilters,
      [groupField]: String(group.name),
    }
    const isLeaf =
      childIsLeaf ||
      (folderFieldCount > 0 &&
        Object.keys(nextFilters).length >= folderFieldCount)

    return toFolderItem({
      dateModified: group.dateModified,
      groupField,
      groupValue: String(group.name),
      hasChildren: !isLeaf,
      // The last browse stage is still a folder (it holds the files)
      iconKey: fieldIconMap.get(groupField) || 'folder',
      isLeaf,
      itemCount: group.itemCount,
      level: response.level ?? Object.keys(currentFilters).length + 1,
      parentFilters: currentFilters,
      pathId,
      pathLabel,
      repositoryId,
      repositoryName,
    })
  })
}

const getDecodedRepositoryInfo = (payload: FolderNodePayload) => {
  if (payload.kind === 'repository')
    return {
      filters: {} as Record<string, string>,
      pathId: '',
      repositoryId: payload.repositoryId,
      repositoryName: payload.label,
    }
  if (payload.kind === 'browsePath')
    return {
      filters: {} as Record<string, string>,
      pathId: payload.pathId,
      repositoryId: payload.repositoryId,
      repositoryName: payload.repositoryName,
    }
  if (payload.kind === 'browse')
    return {
      filters: payload.parentFilters,
      pathId: payload.pathId || 'default',
      repositoryId: payload.repositoryId,
      repositoryName: payload.repositoryName,
    }
  return {
    filters: {} as Record<string, string>,
    pathId: 'default',
    repositoryId: '',
    repositoryName: '',
  }
}

export const foldersToTreeNodes = (folders: FolderItem[]): TreeNode[] =>
  folders.map((folder) => {
    const isLeaf = folder.hasChildren === false
    return {
      children: isLeaf ? undefined : [],
      hasChildren: !isLeaf,
      iconKey: folder.iconKey || 'folder',
      id: folder.id,
      isLoaded: false,
      title: folder.title,
    }
  })

export const folderApi = {
  async addDocumentComment(
    repositoryId: string,
    itemId: string,
    payload: { body: string },
  ): Promise<any> {
    const result = await addRepositoryItemComment({
      body: payload.body,
      itemId,
      repositoryId,
    })

    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data
  },

  async deleteRepositoryItem(params: {
    itemId: string
    repositoryId: string
  }): Promise<{ data: boolean; error: string }> {
    return deleteRepositoryItem(params.repositoryId, params.itemId)
  },

  invalidateRepositoryCache(repositoryId?: string) {
    invalidateRepositoryByIdCache(repositoryId)
  },

  async inviteToShare(payload: {
    addToUserList?: boolean
    email: string
    expiresAtUtc?: string
    itemId: string
    message?: string
    permission: string
    repositoryId: string
  }): Promise<RepositoryShareResult> {
    const action = payload.permission === 'Can Edit' ? 1 : 0
    const result = await shareRepositoryItem({
      action,
      addToUserList: payload.addToUserList,
      email: payload.email.trim(),
      expiresAtUtc: payload.expiresAtUtc,
      itemId: payload.itemId,
      message: payload.message,
      repositoryId: payload.repositoryId,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data || {}
  },

  async removeRelatedDocument(
    repositoryId: string,
    itemId: string,
    related: { relatedItemId: string; relatedRepositoryId: string },
  ): Promise<void> {
    const result = await deleteRepositoryItemRelatedSaved({
      itemId,
      relatedItemId: related.relatedItemId,
      relatedRepositoryId: related.relatedRepositoryId,
      repositoryId,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
  },

  async revokeShare(shareId: string): Promise<void> {
    const result = await revokeRepositoryShare({ shareId })
    if (result.error) throw new Error(getErrorMessage(result.error))
  },

  async saveRelatedDocuments(
    repositoryId: string,
    itemId: string,
    items: RelatedSavedLinkItem[],
  ): Promise<RelatedDocumentsResponse> {
    const result = await saveRepositoryItemRelated({
      itemId,
      items,
      repositoryId,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return (
      result.data || {
        data: [],
        match: {},
        matchFields: [],
        page: 1,
        pageSize: items.length || 50,
        totalCount: 0,
      }
    )
  },

  async shareFilter(params: {
    action?: number
    email: string
    filters: Record<string, string>
    message?: string
    repositoryId: string
  }): Promise<{ data?: RepositoryShareResult | null; error?: any }> {
    const response = await shareFilter({
      ...params,
      action: params.action as any,
    })
    return response
  },

  async getAiSummary(
    repositoryId: string,
    itemId: string,
    options?: { force?: boolean; language?: string },
  ): Promise<AiSummaryData> {
    if (!repositoryId || !itemId) {
      throw new Error('Repository and item are required for AI summary.')
    }

    const result = await getRepositoryItemAiSummary({
      force: options?.force,
      itemId,
      language: options?.language,
      repositoryId,
    })

    if ((result as any).cancelled) {
      throw new Error('Cancelled')
    }

    if (result.error || !result.data) {
      throw new Error(
        getErrorMessage(result.error) || 'Failed to load AI summary.',
      )
    }

    return mapAiSummaryResponse({
      creditConsumed: result.data.creditConsumed,
      documentId: itemId,
      output: result.data.output,
    })
  },

  async getDocumentComments(
    repositoryId: string,
    itemId: string,
    request: { page?: number; pageSize?: number } = {},
  ): Promise<any> {
    const result = await getRepositoryItemComments({
      itemId,
      page: request.page ?? 1,
      pageSize: request.pageSize ?? 50,
      repositoryId,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return (
      result.data || {
        comments: [],
        page: request.page ?? 1,
        pageSize: request.pageSize ?? 50,
        totalCount: 0,
      }
    )
  },

  async getDocumentDetail(
    repositoryId: string,
    itemId: string,
    options?: { shareToken?: string; tenantId?: string },
  ): Promise<any> {
    const result = await getRepositoryItemWorkspace({
      itemId,
      repositoryId,
      shareToken: options?.shareToken,
      tenantId: options?.tenantId,
    })
    if (result.error) {
      const err = result.error
      const message =
        typeof err === 'string'
          ? err
          : err && typeof err === 'object'
            ? String(
                (err as { error?: string; message?: string; title?: string })
                  .error ||
                  (err as { message?: string }).message ||
                  (err as { title?: string }).title ||
                  'Unable to load document details',
              )
            : 'Unable to load document details'
      throw new Error(message)
    }
    return toWorkspaceDetail(result.data)
  },

  async getDocumentTimeline(
    repositoryId: string,
    itemId: string,
  ): Promise<any> {
    const result = await getRepositoryItemTimeline({ itemId, repositoryId })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data || { events: [], totalCount: 0 }
  },

  async getFolderChildren(
    folderId: string,
    request: {
      filters?: Record<string, string>
      folderFilters?: Record<string, string>
      folderSearch?: string
      page?: number
      pageSize?: number
      search?: string
    } = {},
  ): Promise<{
    folderPage: RepositoryFilePage
    folders: FolderItem[]
  }> {
    const decoded = decodeRepositoryNodeId(folderId)

    if (!decoded || decoded.kind === 'static') {
      return { folderPage: toPage(null), folders: [] }
    }

    const { filters, pathId, repositoryId } = getDecodedRepositoryInfo(decoded)

    if (decoded.kind === 'repository') {
      const structure = await getRepositoryBrowseStructure(repositoryId)
      const folders = (structure.browsePaths || []).map((browsePath) =>
        toBrowsePathItem({
          label: browsePath.label,
          pathId: browsePath.id,
          repositoryId,
          repositoryName: decoded.label,
        }),
      )

      return {
        folderPage: {
          hasMore: false,
          nextCursor: null,
          page: 1,
          pageSize: folders.length || defaultGroupPageSize,
          totalCount: folders.length,
          totalPages: 1,
        },
        folders,
      }
    }

    const structure = await getRepositoryBrowseStructure(repositoryId)
    const repositoryFields = await getRepositoryFields(repositoryId)
    const fieldIconMap = buildFieldIconMap(repositoryFields)
    const fieldKeys = repositoryFields
      .map((field) => field.sqlColumnName || field.name)
      .filter(Boolean) as string[]
    const parentFilters = mergeFilters(
      filters,
      buildApiFilters(
        request.folderFilters ?? request.filters,
        fieldKeys,
        repositoryFields,
      ),
    )

    if (isBrowseLeafNode(decoded, structure)) {
      return { folderPage: toPage(null), folders: [] }
    }

    const childrenResult = await authApiV6.getRepositoryBrowseChildren({
      id: repositoryId,
      page: request.page ?? defaultPage,
      pageSize: request.pageSize ?? defaultGroupPageSize,
      parentFilters,
      pathId,
      search: (request.folderSearch ?? request.search)?.trim() || undefined,
    } as any)

    if ((childrenResult as any).canceled) {
      const cancelError = new Error('canceled')
      ;(cancelError as any).code = 'ERR_CANCELED'
      ;(cancelError as any).name = 'CanceledError'
      throw cancelError
    }

    if (childrenResult.error)
      throw new Error(getErrorMessage(childrenResult.error))

    const folders = normalizeChildren(
      childrenResult.data,
      decoded,
      getBrowseFolderFieldCount(structure),
      fieldIconMap,
    )
    const folderPage = toPage(childrenResult.data?.groups)

    return {
      folderPage: {
        ...folderPage,
        hasMore: (request.page ?? folderPage.page) < folderPage.totalPages,
        page: request.page ?? folderPage.page,
        pageSize: request.pageSize ?? folderPage.pageSize,
      },
      folders,
    }
  },

  async getFolderContent(
    folderId: string,
    request: FolderContentRequest = {},
  ): Promise<{
    breadcrumbs: BreadcrumbItem[]
    currentFolderGroupField: string
    fileColumns: DynamicRepositoryColumn[]
    filePage: RepositoryFilePage
    files: FileItem[]
    folderPage: RepositoryFilePage
    folders: FolderItem[]
  }> {
    const decoded = decodeRepositoryNodeId(folderId)

    if (!decoded) {
      return {
        breadcrumbs: [{ id: folderId, label: 'Repository' }],
        currentFolderGroupField: '',
        fileColumns: [],
        filePage: toPage(null),
        files: [],
        folderPage: toPage(null),
        folders: [],
      }
    }

    if (decoded.kind === 'static') {
      return {
        breadcrumbs: buildBreadcrumbs(decoded),
        currentFolderGroupField: '',
        fileColumns: [],
        filePage: toPage(null),
        files: [],
        folderPage: toPage(null),
        folders: [],
      }
    }

    const repository = await fetchRepositoryById(decoded.repositoryId)
    const fields = await getRepositoryFields(decoded.repositoryId, repository)
    const fieldIconMap = buildFieldIconMap(fields)
    const structure =
      decoded.kind === 'repository' ||
      decoded.kind === 'browsePath' ||
      decoded.kind === 'browse'
        ? await getRepositoryBrowseStructure(
            decoded.kind === 'repository'
              ? decoded.repositoryId
              : decoded.repositoryId,
          )
        : null
    const { filters, pathId, repositoryId } = getDecodedRepositoryInfo(decoded)
    const fieldKeys = fields
      .map((field) => field.sqlColumnName || field.name)
      .filter(Boolean) as string[]

    const folderUiFilters = buildApiFilters(
      request.folderFilters ??
        (request.fileFilters ? {} : request.filters) ??
        {},
      fieldKeys,
      fields,
    )
    const fileUiFilters = buildFileUiFilters(request, fieldKeys, fields)
    const folderParentFilters = mergeFilters(filters, folderUiFilters)
    const fileItemFilters = mergeFilters(filters, fileUiFilters)
    const folderSearchText =
      (request.folderSearch ?? request.search)?.trim() || undefined
    const fileSearchText =
      (request.fileSearch ?? request.search)?.trim() || undefined
    const hasSearch = Boolean(fileSearchText || folderSearchText)
    const effectiveSearchText = fileSearchText || folderSearchText

    const fetchRepositoryFiles = async (
      itemFilters: Record<string, string | string[]>,
      searchText?: string,
    ) => {
      const itemResult = await getRepositoryItems({
        cursor: request.cursor ?? null,
        filters: itemFilters,
        id: repositoryId,
        page: request.page ?? defaultPage,
        pageSize: request.pageSize ?? defaultItemPageSize,
        search: searchText,
        skipTotal: false,
        sortBy: request.sortBy || 'id',
        sortOrder: request.sortOrder || 'desc',
      })

      if (itemResult.error) throw new Error(getErrorMessage(itemResult.error))

      const rawFiles = getPagedData<Record<string, any>>(itemResult.data)
      return {
        filePage: toPage(itemResult.data),
        files: rawFiles.map(toFileItem),
      }
    }

    const includeFiles = request.includeFiles !== false
    const listAllFiles = request.listAllFiles === true

    let folders: FolderItem[] = []
    let folderPage = toPage(null)
    let files: FileItem[] = []
    let filePageResult = toPage(null)
    let currentFolderGroupField = resolveCurrentFolderGroupField(
      structure,
      filters,
    )

    const shouldFetchFiles =
      hasSearch ||
      listAllFiles ||
      isBrowseLeafNode(decoded, structure) ||
      (includeFiles &&
        decoded.kind === 'browse' &&
        Object.keys(filters).length > 0)

    if (shouldFetchFiles) {
      const fileResult = await fetchRepositoryFiles(
        fileItemFilters,
        effectiveSearchText,
      )
      files = fileResult.files
      filePageResult = fileResult.filePage
    }

    if (decoded.kind === 'repository') {
      const allBrowsePaths = (structure?.browsePaths || []).map((browsePath) =>
        toBrowsePathItem({
          label: browsePath.label,
          pathId: browsePath.id,
          repositoryId,
          repositoryName: decoded.label,
        }),
      )
      const searchLower = (effectiveSearchText || '').toLowerCase()
      folders = searchLower
        ? allBrowsePaths.filter((item) =>
            item.title.toLowerCase().includes(searchLower),
          )
        : allBrowsePaths
      folderPage = {
        hasMore: false,
        nextCursor: null,
        page: 1,
        pageSize: folders.length || defaultGroupPageSize,
        totalCount: folders.length,
        totalPages: 1,
      }
    } else if (isBrowseLeafNode(decoded, structure)) {
      folders = []
      folderPage = toPage(null)
    } else {
      const childrenResult = await authApiV6.getRepositoryBrowseChildren({
        id: repositoryId,
        page: defaultPage,
        pageSize: defaultGroupPageSize,
        parentFilters: folderParentFilters,
        pathId,
        search: effectiveSearchText,
      } as any)

      if ((childrenResult as any).canceled) {
        const cancelError = new Error('canceled')
        ;(cancelError as any).code = 'ERR_CANCELED'
        ;(cancelError as any).name = 'CanceledError'
        throw cancelError
      }

      if (childrenResult.error)
        throw new Error(getErrorMessage(childrenResult.error))
      currentFolderGroupField = resolveCurrentFolderGroupField(
        structure,
        folderParentFilters,
        childrenResult.data?.groupField || childrenResult.data?.groupFieldName,
      )
      folders = normalizeChildren(
        childrenResult.data,
        decoded,
        getBrowseFolderFieldCount(structure),
        fieldIconMap,
      )
      folderPage = toPage(childrenResult.data?.groups)
    }

    // Few sub-folders (repository root, top-level browse path): also list
    // this scope's files below them, paged like any file listing.
    const folderTotal = Math.max(folderPage.totalCount || 0, folders.length)
    if (
      !shouldFetchFiles &&
      includeFiles &&
      folderTotal <= FOLDER_FILES_SECTION_MAX_FOLDERS
    ) {
      const fileResult = await fetchRepositoryFiles(
        fileItemFilters,
        effectiveSearchText,
      )
      files = fileResult.files
      filePageResult = fileResult.filePage
    }

    return {
      breadcrumbs: buildBreadcrumbs(decoded),
      currentFolderGroupField,
      fileColumns: toFileColumns(fields),
      filePage: filePageResult,
      files,
      folderPage,
      folders,
    }
  },

  async getItemFacets(
    repositoryId: string,
    fieldName: string,
    options?: {
      limit?: number
      scopeFilters?: Record<string, string | string[]>
    },
  ): Promise<RepositoryItemFacet[]> {
    const result = await getRepositoryItemFacets({
      fieldName,
      limit: options?.limit,
      repositoryId,
      scopeFilters: options?.scopeFilters,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data || []
  },
  async getItemFilterFields(
    repositoryId: string,
  ): Promise<RepositoryItemFilterField[]> {
    const result = await getRepositoryItemFilterFields(repositoryId)
    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data?.fields || []
  },

  async getMetadataSections(): Promise<MetadataSection[]> {
    return []
  },

  async getRelatedDocuments(
    repositoryId: string,
    itemId: string,
    request: { page?: number; pageSize?: number } = {},
  ): Promise<RelatedDocumentsResponse> {
    const result = await getRepositoryItemRelatedSaved({
      itemId,
      page: request.page ?? 1,
      pageSize: request.pageSize ?? 50,
      repositoryId,
    })
    if (result.error) throw new Error(getErrorMessage(result.error))
    return (
      result.data || {
        data: [],
        match: {},
        matchFields: [],
        page: request.page ?? 1,
        pageSize: request.pageSize ?? 50,
        totalCount: 0,
      }
    )
  },

  async getRepositoryFullData(
    repositoryId: string,
    options?: { force?: boolean },
  ): Promise<RepositoryDto> {
    return fetchRepositoryById(repositoryId, options)
  },

  async getShareData(options?: {
    itemId?: string
    localShares?: ShareData['sharedWith']
    repositoryId?: string
  }): Promise<ShareData> {
    const itemId = String(options?.itemId || '').trim()
    const repositoryId = String(options?.repositoryId || '').trim()
    const localShares = options?.localShares || []

    const mapShare = (
      share: SharedWithMeItem,
    ): ShareData['sharedWith'][number] => {
      const email = String(
        share.recipientEmail || (share as { email?: string }).email || '',
      ).trim()
      const name = email.split('@')[0] || email || 'Guest'
      const initials =
        name
          .split(/[\s._-]+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((part) => part[0]?.toUpperCase() || '')
          .join('') || '?'
      const dateRaw = share.sharedAtUtc || share.expiresAtUtc
      const date = dateRaw
        ? (() => {
            const parsed = new Date(dateRaw)
            if (Number.isNaN(parsed.getTime())) return ''
            const months = [
              'jan',
              'feb',
              'mar',
              'apr',
              'may',
              'jun',
              'jul',
              'aug',
              'sep',
              'oct',
              'nov',
              'dec',
            ] as const
            return `${parsed.getDate()}-${months[parsed.getMonth()]}-${parsed.getFullYear()}`
          })()
        : ''
      let shareUrl = String(share.shareUrl || '').trim()
      if (!shareUrl && share.shareToken) {
        const emailParam = encodeURIComponent(email)
        shareUrl = `${globalThis.location?.origin || ''}/sign-in?shareToken=${encodeURIComponent(share.shareToken)}${emailParam ? `&email=${emailParam}` : ''}&isNew=true`
      }
      return {
        date,
        email: email || 'Unknown',
        initials,
        name,
        permission:
          share.permission || (share.action === 1 ? 'Can Edit' : 'Can View'),
        shareId: share.shareId,
        shareUrl: shareUrl || undefined,
      }
    }

    let remoteShares: ShareData['sharedWith'] = []
    let link = ''

    if (itemId && repositoryId) {
      const result = await getRepositoryItemShares({ itemId, repositoryId })
      if (!result.error && Array.isArray(result.data)) {
        remoteShares = result.data.map(mapShare)
        const withLink = remoteShares.find((share) => share.shareUrl)
        if (withLink?.shareUrl) {
          link = withLink.shareUrl
        }
      }
    }

    const byKey = new Map<string, ShareData['sharedWith'][number]>()
    ;[...remoteShares, ...localShares].forEach((person) => {
      const key = person.shareId || person.email.toLowerCase()
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, person)
        return
      }
      byKey.set(key, {
        ...existing,
        ...person,
        shareUrl: person.shareUrl || existing.shareUrl,
      })
    })

    return {
      documentId: itemId,
      invitePermissions: ['Can View', 'Can Edit'],
      link,
      permissions: [],
      sharedWith: Array.from(byKey.values()),
    }
  },
  async getSharedWithMeItems(): Promise<SharedWithMeItem[]> {
    const result = await getSharedWithMe()
    if (result.error) throw new Error(getErrorMessage(result.error))
    return result.data || []
  },

  async getTree(): Promise<TreeNode[]> {
    const result = await authApiV6.getRepositorys()
    if (result.error) throw new Error(getErrorMessage(result.error))

    const repositories = (
      Array.isArray(result.data) ? result.data : []
    ) as RepositoryDto[]
    const repositoryNodes: TreeNode[] = repositories.map((repository) => ({
      children: [],
      createdAtUtc: repository.createdAtUtc,
      createdBy: repository.createdBy,
      createdByName: repository.createdByName,
      description: repository.description,
      fileCount: repository.fileCount,
      hasChildren: true,
      iconKey: 'folder',
      id: encodeRepositoryNodeId({
        kind: 'repository',
        label: repository.name,
        repositoryId: repository.id,
      }),
      isLoaded: false,
      itemsTableName: repository.itemsTableName,
      modifiedBy: repository.modifiedBy,
      modifiedByName: repository.modifiedByName,
      storageProviderId: repository.storageProviderId,
      title: repository.name,
    }))

    return [
      ...repositoryNodes,
      {
        hasChildren: false,
        iconKey: 'clock',
        id: encodeRepositoryNodeId({
          kind: 'static',
          label: 'Recent',
          staticId: 'recent',
        }),
        isLoaded: true,
        isStatic: true,
        title: 'Recent',
      },
      // {
      //   hasChildren: false,
      //   iconKey: 'sparkles',
      //   id: encodeRepositoryNodeId({
      //     kind: 'static',
      //     label: 'Favorites',
      //     staticId: 'favorites',
      //   }),
      //   isLoaded: true,
      //   isStatic: true,
      //   title: 'Favorites',
      // },
    ]
  },

  async getWorkflowData(): Promise<WorkflowData> {
    return {
      approvers: [],
      document: {} as any,
      documentId: '',
      priorities: ['Low', 'Medium', 'High'],
      templates: [],
    }
  },
}

export default folderApi

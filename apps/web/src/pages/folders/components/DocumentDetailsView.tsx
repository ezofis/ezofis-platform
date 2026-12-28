import { plural } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  Loader2,
  PenLine,
  ScanText,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { axiosV6 } from '@/api/axios'
import fileApi from '@/api/file/file'
import {
  getRepositoryById,
  persistEditedDocumentToRepository,
  type RepositoryFieldDto,
  updateRepositoryItemMetadata,
  type UploadArchiveResponse,
} from '@/api/v6/folder/folder'
import {
  collectSignRequestFields,
  createSignRequest,
  getSignRequest,
  getSignRequestInviteFile,
  listItemSignRequests,
  listPendingSignRequestsForMe,
  type SignRequestFieldDto,
  type SignRequestInvitePreview,
  submitInviteSignRequest,
  submitSignRequest,
} from '@/api/v6/folder/signRequest'
import {
  getItemFilePreviewSource,
  probeRemoteFile,
} from '@/api/v6/uploadAndIndex'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import {
  buildRedactedFileBlob,
  collectMentionedFieldValues,
  collectRedactValues,
  fieldKeysMatch,
  normalizeFieldKey,
  selectedFieldsIncludeOrg,
} from '@/components/common/document-preview/pii'
import { SkeletonDocumentDetails } from '@/components/common/skeletons'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import { getSearchHitTitle } from '@/layouts/app/components/topbar/components/globalSearchApi'
import {
  formatBytes,
  LARGE_UPLOAD_THRESHOLD_BYTES,
  ONLINE_EDIT_MAX_BYTES,
} from '@/lib/largeUpload/constants'
import { getFileIcon } from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import RelatedDocumentsFinder from '@/pages/requests/components/request/components/sections/overview/RelatedDocumentsFinder'
import Request from '@/pages/requests/components/request/Request'
import useInlineRequestOverview from '@/pages/requests/hooks/useInlineRequestOverview'
import requestStore from '@/pages/requests/stores/useRequestStore'
import cn from '@/utils/cn'

const getMilestoneIcon = (milestone?: string) => {
  switch (String(milestone || '').toLowerCase()) {
    case 'start':
      return 'play'
    case 'approved':
      return 'checkCircle'
    case 'forwarded':
      return 'arrowRight'
    case 'pending':
      return 'clock'
    case 'completed':
      return 'check'
    default:
      return 'circle'
  }
}
import { getPiiRedactionLabels } from '@/api/v6/folder/pii'
import Buttons from '@/components/base/button/Button'
import authUserStore from '@/stores/authUserStore'
import {
  formatUtcToLocalDate,
  formatUtcToLocalDateTime,
  parseUtcDate,
} from '@/utils/utcDate'
import type { VersionSibling } from '../hooks/useVersionFamily'
import {
  type DynamicRepositoryColumn,
  folderApi,
  toFileColumns,
} from '../api/folderApi'
import {
  getRawValue,
  normalizeDateForInput,
  normalizeType,
  toBooleanValue,
  toTextValue,
  useEditMetadataForm,
} from '../hooks/useEditMetadataForm'
import { useTicketFormRows } from '../hooks/useTicketFormRows'
import {
  type DocumentPreviewKind,
  getFileExtension,
  resolveDocumentPreviewKind,
  resolvePreviewMimeType,
  sniffBlobMimeType,
} from '../utils/documentDetailsUtils'
import {
  getFieldDisplayValue,
  getFieldSearchVariantStrings,
} from '../utils/fieldPdfSearch'
import {
  emptyFolderPiiSettings,
  type FolderPiiSettings,
  resolveFolderPiiSettings,
} from '../utils/folderPiiSettings'
import { metadataKeysMatch } from '../utils/metadataKeyMatch'
import { resolveShareContext } from '../utils/shareContextStorage'
import {
  loadSignRequestFields,
  saveSignRequestFields,
} from '../utils/signRequestFieldsStorage'
import CollaboraEditor from './CollaboraEditor'
import {
  type DocumentSigningActionRef,
  DocumentSigningPage,
  type DocumentSigningState,
  type SavedSignature,
} from './DocumentSigningPage'
import DynamicTableColumnCell from './DynamicTableColumnCell'
import FolderSharePopover from './FolderSharePopover'
import { DynamicIcon } from './icons'
import { InlineMetadataEditPanel } from './InlineMetadataEditPanel'
import { Button, Card, PrimaryButton, StatusPill } from './Ui'
import { VersionHistoryCard } from './versions/VersionHistoryCard'
const EMPTY_SIGNATURE_FIELDS: SignRequestFieldDto[] = []

type CommentItem = {
  actorName?: string
  author?: string
  authorEmail?: string
  authorName?: string
  authorUserId?: string
  body?: string
  comment?: string
  createdAtUtc?: string
  date?: string
  id?: string
  message?: string
  text?: string
}
type DetailCard = {
  iconKey: string
  id: string
  rows: Array<{
    color?: string
    id?: string
    label: string
    /** Table fields: rows shown in the table popup (as in the folder list). */
    table?: Array<Record<string, string>>
    value: string
  }>
  title: string
}
type DetailField = { key?: string; label?: string; value?: any }

type DetailSection = {
  fields?: DetailField[] | null
  sectionKey?: string
  title?: string
}

type RelatedDoc = {
  createdAtUtc?: string | null
  documentType?: string | null
  fileName: string
  fileSize?: number | null
  fileType?: string | null
  id: string
  matchCount?: number
  matchedFields?: string[]
  matchScore?: number
  relatedItemId?: string
  relatedRepositoryId?: string
  repositoryId: string
  repositoryName?: string | null
  supplier?: string | null
}

const toRelatedDoc = (
  row: {
    createdAtUtc?: string | null
    documentType?: string | null
    fileName?: string | null
    fileSize?: number | null
    fileType?: string | null
    id?: string
    matchCount?: number
    matchedFields?: string[]
    matchScore?: number
    relatedItemId?: string
    relatedRepositoryId?: string
    repositoryId?: string
    repositoryName?: string | null
    supplier?: string | null
  },
  untitled: string,
): RelatedDoc | null => {
  const relatedItemId = String(row?.relatedItemId || row?.id || '').trim()
  const relatedRepositoryId = String(
    row?.relatedRepositoryId || row?.repositoryId || '',
  ).trim()
  if (!relatedItemId || !relatedRepositoryId) return null
  return {
    createdAtUtc: row.createdAtUtc,
    documentType: row.documentType,
    fileName: String(row.fileName || untitled),
    fileSize: row.fileSize,
    fileType: row.fileType,
    id: relatedItemId,
    matchCount: row.matchCount,
    matchedFields: Array.isArray(row.matchedFields) ? row.matchedFields : [],
    matchScore: row.matchScore,
    relatedItemId,
    relatedRepositoryId,
    repositoryId: relatedRepositoryId,
    repositoryName: row.repositoryName,
    supplier: row.supplier,
  }
}

type TimelineEvent = {
  actorName?: string
  actorType?: string
  createdAtUtc?: string
  description?: string | null
  eventType?: string
  id?: string
  isDerived?: boolean
  title: string
}

type WorkspaceDocumentDetail = {
  alert?: { badge: string; subtitle: string; title: string } | null
  DetailsRow?: DetailSection[] | null
  documentId?: string
  fileName: string
  fileType: string
  fileUrl?: string
  infoCards?: DetailCard[]
  lineItems?: Array<Record<string, any>> | null
}

const sectionIconMap: Record<string, string> = {
  aiAnalysis: 'bot',
  documentInfo: 'fileText',
  supplierDetails: 'fileText',
  systemInfo: 'clock',
}

const eventIconMap: Record<string, string> = {
  ai: 'bot',
  comment: 'messageSquare',
  system: 'fileText',
  user: 'clock',
  workflow: 'check',
}

const toDisplayValue = (value: any) => {
  if (value === null || value === undefined || value === '') return '-'
  return String(value)
}

const formatDateTime = (value?: string) => {
  if (!value) return ''
  return formatUtcToLocalDateTime(value, value)
}

const formatDateOnly = (value?: string) => {
  if (!value) return ''
  return formatUtcToLocalDate(value, '')
}

const formatTimeOnly = (value?: string) => {
  if (!value) return ''
  const d = parseUtcDate(value)
  if (!d) return ''
  return d.toLocaleTimeString([], {
    hour: '2-digit',
    hour12: true,
    minute: '2-digit',
  })
}

const formatRelatedFileSize = (bytes?: number | null) => {
  if (bytes == null || Number.isNaN(Number(bytes)) || Number(bytes) <= 0) {
    return ''
  }
  const size = Number(bytes)
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

const PRIMARY_HIGHLIGHT_COLOR = 'var(--primary-9)'

const formatLineItemHeader = (key: string) =>
  String(key || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase()) || '-'

const lineItemStickyClass = (index: number, kind: 'th' | 'td') => {
  const baseBg = kind === 'th' ? 'bg-surface-primary' : 'bg-surface-primary'
  if (index === 0) {
    return `sticky left-0 z-20 min-w-[88px] max-w-[120px] ${baseBg}`
  }
  if (index === 1) {
    return `sticky left-[88px] z-20 min-w-[140px] max-w-[220px] ${baseBg}`
  }
  return 'min-w-[120px]'
}

/** API section holding the folder's TABLE fields (value = rows as a JSON array). */
const TABLES_SECTION_KEY = 'tables'

type TableFieldView = {
  columns: string[]
  key: string
  label: string
  rows: Array<Record<string, unknown>>
}

/** Rows of a TABLE field value: a JSON array of row objects, or `{ data: [...] }`. */
const parseTableRows = (value: unknown): Array<Record<string, unknown>> => {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return []
    }
  }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { data?: unknown })?.data)
      ? (parsed as { data: unknown[] }).data
      : []
  return list.filter(
    (row): row is Record<string, unknown> =>
      Boolean(row) && typeof row === 'object' && !Array.isArray(row),
  )
}

const buildTableFields = (
  data: null | WorkspaceDocumentDetail,
): TableFieldView[] => {
  const sections = Array.isArray(data?.DetailsRow) ? data.DetailsRow : []
  const section = sections.find((s) => s.sectionKey === TABLES_SECTION_KEY)
  return (section?.fields || [])
    .map((field) => {
      const rows = parseTableRows(field?.value)
      const columns = Array.from(
        new Set(rows.flatMap((row) => Object.keys(row))),
      )
      return {
        columns,
        key: String(field?.key || field?.label || ''),
        label: String(field?.label || field?.key || ''),
        rows,
      }
    })
    .filter((table) => table.rows.length > 0 && table.columns.length > 0)
}

// "Form Details" goes above "System Info"; without a System Info card it is last.
const withFormCard = (
  cards: DetailCard[],
  formCard: DetailCard,
): DetailCard[] => {
  if (!formCard.rows.length) return cards
  const systemIndex = cards.findIndex(
    (card) =>
      card.id === 'systemInfo' ||
      String(card.title).trim().toLowerCase() === 'system info',
  )
  if (systemIndex === -1) return [...cards, formCard]
  return [...cards.slice(0, systemIndex), formCard, ...cards.slice(systemIndex)]
}

const buildInfoCards = (
  data: WorkspaceDocumentDetail | null,
  t: ReturnType<typeof useLingui>['t'],
): DetailCard[] => {
  if (!data) return []
  if (Array.isArray(data.infoCards) && data.infoCards.length > 0)
    return data.infoCards

  const sections = Array.isArray(data.DetailsRow) ? data.DetailsRow : []

  return sections
    .filter(
      (section) =>
        section.sectionKey !== TABLES_SECTION_KEY &&
        Array.isArray(section.fields) &&
        section.fields.length > 0,
    )
    .map((section, index) => ({
      iconKey: sectionIconMap[section.sectionKey || ''] || 'fileText',
      id: section.sectionKey || `section-${index}`,
      rows: (section.fields || [])
        .filter(
          (field) =>
            field &&
            field.value !== null &&
            field.value !== undefined &&
            field.value !== '',
        )
        .map((field) => ({
          label:
            String(field.label || field.key || '')
              .trim()
              .toLowerCase() === 'status'
              ? t`Current Stage`
              : field.label || field.key || '-',
          value: toDisplayValue(field.value),
        })),
      title: section.title || section.sectionKey || t`Section ${index + 1}`,
    }))
    .filter((card) => card.rows.length > 0)
}

const isMissingDocumentError = (message: string) => {
  const text = message.trim().toLowerCase()
  return (
    text === 'not found' ||
    text.includes('not found') ||
    text.includes('does not exist') ||
    text.includes('404')
  )
}

const toUiErrorMessage = (value: unknown, fallback: string) => {
  if (value == null || value === '') return fallback
  if (typeof value === 'string') return value.trim() || fallback
  if (value instanceof Error) return value.message || fallback
  if (typeof value === 'object') {
    const record = value as {
      detail?: unknown
      error?: unknown
      message?: unknown
      title?: unknown
    }
    for (const key of ['error', 'message', 'title', 'detail'] as const) {
      const part = record[key]
      if (typeof part === 'string' && part.trim()) return part.trim()
    }
  }
  return fallback
}

export function DocumentDetailsView({
  autoOpenMetadataEdit = false,
  autoOpenShare = false,
  compactActions = false,
  fileName = '',
  forceSigning = false,
  id,
  invitePreview = null,
  inviteToken = '',
  metadataRow,
  permissions,
  repositoryId,
  signatureFields: initialSignatureFieldsProp,
  signRequestId: initialSignRequestId = '',
  versionSiblings,
  // onEdit,
  onAiSummary,
  onBack,
  onCompareVersions,
  onDecline,
  onDocumentSaved,
  onMetadataEditOpened,
  onMetadataSaved,
  onOpenRelatedDocument,
  onShareOpened,
  onSigningComplete,
  onWorkflow,
}: {
  /** Open in inline metadata edit mode once loaded (list Edit Metadata action). */
  autoOpenMetadataEdit?: boolean
  /** Open the Canva-style share popover on mount (list Share action). */
  autoOpenShare?: boolean
  /** Hide AI/Share/Workflow when opened from invite. */
  compactActions?: boolean
  /** Name from search or the folder list, used when the file no longer exists. */
  fileName?: string
  /** Open directly in assigned-field signing mode (invite / pending). */
  forceSigning?: boolean
  id: string
  /** Invite preview metadata — used when workspace API is not available. */
  invitePreview?: SignRequestInvitePreview | null
  inviteToken?: string
  /** Raw list row for this file (sqlColumnName keys) to prefill metadata edit. */
  metadataRow?: Record<string, any>
  permissions?: {
    checkIn?: boolean
    checkOut?: boolean
    delete?: boolean
    download?: boolean
    editDocument?: boolean
    editMetadata?: boolean
    piiRedaction?: boolean
    print?: boolean
    sendForSignature?: boolean
    upload?: boolean
    view?: boolean
  }
  repositoryId: string
  signatureFields?: SignRequestFieldDto[]
  signRequestId?: string
  /** Files in the open folder; Version History matches names among them only when the API has no version data. */
  versionSiblings?: VersionSibling[]
  onAiSummary?: () => void
  /** Leave the details view. Omit when there is nowhere to go back to. */
  onBack?: () => void
  /** Compare two versions of this file (earlier first). Omit to hide Version History. */
  onCompareVersions?: (payload: { leftId: string; rightId: string }) => void
  onDecline?: (reason: string) => Promise<void> | void
  /** The edited file was saved (usually as a new version); lets the caller refresh its listing. */
  onDocumentSaved?: () => void
  onEdit?: () => void
  /** The auto-opened metadata edit mode was entered. */
  onMetadataEditOpened?: () => void
  /** Metadata was saved inline; lets the caller refresh its listing. */
  onMetadataSaved?: () => void
  /** Open a related file in details (use that row's repositoryId + id). */
  onOpenRelatedDocument?: (payload: {
    id: string
    repositoryId: string
  }) => void
  onShareOpened?: () => void
  /** Signature was actually submitted (not just the signing UI closed). */
  onSigningComplete?: () => void
  onWorkflow?: () => void
}) {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const initialSignatureFields =
    initialSignatureFieldsProp ?? EMPTY_SIGNATURE_FIELDS
  const initialFieldsKey = useMemo(
    () =>
      JSON.stringify(
        (initialSignatureFields || []).map((field) => ({
          e: field.signerEmail,
          h: field.height,
          p: field.pageNumber,
          w: field.width,
          x: field.x,
          y: field.y,
        })),
      ),
    [initialSignatureFields],
  )
  const [data, setData] = useState<WorkspaceDocumentDetail | null>(null)
  const [ticketData, setTicketData] = useState<any>(null)
  // Open ticket rows when the file is in several workflows; null = the default (first row open).
  const [openTicketIds, setOpenTicketIds] = useState<null | string[]>(null)
  // Every workflow this file is in (the ticket API's `tickets`); ticketData is the one shown.
  const [ticketList, setTicketList] = useState<
    {
      assigneeEmail?: null | string
      createdAtUtc?: null | string
      createdBy?: null | string
      referenceNumber?: null | string
      ticketStatus?: null | string
      workflowId?: null | string
      workflowInstanceId: string
      workflowName?: null | string
    }[]
  >([])
  // A ticket's request opens in place over this document (no URL / tab change); Back
  // or an action (Submit, Approve…) closes it and shows this document again.
  // Not offered when this document is itself shown inside an open request, which
  // the shared request store would otherwise replace.
  const [insideOpenRequest] = useState(
    () => requestStore.getState().isRequestOpen,
  )
  const reloadTicket = useCallback(async () => {
    if (!repositoryId || !id) return
    try {
      const res = await axiosV6({
        method: 'GET',
        url: `/repositories/${repositoryId}/items/${id}/ticket`,
      })
      if (!res?.data?.hasTicket) return
      const list = Array.isArray(res.data.tickets) ? res.data.tickets : []
      setTicketList(list)
      setTicketData(
        (current: null | { workflowInstanceId?: string }) =>
          list.find(
            (item: { workflowInstanceId: string }) =>
              item.workflowInstanceId === current?.workflowInstanceId,
          ) || res.data.ticket,
      )
    } catch {
      // Keep what is shown; the next open of the document reloads it.
    }
  }, [id, repositoryId])
  const ticketRequest = useInlineRequestOverview({
    onClosedByAction: () => void reloadTicket(),
    onError: () =>
      showToast({
        message: t`Couldn't open this request. Try again.`,
        variant: 'error',
      }),
  })
  const openTicketRequest = (ticket: {
    workflowId?: null | string
    workflowInstanceId: string
  }) => {
    if (!ticket.workflowId) return
    void ticketRequest.open({
      instanceId: String(ticket.workflowInstanceId),
      workflowId: String(ticket.workflowId),
    })
  }
  const hasTicketForm = Boolean(
    ticketData?.workflowId && ticketData?.workflowInstanceId,
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<'timeline' | 'comments' | 'relatedDocs'>(
    'timeline',
  )
  const [fileLoadFailed, setFileLoadFailed] = useState(false)

  const [timeline, setTimeline] = useState<TimelineEvent[]>([])
  const [timelineLoading, setTimelineLoading] = useState(false)
  const [timelineLoaded, setTimelineLoaded] = useState(false)

  const [comments, setComments] = useState<CommentItem[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsTotal, setCommentsTotal] = useState(0)
  const [commentsPage, setCommentsPage] = useState(1)
  const [commentsHasMore, setCommentsHasMore] = useState(true)
  const [commentsLoadingMore, setCommentsLoadingMore] = useState(false)
  const [commentText, setCommentText] = useState('')
  const [savingComment, setSavingComment] = useState(false)
  const commentsEndRef = useRef<HTMLDivElement | null>(null)
  const commentsContainerRef = useRef<HTMLDivElement | null>(null)
  const commentsRequestIdRef = useRef(0)
  const relatedDocsRequestIdRef = useRef(0)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewMimeType, setPreviewMimeType] = useState<string | null>(null)
  const [previewKind, setPreviewKind] = useState<DocumentPreviewKind | null>(
    null,
  )
  const [isPreviewLoading, setIsPreviewLoading] = useState(false)
  const previewUrlRef = useRef<string | null>(null)
  const previewRequestIdRef = useRef(0)
  const previewBlobRef = useRef<Blob | null>(null)
  /** Auth headers when a large PDF is streamed page by page instead of downloaded. */
  const [previewHeaders, setPreviewHeaders] = useState<
    Record<string, string> | undefined
  >(undefined)
  const [isEditingDoc, setIsEditingDoc] = useState(false)
  /** Size of a streamed large PDF: it has no full copy in the browser until Edit asks for one. */
  const [streamedFileSize, setStreamedFileSize] = useState<null | number>(null)
  const [isLoadingForEdit, setIsLoadingForEdit] = useState(false)
  /** Bump after a successful sign so the details viewer reloads the signed file. */
  const [previewRefreshKey, setPreviewRefreshKey] = useState(0)
  /** Bump to reload document details and metadata from the backend. */
  const [detailsRefreshKey, setDetailsRefreshKey] = useState(0)
  const [isDownloading, setIsDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const [isSigning, setIsSigning] = useState(Boolean(forceSigning))
  const [confirmExitSigningOpen, setConfirmExitSigningOpen] = useState(false)
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>([])
  const [activeSignRequestId, setActiveSignRequestId] = useState(
    String(initialSignRequestId || ''),
  )
  const [activeInviteToken] = useState(String(inviteToken || ''))
  // Opened from a share link: only the file — no Back, AI Summary or other
  // file actions; Sign Document stays when the link was sent for signing.
  const isGuestShare = useIsGuestShare()
  const guestShareContext = resolveShareContext(
    authUserStore((state) => state.shareContext),
  )
  const guestShareCanSign =
    isGuestShare &&
    (guestShareContext?.permission === 'Sign' ||
      Number(guestShareContext?.action) === 2)
  const [showDeclineForm, setShowDeclineForm] = useState(false)
  const [declineReason, setDeclineReason] = useState('')
  const [isDeclining, setIsDeclining] = useState(false)
  // Signing UI is for invite / forced sign flows only.
  // "Send for Signature" permission gates creating sign requests via Share.
  const canSign = Boolean(forceSigning || activeInviteToken)
  const canDownload = permissions ? permissions.download === true : true
  const canPrint = permissions ? permissions.print === true : true
  const canEditDocument = permissions ? permissions.editDocument === true : true
  const canSendForSignature = permissions
    ? permissions.sendForSignature === true
    : true
  const canEditMetadata =
    !inviteToken && (permissions ? permissions.editMetadata === true : true)
  const [isEditingMetadata, setIsEditingMetadata] = useState(false)
  /** Values snapshot the metadata form is prefilled from while editing. */
  const [metadataEditSource, setMetadataEditSource] = useState<Record<
    string,
    any
  > | null>(null)
  const [metadataSaveError, setMetadataSaveError] = useState('')
  const [metadataInvalidKeys, setMetadataInvalidKeys] = useState<string[]>([])
  /** Values saved here, so a re-edit doesn't prefill a stale list row. */
  const [savedMetadataValues, setSavedMetadataValues] = useState<
    Record<string, string>
  >({})
  const [assignedFields, setAssignedFields] = useState<SignRequestFieldDto[]>(
    () => initialSignatureFields,
  )
  const [restrictToFields, setRestrictToFields] = useState(
    Boolean(forceSigning && initialSignatureFields.length > 0),
  )
  const [signPickerKey, setSignPickerKey] = useState(0)
  const [sharedEmails, setSharedEmails] = useState<string[]>([])
  const [sharedRoles, setSharedRoles] = useState<Record<string, string>>({})
  const documentSurfaceRef = useRef<HTMLDivElement | null>(null)
  const signTriggerRef = useRef<HTMLButtonElement | null>(null)
  const signingActionRef = useRef<DocumentSigningActionRef | null>(null)
  const [signingState, setSigningState] = useState<DocumentSigningState>({
    canSave: false,
    hasPlacements: false,
    isSaving: false,
    workspaceMode: 'create',
  })
  const signingResolvedForRef = useRef('')
  const [relatedDocs, setRelatedDocs] = useState<RelatedDoc[]>([])
  const [relatedDocsLoading, setRelatedDocsLoading] = useState(false)
  const [relatedDocsTotal, setRelatedDocsTotal] = useState(0)
  const [removingRelatedKey, setRemovingRelatedKey] = useState<string | null>(
    null,
  )

  const applyRelatedDocs = useCallback(
    (response: {
      data?: Array<Parameters<typeof toRelatedDoc>[0]>
      totalCount?: number
    }) => {
      const rows = Array.isArray(response?.data) ? response.data : []
      const mapped = rows
        .map((row) => toRelatedDoc(row, t`Untitled`))
        .filter((row): row is RelatedDoc => Boolean(row))
      setRelatedDocs(mapped)
      setRelatedDocsTotal(Number(response?.totalCount || mapped.length || 0))
    },
    [t],
  )

  const loadRelatedDocs = useCallback(
    async (options?: { silent?: boolean }) => {
      if (inviteToken || !repositoryId || !id) return
      const requestId = ++relatedDocsRequestIdRef.current
      if (!options?.silent) setRelatedDocsLoading(true)
      try {
        const response = await folderApi.getRelatedDocuments(repositoryId, id, {
          page: 1,
          pageSize: 50,
        })
        if (requestId !== relatedDocsRequestIdRef.current) return
        applyRelatedDocs(response)
      } catch {
        // Keep existing related docs if the refresh fails.
      } finally {
        if (requestId === relatedDocsRequestIdRef.current && !options?.silent) {
          setRelatedDocsLoading(false)
        }
      }
    },
    [applyRelatedDocs, id, inviteToken, repositoryId],
  )

  const loadComments = useCallback(
    async (options?: { silent?: boolean }) => {
      if (inviteToken || !repositoryId || !id) return
      const requestId = ++commentsRequestIdRef.current
      if (!options?.silent) setCommentsLoading(true)
      try {
        const response = await folderApi.getDocumentComments(repositoryId, id, {
          page: 1,
          pageSize: 50,
        })
        if (requestId !== commentsRequestIdRef.current) return
        const fetchedComments = Array.isArray(response?.comments)
          ? [...response.comments].reverse()
          : []
        setComments(fetchedComments)
        setCommentsTotal(
          Number(response?.totalCount || fetchedComments.length || 0),
        )
        setCommentsPage(1)
        setCommentsHasMore(fetchedComments.length === 50)
        if (!options?.silent) {
          window.setTimeout(() => {
            commentsEndRef.current?.scrollIntoView({ behavior: 'auto' })
          }, 100)
        }
      } catch {
        // Keep existing comments if the refresh fails.
      } finally {
        if (requestId === commentsRequestIdRef.current && !options?.silent) {
          setCommentsLoading(false)
        }
      }
    },
    [id, inviteToken, repositoryId],
  )

  const removeRelatedDoc = useCallback(
    async (item: RelatedDoc) => {
      const openRepoId = String(repositoryId || '').trim()
      const openItemId = String(id || '').trim()
      const relatedRepositoryId = String(
        item.relatedRepositoryId || item.repositoryId || '',
      ).trim()
      const relatedItemId = String(item.relatedItemId || item.id || '').trim()
      if (
        !openRepoId ||
        !openItemId ||
        !relatedRepositoryId ||
        !relatedItemId
      ) {
        showToast({
          message: t`This related document cannot be removed.`,
          variant: 'error',
        })
        return
      }

      const key = `${relatedRepositoryId}:${relatedItemId}`
      setRemovingRelatedKey(key)
      try {
        await folderApi.removeRelatedDocument(openRepoId, openItemId, {
          relatedItemId,
          relatedRepositoryId,
        })
        setRelatedDocs((prev) =>
          prev.filter(
            (doc) =>
              `${doc.relatedRepositoryId || doc.repositoryId}:${doc.relatedItemId || doc.id}` !==
              key,
          ),
        )
        setRelatedDocsTotal((prev) => Math.max(0, prev - 1))
        showToast({
          message: t`Removed from related`,
          variant: 'success',
        })
      } catch (exception) {
        showToast({
          message: toUiErrorMessage(
            exception instanceof Error ? exception.message : exception,
            t`Unable to remove related document`,
          ),
          variant: 'error',
        })
      } finally {
        setRemovingRelatedKey(null)
      }
    },
    [id, repositoryId, t],
  )
  const { session } = authUserStore.getState()
  const currentUserEmail = String(session?.email || '')
    .trim()
    .toLowerCase()
  const signerName =
    [session?.firstName, session?.lastName].filter(Boolean).join(' ').trim() ||
    session?.name ||
    ''

  const [folderPiiSettings, setFolderPiiSettings] = useState<FolderPiiSettings>(
    emptyFolderPiiSettings,
  )
  const [piiRepositoryFields, setPiiRepositoryFields] = useState<
    RepositoryFieldDto[]
  >([])
  /** Repository id whose fields finished loading (success or failure). */
  const [repositoryFieldsLoadedFor, setRepositoryFieldsLoadedFor] = useState('')
  /** Extra sensitive labels (e.g. "Opening Balance"); values next to / under them are masked. */
  const [piiRedactLabels, setPiiRedactLabels] = useState<string[]>([])
  useEffect(() => {
    let cancelled = false
    setPiiRedactLabels([])
    if (!repositoryId) return
    void getPiiRedactionLabels(repositoryId).then((labels) => {
      if (!cancelled) setPiiRedactLabels(labels)
    })
    return () => {
      cancelled = true
    }
  }, [repositoryId])
  useEffect(() => {
    let cancelled = false
    const loadFolderPii = async () => {
      if (!repositoryId) {
        setFolderPiiSettings(emptyFolderPiiSettings())
        setPiiRepositoryFields([])
        return
      }
      setRepositoryFieldsLoadedFor('')
      try {
        const response = await getRepositoryById(repositoryId)
        if (cancelled) return
        const details =
          response.data && typeof response.data === 'object'
            ? (response.data as Record<string, unknown>)
            : null
        setFolderPiiSettings(resolveFolderPiiSettings(repositoryId, details))
        setPiiRepositoryFields(
          Array.isArray(details?.fields)
            ? (details.fields as RepositoryFieldDto[])
            : [],
        )
      } catch {
        if (!cancelled) {
          setFolderPiiSettings(resolveFolderPiiSettings(repositoryId, null))
          setPiiRepositoryFields([])
        }
      } finally {
        if (!cancelled) setRepositoryFieldsLoadedFor(repositoryId)
      }
    }
    void loadFolderPii()
    return () => {
      cancelled = true
    }
  }, [repositoryId])

  // Metadata edit form fields come from the repository field configuration
  // (raw fields carry optionsJson for dropdowns).
  const metadataColumns = useMemo<DynamicRepositoryColumn[]>(
    () =>
      toFileColumns(piiRepositoryFields).map((column) => ({
        ...(piiRepositoryFields.find((field) => field.id === column.fieldId) ??
          {}),
        ...column,
      })),
    [piiRepositoryFields],
  )

  const metadataForm = useEditMetadataForm(
    metadataColumns,
    metadataEditSource ?? undefined,
  )

  useEffect(() => {
    setIsEditingMetadata(false)
    setMetadataEditSource(null)
    setMetadataSaveError('')
    setMetadataInvalidKeys([])
    setSavedMetadataValues({})
  }, [id, repositoryId])

  const toFormValue = (column: DynamicRepositoryColumn, raw: any) => {
    const fieldType = normalizeType(column.dataType)
    if (fieldType === 'date' || fieldType === 'datetime') {
      return normalizeDateForInput(raw)
    }
    if (
      fieldType === 'boolean' ||
      fieldType === 'bool' ||
      fieldType === 'checkbox'
    ) {
      return String(toBooleanValue(raw))
    }
    return toTextValue(raw)
  }

  const startMetadataEdit = () => {
    const labelValues = extractMetadataFromDetail(data)
    const source: Record<string, any> = {}

    // Prefer values saved here, then the raw list row, then the details panel.
    for (const column of metadataColumns) {
      const saved = savedMetadataValues[column.key]
      const rowValue = getRawValue(metadataRow, column.key)
      if (saved !== undefined) {
        source[column.key] = saved
      } else if (
        rowValue !== '' &&
        rowValue !== null &&
        rowValue !== undefined
      ) {
        source[column.key] = rowValue
      } else {
        const match = Object.entries(labelValues).find(
          ([label]) =>
            metadataKeysMatch(label, column.label) ||
            metadataKeysMatch(label, column.key),
        )
        if (match) source[column.key] = match[1]
      }
    }

    setMetadataEditSource(source)
    setMetadataSaveError('')
    setMetadataInvalidKeys([])
    setIsEditingMetadata(true)
  }

  // List "Edit Metadata" action: enter edit mode once details + fields load.
  useEffect(() => {
    if (!autoOpenMetadataEdit) return
    if (!canEditMetadata) {
      onMetadataEditOpened?.()
      return
    }
    if (isEditingMetadata || loading || !data) return
    if (repositoryFieldsLoadedFor !== repositoryId) return
    startMetadataEdit()
    onMetadataEditOpened?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenMetadataEdit, data, loading, repositoryFieldsLoadedFor])

  const cancelMetadataEdit = () => {
    if (metadataForm.saving) return
    setIsEditingMetadata(false)
    setMetadataEditSource(null)
    setMetadataSaveError('')
    setMetadataInvalidKeys([])
  }

  const saveMetadata = async (values: Record<string, any>) => {
    const missing = metadataColumns.filter(
      (column) =>
        column.isMandatory && String(values[column.key] ?? '').trim() === '',
    )
    if (missing.length) {
      const names = missing
        .map((column) => column.label || column.key)
        .join(', ')
      setMetadataInvalidKeys(missing.map((column) => column.key))
      setMetadataSaveError(t`Please fill the mandatory fields: ${names}`)
      return
    }
    setMetadataInvalidKeys([])

    // Send only the fields the user changed.
    const changed: Record<string, string> = {}
    for (const column of metadataColumns) {
      const next = String(values[column.key] ?? '')
      const initial = toFormValue(
        column,
        getRawValue(metadataEditSource ?? undefined, column.key),
      )
      if (next !== initial) changed[column.key] = next
    }

    if (!Object.keys(changed).length) {
      cancelMetadataEdit()
      return
    }

    setMetadataSaveError('')
    const { data: saved, error: saveError } =
      await updateRepositoryItemMetadata({
        itemId: id,
        metadata: changed,
        repositoryId,
      })

    if (saveError) {
      const message = toUiErrorMessage(saveError, t`Failed to update metadata`)
      setMetadataSaveError(message)
      showToast({ message, variant: 'error' })
      return
    }

    // Reload details in place so the preview stays mounted.
    try {
      const latest = await folderApi.getDocumentDetail(repositoryId, id)
      setData(latest as WorkspaceDocumentDetail)
    } catch {
      // Saved successfully; keep current details if the reload fails.
    }

    setSavedMetadataValues((previous) => ({ ...previous, ...changed }))
    setIsEditingMetadata(false)
    setMetadataEditSource(null)
    // The edit is a new Timeline entry — reload it.
    setTimelineLoaded(false)
    showToast({
      message:
        saved && saved.changes?.length === 0
          ? t`No changes to save.`
          : t`Metadata updated successfully.`,
      variant: 'success',
    })
    onMetadataSaved?.()
  }

  const folderPiiEnabled = folderPiiSettings.enabled
  // Folder security `piiRedaction` grants the original file. Everyone else sees the redacted preview.
  const canViewOriginalFile = permissions?.piiRedaction === true
  // Side-panel metadata values: masked for everyone without the grant, whatever the file type.
  const maskPiiMetadata = folderPiiEnabled && !canViewOriginalFile
  // Files are redacted by the API (PDF, scans, images, Word, Excel, CSV, text); the viewer
  // never masks them itself. Types the API cannot redact are refused to restricted users.
  const enablePiiRedaction = false
  const piiLevel = folderPiiSettings.level
  // low = selected values only; medium = + regex; high = + NER
  const usePiiNer = enablePiiRedaction && piiLevel === 'high'
  const piiKnownOnly = enablePiiRedaction && piiLevel === 'low'

  useEffect(() => {
    setSavedSignatures([])
    setActiveSignRequestId(String(initialSignRequestId || ''))
    if (initialSignatureFields.length > 0) {
      setAssignedFields(initialSignatureFields)
      setRestrictToFields(Boolean(forceSigning))
    }
    if (forceSigning) setIsSigning(true)
    signingResolvedForRef.current = ''
  }, [repositoryId, id, forceSigning, initialSignRequestId, initialFieldsKey])

  useEffect(() => {
    let mounted = true
    const resolveKey = `${repositoryId}:${id}:${currentUserEmail}:${forceSigning ? 1 : 0}`
    if (signingResolvedForRef.current === resolveKey) return

    const resolveAssignedSigning = async () => {
      if (!repositoryId || !id) return

      const localFields = loadSignRequestFields({
        itemId: id,
        repositoryId,
        signRequestId: initialSignRequestId || undefined,
      })

      let fields = [
        ...(initialSignatureFields.length ? initialSignatureFields : []),
        ...localFields,
      ]
      let requestId = String(initialSignRequestId || '').trim()

      const itemRequests = await listItemSignRequests({
        itemId: id,
        repositoryId,
      })
      if (!mounted) return

      const activeRequests = (itemRequests.data || []).filter((request) => {
        const status = String(request.status || '').toUpperCase()
        return !status.includes('CANCEL') && !status.includes('COMPLETE')
      })

      const pendingForUser = currentUserEmail
        ? activeRequests.find((request) => {
            return (request.signers || []).some((signer) => {
              const email = String(signer.email || '')
                .trim()
                .toLowerCase()
              const signerStatus = String(signer.status || '').toUpperCase()
              return (
                email === currentUserEmail &&
                !signerStatus.includes('SIGNED') &&
                !signerStatus.includes('DECLINE') &&
                !signerStatus.includes('CANCEL')
              )
            })
          })
        : undefined

      // Latest active request — so the owner also sees marked places after refresh.
      const latestActive = pendingForUser || activeRequests[0]

      if (latestActive?.signRequestId) {
        requestId = latestActive.signRequestId
        let fromDto = collectSignRequestFields(latestActive)

        // Detail endpoint is more likely to include `message` (embedded places).
        const detail = await getSignRequest({
          signRequestId: requestId,
        })
        if (!mounted) return
        const detailFields = collectSignRequestFields(detail.data)
        if (detailFields.length) fromDto = detailFields

        fields = fromDto.length ? fromDto : fields

        // Prefer API/message fields; localStorage is only a same-browser fallback.
        if (!fields.length) {
          const stored = loadSignRequestFields({
            itemId: id,
            repositoryId,
            signRequestId: requestId,
          })
          if (stored.length) fields = stored
        }
      } else if (!requestId && currentUserEmail) {
        const pending = await listPendingSignRequestsForMe()
        if (!mounted) return
        const match = (pending.data || []).find(
          (request) =>
            String(request.itemId) === String(id) &&
            String(request.repositoryId) === String(repositoryId),
        )
        if (match?.signRequestId) {
          requestId = match.signRequestId
          const fromDto = collectSignRequestFields(match)
          fields = fromDto.length
            ? fromDto
            : loadSignRequestFields({
                itemId: id,
                repositoryId,
                signRequestId: requestId,
              })
        }
      } else if (requestId && !fields.length) {
        const detail = await getSignRequest({ signRequestId: requestId })
        if (!mounted) return
        const detailFields = collectSignRequestFields(detail.data)
        if (detailFields.length) fields = detailFields
      }

      fields = fields.map((field) => ({
        ...field,
        signerEmail: field.signerEmail || undefined,
      }))

      if (!mounted) return
      signingResolvedForRef.current = resolveKey

      if (requestId) {
        setActiveSignRequestId((previous) =>
          previous === requestId ? previous : requestId,
        )
      }
      if (fields.length) {
        setAssignedFields(fields)
        if (requestId) {
          saveSignRequestFields({
            fields,
            itemId: id,
            repositoryId,
            signRequestId: requestId,
          })
        }
      }

      // Signing is invite-only: the normal details view keeps the assigned
      // places visible as a read-only overlay but never enters sign mode.
      if (!canSign) return

      // Open signing when this user is a pending signer (even if fields load late).
      if (fields.length || requestId || pendingForUser) {
        setRestrictToFields(fields.length > 0)
        setIsSigning(true)
      }
    }

    void resolveAssignedSigning()
    return () => {
      mounted = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositoryId, id, currentUserEmail, forceSigning, initialFieldsKey])

  useEffect(() => {
    let mounted = true

    const loadDetail = async () => {
      if (!repositoryId || !id) return
      setLoading(true)
      setError('')
      setData(null)
      setTicketData(null)
      setTicketList([])
      setFileLoadFailed(false)
      setTimeline([])
      setComments([])
      setRelatedDocs([])
      setTimelineLoaded(false)
      setCommentsLoading(false)
      setCommentsTotal(0)
      setRelatedDocsLoading(false)
      setRelatedDocsTotal(0)
      setRemovingRelatedKey(null)
      setTab('timeline')

      // Invite links: assignee may not have repository access — use preview meta.
      if (inviteToken) {
        if (mounted) {
          const rawReceivedAt =
            invitePreview?.createdAtUtc ||
            (invitePreview as any)?.invitedAtUtc ||
            (invitePreview as any)?.receivedAtUtc ||
            (invitePreview as any)?.createdDate ||
            (invitePreview as any)?.createdAt ||
            invitePreview?.signers?.find(
              (s) =>
                String(s.email).trim().toLowerCase() ===
                String(invitePreview?.recipientEmail).trim().toLowerCase(),
            )?.invitedAtUtc ||
            invitePreview?.signers?.[0]?.invitedAtUtc

          const rawStatus =
            invitePreview?.signerStatus ||
            invitePreview?.signRequestStatus ||
            (invitePreview as any)?.status ||
            'Requested'

          const formatStatusText = (status: string) => {
            const s = String(status || '').trim()
            if (!s) return 'Requested'
            if (s.toUpperCase() === 'REQUESTED') return 'Requested'
            if (s.toUpperCase() === 'PENDING') return 'Pending'
            if (s.toUpperCase() === 'SIGNED') return 'Signed'
            if (s.toUpperCase() === 'DECLINED') return 'Declined'
            if (s.toUpperCase() === 'COMPLETED') return 'Completed'
            return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
          }

          const rows: { label: string; value: string }[] = [
            {
              label: t`From`,
              value:
                invitePreview?.senderName || invitePreview?.senderEmail || '-',
            },
            {
              label: t`To`,
              value: invitePreview?.recipientEmail || '-',
            },
            {
              label: t`Received`,
              value: rawReceivedAt
                ? formatDateTime(rawReceivedAt)
                : formatDateTime(new Date().toISOString()),
            },
            {
              label: t`Status`,
              value: formatStatusText(rawStatus),
            },
          ]

          setData({
            documentId: id,
            fileName: String(invitePreview?.fileName || 'Document.pdf'),
            fileType: 'pdf',
            infoCards: [
              {
                iconKey: 'fileText',
                id: 'sign-request',
                rows,
                title: t`Sign Request`,
              },
            ],
          })
          setLoading(false)
        }
        return
      }

      try {
        const shareCtx = resolveShareContext(
          authUserStore.getState().shareContext,
        )
        const useShareToken =
          shareCtx &&
          String(shareCtx.sourceItemId) === String(id) &&
          String(shareCtx.sourceRepositoryId) === String(repositoryId)

        const [response, ticketRes] = await Promise.allSettled([
          folderApi.getDocumentDetail(
            repositoryId,
            id,
            useShareToken
              ? {
                  shareToken: shareCtx.shareToken,
                  tenantId: shareCtx.sourceTenantId,
                }
              : undefined,
          ),
          !useShareToken
            ? axiosV6({
                method: 'GET',
                url: `/repositories/${repositoryId}/items/${id}/ticket`,
              })
            : Promise.resolve(null),
        ])

        if (mounted) {
          if (response.status === 'fulfilled') {
            setData(response.value as WorkspaceDocumentDetail)
          } else {
            throw response.reason
          }
          if (
            ticketRes.status === 'fulfilled' &&
            ticketRes.value?.data?.hasTicket
          ) {
            setTicketData(ticketRes.value.data.ticket)
            setTicketList(
              Array.isArray(ticketRes.value.data.tickets)
                ? ticketRes.value.data.tickets
                : [],
            )
          }
        }
      } catch (exception: any) {
        if (mounted)
          setError(
            toUiErrorMessage(
              exception?.response?.data || exception?.message || exception,
              t`Unable to load document details`,
            ),
          )
      } finally {
        if (mounted) setLoading(false)
      }
    }

    loadDetail()
    return () => {
      mounted = false
    }
  }, [
    repositoryId,
    id,
    inviteToken,
    invitePreview?.fileName,
    t,
    detailsRefreshKey,
  ])

  useEffect(() => {
    let mounted = true
    if (!id || !repositoryId || compactActions) {
      setSharedEmails([])
      setSharedRoles({})
      return
    }

    const loadSharedPeople = async () => {
      const roles: Record<string, string> = {}
      const emails = new Set<string>()

      try {
        const shareData = await folderApi.getShareData({
          itemId: id,
          repositoryId,
        })
        for (const person of shareData.sharedWith || []) {
          const email = String(person.email || '')
            .trim()
            .toLowerCase()
          if (!email) continue
          emails.add(email)
          roles[email] = /edit/i.test(String(person.permission || ''))
            ? 'View'
            : 'View'
        }
      } catch {
        // ignore share list errors
      }

      try {
        const requests = await listItemSignRequests({
          itemId: id,
          repositoryId,
        })
        for (const request of requests.data || []) {
          const status = String(request.status || '').toUpperCase()
          if (status === 'CANCELLED' || status === 'COMPLETED') continue
          for (const signer of request.signers || []) {
            const email = String(signer.email || '')
              .trim()
              .toLowerCase()
            if (!email) continue
            emails.add(email)
            roles[email] = 'Sign'
          }
        }
      } catch {
        // ignore sign-request list errors
      }

      if (!mounted) return
      setSharedEmails([...emails])
      setSharedRoles(roles)
    }

    void loadSharedPeople()
    return () => {
      mounted = false
    }
  }, [id, repositoryId, compactActions])

  useEffect(() => {
    let mounted = true

    const loadTimeline = async () => {
      if (inviteToken) return
      if (tab !== 'timeline' || !repositoryId || !id || timelineLoaded) return
      setTimelineLoading(true)

      try {
        const response = await folderApi.getDocumentTimeline(repositoryId, id)
        if (mounted) {
          setTimeline(Array.isArray(response?.events) ? response.events : [])
          setTimelineLoaded(true)
        }
      } catch {
        if (mounted) {
          setTimeline([])
          setTimelineLoaded(true)
        }
      } finally {
        if (mounted) setTimelineLoading(false)
      }
    }

    loadTimeline()
    return () => {
      mounted = false
    }
  }, [tab, repositoryId, id, timelineLoaded])

  useEffect(() => {
    if (inviteToken || !repositoryId || !id) return
    void loadComments({ silent: true })
    void loadRelatedDocs({ silent: true })
  }, [id, inviteToken, loadComments, loadRelatedDocs, repositoryId])

  const handleCommentsScroll = async (e: any) => {
    const target = e.target as HTMLDivElement
    if (target.scrollTop === 0 && commentsHasMore && !commentsLoadingMore) {
      setCommentsLoadingMore(true)
      const previousScrollHeight = target.scrollHeight
      try {
        const nextPage = commentsPage + 1
        const response = await folderApi.getDocumentComments(repositoryId, id, {
          page: nextPage,
          pageSize: 50,
        })
        const fetchedComments = Array.isArray(response?.comments)
          ? response.comments
          : []
        if (fetchedComments.length > 0) {
          setComments((prev) => [...fetchedComments.reverse(), ...prev])
          setCommentsPage(nextPage)
          setCommentsHasMore(fetchedComments.length === 50)

          setTimeout(() => {
            if (commentsContainerRef.current) {
              commentsContainerRef.current.scrollTop =
                commentsContainerRef.current.scrollHeight - previousScrollHeight
            }
          }, 0)
        } else {
          setCommentsHasMore(false)
        }
      } catch (error) {
        console.error('Failed to load more comments:', error)
      } finally {
        setCommentsLoadingMore(false)
      }
    }
  }

  useEffect(() => {
    const requestId = ++previewRequestIdRef.current
    let cancelled = false

    // The address and its sign-in headers always change together. A remote (API) address seen
    // without its headers makes the viewer hand it to pdf.js as a plain URL, which gets 401 and
    // stays on the loading placeholder (this happened when the preview loaded a second time).
    const replacePreviewUrl = (
      nextUrl: string | null,
      headers?: Record<string, string>,
    ) => {
      if (
        previewUrlRef.current?.startsWith('blob:') &&
        previewUrlRef.current !== nextUrl
      ) {
        URL.revokeObjectURL(previewUrlRef.current)
      }
      previewUrlRef.current = nextUrl
      setPreviewUrl(nextUrl)
      setPreviewHeaders(headers)
    }

    const buildTypedBlob = async (blob: Blob, mimeType: string) => {
      if (!mimeType || mimeType === blob.type) return blob
      const buffer = await blob.arrayBuffer()
      return new Blob([buffer], { type: mimeType })
    }

    const resolveBlobMime = async (
      blob: Blob,
      fileName?: string | null,
      fileTypeHint?: string | null,
    ) => {
      let mimeType = resolvePreviewMimeType(blob.type, fileName, fileTypeHint)
      if (!mimeType || mimeType === 'application/octet-stream') {
        const sniffed = await sniffBlobMimeType(blob)
        mimeType = resolvePreviewMimeType(sniffed, fileName, fileTypeHint)
      }
      return mimeType
    }

    const loadPreview = async () => {
      if (!repositoryId || !id) return

      setIsPreviewLoading(true)
      setFileLoadFailed(false)
      setStreamedFileSize(null)

      try {
        // Large PDFs: hand the viewer the file's address so it reads only the pages it shows
        // (HTTP Range), instead of downloading the whole file first.
        if (!inviteToken) {
          const remote = getItemFilePreviewSource(
            repositoryId,
            id,
            previewRefreshKey || undefined,
          )
          const probe = await probeRemoteFile(remote.url, remote.httpHeaders)
          if (cancelled || requestId !== previewRequestIdRef.current) return
          if (
            probe &&
            probe.size > LARGE_UPLOAD_THRESHOLD_BYTES &&
            /pdf/i.test(probe.contentType)
          ) {
            previewBlobRef.current = null
            replacePreviewUrl(remote.url, remote.httpHeaders)
            setStreamedFileSize(probe.size)
            setPreviewMimeType('application/pdf')
            setPreviewKind('pdf')
            return
          }
        }

        if (inviteToken) {
          const inviteFile = await getSignRequestInviteFile({
            accessToken: authUserStore.getState().identity?.accessToken,
            inviteToken,
            tenantId: invitePreview?.tenantId,
          })
          if (cancelled || requestId !== previewRequestIdRef.current) return
          previewBlobRef.current = null
          if (inviteFile.error || !(inviteFile.data instanceof Blob)) {
            setFileLoadFailed(true)
            replacePreviewUrl(null)
            setPreviewKind(null)
            setPreviewMimeType(null)
            return
          }

          const mimeType =
            (await resolveBlobMime(
              inviteFile.data,
              invitePreview?.fileName,
              'pdf',
            )) || 'application/pdf'
          const typedBlob = await buildTypedBlob(inviteFile.data, mimeType)
          if (cancelled || requestId !== previewRequestIdRef.current) return

          const nextUrl = URL.createObjectURL(typedBlob)
          replacePreviewUrl(nextUrl)
          setPreviewMimeType(mimeType)
          setPreviewKind(
            resolveDocumentPreviewKind(mimeType, invitePreview?.fileName),
          )
          return
        }

        const response = await fileApi.viewBinaryV6(
          repositoryId,
          id,
          'inline',
          previewRefreshKey || undefined,
        )
        if (cancelled || requestId !== previewRequestIdRef.current) return

        if (response?.data instanceof Blob) {
          const fileNameHint = data?.fileName || null
          const fileTypeHint = data?.fileType || null
          const mimeType = await resolveBlobMime(
            response.data,
            fileNameHint,
            fileTypeHint,
          )
          const typedBlob = await buildTypedBlob(
            response.data,
            mimeType || response.data.type || '',
          )
          if (cancelled || requestId !== previewRequestIdRef.current) return

          const nextUrl = URL.createObjectURL(typedBlob)
          const kind = resolveDocumentPreviewKind(
            mimeType,
            fileNameHint || fileTypeHint,
          )
          previewBlobRef.current = typedBlob
          replacePreviewUrl(nextUrl)
          setPreviewMimeType(mimeType)
          setPreviewKind(kind === 'unsupported' && !mimeType ? null : kind)
          return
        }

        previewBlobRef.current = null
        setFileLoadFailed(true)
        replacePreviewUrl(null)
        setPreviewKind(null)
        setPreviewMimeType(null)
      } catch {
        if (!cancelled && requestId === previewRequestIdRef.current) {
          previewBlobRef.current = null
          setFileLoadFailed(true)
          replacePreviewUrl(null)
          setPreviewKind(null)
          setPreviewMimeType(null)
        }
      } finally {
        if (!cancelled && requestId === previewRequestIdRef.current) {
          setIsPreviewLoading(false)
        }
      }
    }

    // Reset kind when switching documents so we don't reuse the previous type.
    setPreviewKind(null)
    void loadPreview()

    return () => {
      cancelled = true
    }
  }, [
    repositoryId,
    id,
    inviteToken,
    invitePreview?.tenantId,
    invitePreview?.fileName,
    previewRefreshKey,
  ])

  // When detail metadata arrives later, refine MIME/kind only if still unknown.
  useEffect(() => {
    if (!previewUrl || (!data?.fileName && !data?.fileType)) return

    setPreviewMimeType((previous) =>
      resolvePreviewMimeType(previous, data?.fileName, data?.fileType),
    )
    setPreviewKind((previous) => {
      if (previous && previous !== 'unsupported') return previous
      return resolveDocumentPreviewKind(
        resolvePreviewMimeType(previewMimeType, data?.fileName, data?.fileType),
        data?.fileName || data?.fileType,
      )
    })
  }, [previewUrl, data?.fileName, data?.fileType])

  // Revoke object URL only when leaving the document view.
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = null
      }
    }
  }, [])

  const saveComment = async () => {
    const value = commentText.trim()
    if (!value || savingComment) return

    setSavingComment(true)
    try {
      await folderApi.addDocumentComment(repositoryId, id, {
        body: commentText.trim(),
      })
      setCommentText('')
      setTimelineLoaded(false)
      await loadComments({ silent: true })
    } finally {
      setSavingComment(false)
    }
  }

  const isEditableDocType = useMemo(() => {
    const ext =
      getFileExtension(data?.fileName) || getFileExtension(data?.fileType)
    return Boolean(ext && ['docx', 'xlsx', 'pptx', 'pdf'].includes(ext))
  }, [data?.fileType, data?.fileName])

  const handleCollaboraClose = () => {
    setIsEditingDoc(false)
  }

  const streamedSizeLabel =
    streamedFileSize === null ? '' : formatBytes(streamedFileSize)

  /** A streamed large PDF has no copy in the browser yet: fetch it once Edit is clicked. */
  const handleEditClick = async () => {
    if (previewBlobRef.current) {
      setIsEditingDoc(true)
      return
    }
    if (streamedFileSize === null || !repositoryId || !id) return
    if (streamedFileSize > ONLINE_EDIT_MAX_BYTES) {
      const fileSize = formatBytes(streamedFileSize)
      const editLimit = formatBytes(ONLINE_EDIT_MAX_BYTES)
      showToast({
        message: t`This file is ${fileSize}. Files over ${editLimit} can't be edited online. Download it to edit.`,
        variant: 'warning',
      })
      return
    }
    setIsLoadingForEdit(true)
    try {
      const response = await fileApi.viewBinaryV6(
        repositoryId,
        id,
        'inline',
        previewRefreshKey || undefined,
      )
      if (!(response?.data instanceof Blob)) throw new Error('No file')
      previewBlobRef.current = new Blob([response.data], {
        type: 'application/pdf',
      })
      setIsEditingDoc(true)
    } catch {
      showToast({
        message: t`Couldn't load the file for editing. Try again.`,
        variant: 'error',
      })
    } finally {
      setIsLoadingForEdit(false)
    }
  }

  const extractMetadataFromDetail = (
    detail: WorkspaceDocumentDetail | null,
  ): Record<string, string> => {
    const metadata: Record<string, string> = {}
    if (!detail) return metadata

    if (Array.isArray(detail.DetailsRow)) {
      for (const section of detail.DetailsRow) {
        if (Array.isArray(section.fields)) {
          for (const field of section.fields) {
            const key = field?.key || field?.label
            if (
              key &&
              field?.value !== undefined &&
              field?.value !== null &&
              field?.value !== ''
            ) {
              metadata[key] = String(field.value)
            }
          }
        }
      }
    }

    if (Object.keys(metadata).length === 0 && Array.isArray(detail.infoCards)) {
      for (const card of detail.infoCards) {
        for (const row of card.rows) {
          if (row.label && row.value && row.value !== '-') {
            metadata[row.label] = row.value
          }
        }
      }
    }

    return metadata
  }

  const repositoryFieldsRef = useRef<RepositoryFieldDto[] | null>(null)

  /**
   * The upload-archive endpoint matches a new file to an existing item (and
   * versions it) by its repository field VALUES — the same mechanism the
   * working Upload flow (Upload.tsx buildUploadMetadata) uses, keyed by each
   * field's sqlColumnName, not by the display label shown in the details
   * panel. Re-key the label/value pairs we already have against the
   * repository's real field schema so the backend can actually match them.
   */
  const buildSaveMetadata = async (): Promise<Record<string, string>> => {
    const labelValues = extractMetadataFromDetail(data)

    if (!repositoryFieldsRef.current) {
      const { data: repoData } = await getRepositoryById(repositoryId)
      repositoryFieldsRef.current = repoData?.fields || []
    }

    const fields: RepositoryFieldDto[] = repositoryFieldsRef.current || []
    if (!fields.length) return labelValues

    const metadata: Record<string, string> = {}
    for (const field of fields) {
      const key = field.sqlColumnName || field.name
      if (!key) continue
      const match = Object.entries(labelValues).find(
        ([label]) =>
          metadataKeysMatch(label, field.name) ||
          metadataKeysMatch(label, field.sqlColumnName),
      )
      if (match) {
        metadata[key] = match[1]
      }
    }

    return Object.keys(metadata).length ? metadata : labelValues
  }

  const handleOpenFile = useCallback(
    (targetItemId: string, targetRepoId: string) => {
      if (targetItemId && targetItemId !== id) {
        onOpenRelatedDocument?.({
          id: targetItemId,
          repositoryId: targetRepoId,
        })
      } else {
        setDetailsRefreshKey((prev) => prev + 1)
        setPreviewRefreshKey((prev) => prev + 1)
      }
    },
    [id, onOpenRelatedDocument],
  )

  const handleCollaboraSave = async (blob: Blob) => {
    setIsEditingDoc(false)

    // Verification logging
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer())

    console.log(
      '[verify] header:',
      String.fromCharCode(...head),
      'size:',
      blob.size,
      'type:',
      blob.type,
    )

    const metadata = await buildSaveMetadata()
    const fileName = data?.fileName || 'edited_document.pdf'

    const { data: resData, error } = await persistEditedDocumentToRepository(
      repositoryId,
      id,
      blob,
      fileName,
      metadata,
    )

    if (error) {
      const detail =
        typeof error === 'string'
          ? error
          : (error as any)?.message || t`Failed to save document edits`
      showToast({
        message: t`Error updating document: ${detail}`,
        variant: 'error',
      })
    } else {
      const responsePayload = (
        Array.isArray(resData) ? resData[0] : resData?.data || resData
      ) as UploadArchiveResponse | undefined

      const savedItemId = String(responsePayload?.itemId || id).trim()
      const savedFileName = String(responsePayload?.fileName || fileName).trim()
      const savedVersion = responsePayload?.fileVersion

      // The folder list and Version History show the new version without a manual refresh.
      onDocumentSaved?.()
      void queryClient.invalidateQueries({
        queryKey: ['repository-item-versions', repositoryId],
      })

      showToast({
        autoClose: 10000,
        message: (
          <div className='flex flex-col gap-1.5 py-0.5 text-[13px]'>
            <span className='leading-snug text-gray-12'>
              {savedVersion !== undefined && savedVersion !== null
                ? t`${savedFileName} created as version ${savedVersion}.`
                : t`${savedFileName} updated successfully.`}
            </span>
            <button
              className='inline-flex w-fit cursor-pointer items-center gap-1 text-[12px] font-semibold text-primary-10 transition-colors hover:text-primary-11 hover:underline'
              type='button'
              onClick={(e) => {
                e.stopPropagation()
                handleOpenFile(savedItemId, repositoryId)
              }}
            >
              <span>{t`Open file`}</span>
              <ExternalLink className='shrink-0' size={12} />
            </button>
          </div>
        ),
        variant: 'success',
      })
    }
  }

  const infoCards = useMemo(() => {
    return buildInfoCards(data, t)
  }, [data, t])

  // "Form Details": the ticket's workflow form as label / value rows, shown
  // after the other detail cards. Shares the click-to-highlight in the
  // preview with them (allCards).
  const ticketForm = useTicketFormRows(
    hasTicketForm ? String(ticketData.workflowId) : undefined,
    hasTicketForm ? String(ticketData.workflowInstanceId) : undefined,
    hasTicketForm,
  )
  const formCard = useMemo<DetailCard>(
    () => ({
      iconKey: 'fileText',
      id: 'ticket-form',
      rows: ticketForm.rows,
      title: t`Form Details`,
    }),
    [t, ticketForm.rows],
  )
  const allCards = useMemo(
    () => withFormCard(infoCards, formCard),
    [formCard, infoCards],
  )

  const [activeFieldKey, setActiveFieldKey] = useState<string | null>(null)
  const [fieldFocusRequestId, setFieldFocusRequestId] = useState(0)
  const [matchedFieldValues, setMatchedFieldValues] = useState<Set<string>>(
    () => new Set(),
  )
  const infoCardsRef = useRef(allCards)
  infoCardsRef.current = allCards

  const fieldProbeTerms = useMemo(() => {
    const terms: string[] = []
    const seen = new Set<string>()
    for (const card of allCards) {
      for (const row of card.rows) {
        const value = getFieldDisplayValue(row.value)
        if (!value || seen.has(value)) continue
        seen.add(value)
        terms.push(value)
      }
    }
    return terms
  }, [allCards])

  const fieldProbeKey = fieldProbeTerms.join('\u0001')

  useEffect(() => {
    setMatchedFieldValues(new Set())
    setActiveFieldKey(null)
  }, [fieldProbeKey])

  const handleFieldMatchProbe = useCallback((matched: string[]) => {
    const matchedSet = new Set(matched)
    setMatchedFieldValues(matchedSet)

    setActiveFieldKey((previous) => {
      const cards = infoCardsRef.current
      if (previous) {
        for (const card of cards) {
          for (const row of card.rows) {
            const rowKey = `${card.id}:${row.id ?? row.label}`
            if (rowKey !== previous) continue
            const value = getFieldDisplayValue(row.value)
            if (value && matchedSet.has(value)) return previous
          }
        }
      }
      return null
    })
  }, [])

  // Edit mode: the focused metadata input's value is highlighted instead.
  const [editFocusKey, setEditFocusKey] = useState<string | null>(null)
  const editFocusValue = editFocusKey
    ? metadataForm.formValues[editFocusKey]
    : undefined
  const editHighlightTerm =
    isEditingMetadata &&
    (typeof editFocusValue === 'string' || typeof editFocusValue === 'number')
      ? String(editFocusValue).trim() || null
      : null

  const activeHighlightTerm = useMemo(() => {
    if (editHighlightTerm) return editHighlightTerm
    if (!activeFieldKey) return null
    for (const card of allCards) {
      for (const row of card.rows) {
        const rowKey = `${card.id}:${row.id ?? row.label}`
        if (rowKey !== activeFieldKey) continue
        const value = getFieldDisplayValue(row.value)
        return value || null
      }
    }
    return null
  }, [activeFieldKey, allCards, editHighlightTerm])

  const activeHighlightColor = useMemo(() => {
    if (!activeFieldKey && !editHighlightTerm) return undefined
    return PRIMARY_HIGHLIGHT_COLOR
  }, [activeFieldKey, editHighlightTerm])

  const fieldHighlightTerms = useMemo(() => {
    if (!activeHighlightTerm) return []
    return [activeHighlightTerm]
  }, [activeHighlightTerm])

  const fieldHighlightColors = useMemo(() => {
    if (!activeHighlightTerm) return {}
    const map: Record<string, string> = {
      [activeHighlightTerm]: PRIMARY_HIGHLIGHT_COLOR,
    }
    for (const variant of getFieldSearchVariantStrings(activeHighlightTerm)) {
      map[variant] = PRIMARY_HIGHLIGHT_COLOR
    }
    return map
  }, [activeHighlightTerm])

  const piiFieldNameSet = useMemo(() => {
    if (!folderPiiSettings.enabled) return new Set<string>()
    const selected = folderPiiSettings.fieldIds
      .map((raw) => String(raw || '').trim())
      .filter(Boolean)
    if (selected.length === 0) return new Set<string>()

    const out = new Set<string>()
    for (const entry of selected) {
      // Saved values are field labels (not ids).
      out.add(normalizeFieldKey(entry))
      // Legacy: entry may still be a field id.
      const byId = piiRepositoryFields.find(
        (field) => String(field.id) === entry,
      )
      if (byId?.name) out.add(normalizeFieldKey(byId.name))
      for (const field of piiRepositoryFields) {
        const nameKey = normalizeFieldKey(field.name || '')
        if (!nameKey) continue
        if (fieldKeysMatch(normalizeFieldKey(entry), nameKey)) {
          out.add(nameKey)
        }
      }
    }
    return new Set([...out].filter(Boolean))
  }, [folderPiiSettings, piiRepositoryFields])

  const isSelectedPiiLabel = useCallback(
    (label: string) => {
      if (!maskPiiMetadata || piiFieldNameSet.size === 0) return false
      const labelKey = normalizeFieldKey(label)
      return [...piiFieldNameSet].some((key) => fieldKeysMatch(key, labelKey))
    },
    [maskPiiMetadata, piiFieldNameSet],
  )

  const piiBoostOrg =
    enablePiiRedaction &&
    (piiLevel === 'high' ||
      (piiLevel === 'medium' && selectedFieldsIncludeOrg(piiFieldNameSet)))

  const piiRedactValues = useMemo(() => {
    // Folder fields not loaded yet — still redact from visible metadata / probes.
    if (piiFieldNameSet.size === 0) {
      return collectRedactValues(fieldProbeTerms)
    }
    const rows = infoCards.flatMap((card) => card.rows)
    // Mentioned fields: full values + expanded company-name tokens so the
    // PDF greys "APEX INDUSTRIAL…" even when the sidebar stores a short code.
    const mentioned = collectMentionedFieldValues(
      rows,
      piiFieldNameSet,
      getFieldDisplayValue,
    )
    const seen = new Set(mentioned.map((value) => value.toLowerCase()))
    const merged = [...mentioned]
    // Also keep heuristic hits from all probes (auto path still uses detectPii).
    for (const value of collectRedactValues(fieldProbeTerms)) {
      if (seen.has(value.toLowerCase())) continue
      seen.add(value.toLowerCase())
      merged.push(value)
    }
    return merged.length > 0 ? merged : collectRedactValues(fieldProbeTerms)
  }, [fieldProbeTerms, infoCards, piiFieldNameSet])

  const lineItems = Array.isArray(data?.lineItems) ? data.lineItems : []
  const hasLineItems = lineItems.length > 0
  const lineItemColumns = useMemo(
    () => (lineItems[0] ? Object.keys(lineItems[0]) : []),
    [lineItems],
  )
  // The folder's own TABLE fields (e.g. "Line Items"), one table card each.
  const tableFields = useMemo(() => buildTableFields(data), [data])
  const hasValidFileUrl = Boolean(previewUrl) && !fileLoadFailed
  const resolvedPreviewKind =
    previewKind ||
    resolveDocumentPreviewKind(
      previewMimeType,
      data?.fileName || data?.fileType,
    )
  const isPdfPreview = resolvedPreviewKind === 'pdf'
  const isImagePreview =
    resolvedPreviewKind === 'image' || resolvedPreviewKind === 'tiff'

  const openBlobForPrint = (blobUrl: string) => {
    const printWindow = window.open(blobUrl, '_blank', 'noopener,noreferrer')
    if (!printWindow) return

    const triggerPrint = () => {
      try {
        printWindow.focus()
        printWindow.print()
      } catch (exception) {
        console.error(exception)
      }
    }

    if (printWindow.document.readyState === 'complete') {
      triggerPrint()
      return
    }

    printWindow.addEventListener('load', triggerPrint, { once: true })
  }

  const handleDownload = async () => {
    if (!repositoryId || !id || isDownloading || !canDownload) return

    setIsDownloading(true)
    setDownloadError('')
    try {
      // Always from the API: it returns the redacted file to users without the PII
      // grant and the original otherwise, under the document's own file name.
      let blob: Blob | null = null

      if (inviteToken) {
        const inviteFile = await getSignRequestInviteFile({
          accessToken: authUserStore.getState().identity?.accessToken,
          disposition: 'attachment',
          inviteToken,
          tenantId: invitePreview?.tenantId,
        })
        if (inviteFile.error || !(inviteFile.data instanceof Blob)) {
          throw new Error(
            toUiErrorMessage(inviteFile.error, t`Unable to download file`),
          )
        }
        blob = inviteFile.data
      } else {
        const response = await fileApi.viewBinaryV6(
          repositoryId,
          id,
          'attachment',
        )
        if (!(response?.data instanceof Blob)) {
          throw new Error(
            toUiErrorMessage(response?.error, t`Unable to download file`),
          )
        }
        blob = response.data
      }

      if (!blob) {
        throw new Error(t`Unable to download file`)
      }

      const downloadUrl = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = data?.fileName || 'document'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(downloadUrl)
    } catch (exception: any) {
      console.error(exception)
      setDownloadError(
        toUiErrorMessage(
          exception?.message || exception,
          t`Unable to download file`,
        ),
      )
    } finally {
      setIsDownloading(false)
    }
  }

  const handlePrint = async () => {
    if (!previewUrl || isDownloading) return

    // Unredacted → open the original preview URL and print.
    if (!enablePiiRedaction || !(isPdfPreview || isImagePreview)) {
      if (!previewHeaders) {
        openBlobForPrint(previewUrl)
        return
      }
      // Large file streamed from the API: a new tab can't send the sign-in
      // token, so fetch it with the token first and print the local copy.
      setIsDownloading(true)
      setDownloadError('')
      try {
        const response = await fetch(previewUrl, { headers: previewHeaders })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const objectUrl = URL.createObjectURL(await response.blob())
        openBlobForPrint(objectUrl)
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
      } catch (exception) {
        console.error(exception)
        setDownloadError(t`Could not load the file for printing.`)
      } finally {
        setIsDownloading(false)
      }
      return
    }

    setIsDownloading(true)
    setDownloadError('')
    let objectUrl: string | null = null
    try {
      const redacted = await buildRedactedFileBlob({
        boostOrg: piiBoostOrg,
        enableNer: usePiiNer,
        fileName: data?.fileName || 'document',
        fileUrl: previewUrl,
        knownOnly: piiKnownOnly,
        knownValues: piiRedactValues,
        labels: piiRedactLabels,
        mode: isPdfPreview ? 'pdf' : 'image',
      })
      objectUrl = URL.createObjectURL(redacted.blob)
      openBlobForPrint(objectUrl)
      // Keep the blob alive long enough for the print dialog to load.
      window.setTimeout(() => {
        if (objectUrl) URL.revokeObjectURL(objectUrl)
      }, 60_000)
    } catch (exception: any) {
      console.error(exception)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      setDownloadError(
        toUiErrorMessage(
          exception?.message || exception,
          t`Unable to print file`,
        ),
      )
    } finally {
      setIsDownloading(false)
    }
  }

  const tabs = useMemo(
    () =>
      [
        {
          count: timeline.length,
          icon: 'clock',
          key: 'timeline',
          label: t`Timeline`,
        },
        {
          count: commentsTotal || comments.length,
          icon: 'messageSquare',
          key: 'comments',
          label: t`Comments`,
        },
        {
          count: relatedDocsTotal || relatedDocs.length,
          icon: 'paperclip',
          key: 'relatedDocs',
          label: t`Related Docs`,
        },
      ] as const,
    [
      comments.length,
      commentsTotal,
      relatedDocs.length,
      relatedDocsTotal,
      t,
      timeline.length,
    ],
  )

  if (loading)
    return (
      <SkeletonDocumentDetails
        showMetadata={!forceSigning}
        showTabs={!forceSigning}
      />
    )

  if (error) {
    return (
      <div className='p-6'>
        {onBack && !isGuestShare ? (
          <Button
            className='mb-4 h-8 border-transparent px-3 text-[13px] shadow-none'
            onClick={onBack}
          >
            <ArrowLeft size={12} /> {t`Back`}
          </Button>
        ) : null}
        <div className='rounded-xl border border-red-4 bg-red-1 p-4 text-sm font-semibold text-red-10'>
          {isMissingDocumentError(error)
            ? fileName.trim()
              ? t`${fileName.trim()} was deleted. Kindly try a new file.`
              : t`This file was deleted. Kindly try a new file.`
            : error}
        </div>
      </div>
    )
  }

  if (!data) return null
  // Ticket Information details for one ticket (shown under its row when the file is
  // in several workflows, or on its own when it is in one).
  const renderTicketDetails = (
    ticketData: (typeof ticketList)[number] & {
      history?: {
        description?: string
        milestone?: string
        occurredAtUtc?: string
        title?: string
      }[]
    },
  ) => (
    <>
      {ticketData.referenceNumber && (
        <div className='flex items-center justify-between gap-4'>
          <span className='text-[13px] text-gray-10'>Reference No</span>
          <span className='truncate text-[13px] font-semibold text-gray-13'>
            {ticketData.referenceNumber}
          </span>
        </div>
      )}
      {ticketData.ticketStatus && (
        <div className='flex items-center justify-between gap-4'>
          <span className='text-[13px] text-gray-10'>Status</span>
          <StatusPill status={ticketData.ticketStatus} />
        </div>
      )}
      {ticketData.assigneeEmail && (
        <div className='flex items-center justify-between gap-4'>
          <span className='text-[13px] text-gray-10'>Assignee</span>
          <span
            className='truncate text-[13px] font-semibold text-gray-13'
            title={ticketData.assigneeEmail}
          >
            {ticketData.assigneeEmail}
          </span>
        </div>
      )}
      {ticketData.createdBy && (
        <div className='flex items-center justify-between gap-4'>
          <span className='text-[13px] text-gray-10'>{t`Created by`}</span>
          <span
            className='truncate text-[13px] font-semibold text-gray-13'
            title={ticketData.createdBy}
          >
            {ticketData.createdBy}
          </span>
        </div>
      )}

      {Boolean(ticketData.history?.length) && (
        <div className='mt-2 space-y-3 border-t border-gray-3 pt-3'>
          <h4 className='text-[12px] font-semibold text-gray-11'>
            Workflow History
          </h4>
          <div className='flex flex-col gap-3'>
            {ticketData.history?.map((hist, index) => {
              // Last step is pending unless the workflow has
              // already completed (milestone "completed").
              const isPending =
                index === (ticketData.history?.length ?? 0) - 1 &&
                String(hist.milestone || '')
                  .trim()
                  .toLowerCase() !== 'completed'
              return (
                <div
                  key={index}
                  className={cn(
                    'relative z-10 flex gap-3',
                    index < (ticketData.history?.length ?? 0) - 1 &&
                      'before:absolute before:top-6 before:-bottom-3 before:left-[11px] before:w-0.5 before:bg-green-6',
                  )}
                >
                  <div className='relative h-6 w-6 shrink-0'>
                    {isPending ? (
                      <span className='absolute inset-0 animate-ping rounded-full bg-orange-6' />
                    ) : null}
                    <div
                      className={cn(
                        'relative flex h-6 w-6 items-center justify-center rounded-full border-2',
                        isPending
                          ? 'border-orange-6 bg-orange-3 text-orange-11'
                          : 'border-green-6 bg-green-3 text-green-11',
                      )}
                    >
                      <DynamicIcon
                        className='h-3 w-3'
                        name={getMilestoneIcon(hist.milestone)}
                      />
                    </div>
                  </div>
                  <div className='min-w-0 flex-1 pb-1'>
                    <p className='text-[13px] leading-tight font-medium text-gray-13'>
                      {hist.title}
                    </p>
                    {hist.description && (
                      <p className='mt-0.5 text-[12px] leading-tight text-gray-9'>
                        {hist.description}
                      </p>
                    )}
                    {hist.occurredAtUtc && (
                      <p className='mt-1 text-[11px] text-gray-8'>
                        {formatDateTime(hist.occurredAtUtc)}
                      </p>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {ticketList.length > 1 && ticketData.workflowId && !insideOpenRequest ? (
        <div className='flex justify-end pt-1'>
          <button
            className='group/link inline-flex items-center gap-1.5 rounded text-[12.5px] font-medium text-primary-11 transition-colors outline-none hover:text-primary-12 focus-visible:ring-2 focus-visible:ring-primary-6 active:opacity-80 disabled:cursor-wait disabled:opacity-60'
            disabled={Boolean(ticketRequest.loadingInstanceId)}
            type='button'
            onClick={() => openTicketRequest(ticketData)}
          >
            <Icon
              className={cn(
                'size-3.5 transition-transform duration-200 group-hover/link:translate-x-0.5 group-hover/link:-translate-y-0.5',
                ticketRequest.loadingInstanceId ===
                  String(ticketData.workflowInstanceId) && 'animate-spin',
              )}
              name={
                ticketRequest.loadingInstanceId ===
                String(ticketData.workflowInstanceId)
                  ? 'lucide:loader-2'
                  : 'lucide:external-link'
              }
            />
            <span className='underline-offset-2 group-hover/link:underline'>
              {t`Open request`}
            </span>
          </button>
        </div>
      ) : null}
    </>
  )

  return (
    <div className='animate-in fade-in relative flex h-full min-h-0 flex-1 flex-col bg-surface-secondary text-[13px] text-gray-11 duration-300'>
      {ticketRequest.isOpen ? (
        <div className='absolute inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-surface'>
          <Request
            item={ticketRequest.item}
            key={ticketRequest.item?.processId || ticketRequest.item?.id}
            workflowId={ticketRequest.workflowId ?? undefined}
            onBack={ticketRequest.close}
          />
        </div>
      ) : null}
      {isEditingDoc && previewBlobRef.current ? (
        <div className='absolute inset-0 z-50 flex min-h-0 flex-col overflow-hidden bg-surface-secondary'>
          <CollaboraEditor
            fileBlob={previewBlobRef.current}
            fileName={data.fileName}
            fileType={
              getFileExtension(data.fileName) || getFileExtension(data.fileType)
            }
            onClose={handleCollaboraClose}
            onSave={handleCollaboraSave}
          />
        </div>
      ) : null}
      {previewUrl &&
      (isPdfPreview || isImagePreview) &&
      (isSigning || assignedFields.length > 0) ? (
        <DocumentSigningPage
          actionRef={signingActionRef}
          documentName={data.fileName}
          documentUrl={previewUrl}
          externalSurfaceRef={documentSurfaceRef}
          httpHeaders={previewHeaders}
          isImage={isImagePreview}
          isLoading={isPreviewLoading}
          isPdf={isPdfPreview}
          itemId={id}
          mode='inline'
          openPickerKey={signPickerKey}
          overlayOnly={!isSigning && assignedFields.length > 0}
          pickerAnchorRef={signTriggerRef}
          repositoryId={repositoryId}
          savedSignatures={savedSignatures}
          signatureFields={assignedFields}
          signerEmail={currentUserEmail}
          signerName={signerName}
          signRequestId={activeSignRequestId}
          restrictToFields={
            (Boolean(forceSigning) || restrictToFields) &&
            assignedFields.length > 0
          }
          onBack={() => {
            // Closing the signing UI is never a completed signature, so the
            // invite flow must stay on the document instead of reporting done.
            setIsSigning(false)
          }}
          onCompleteSigning={async (placements) => {
            if (!placements.length) {
              throw new Error('Place at least one signature before submitting.')
            }
            if (!repositoryId || !id) {
              throw new Error('Document context is missing.')
            }

            const finishSigningSuccess = () => {
              // Close the floating sign footer and drop placement overlays so
              // the refreshed PDF (with the burned-in signature) is what shows.
              setIsSigning(false)
              setRestrictToFields(false)
              setAssignedFields([])
              setActiveSignRequestId('')
              setPreviewRefreshKey((value) => value + 1)
              setTimelineLoaded(false)
              onSigningComplete?.()
            }

            // Assigned-field signing against an existing request / invite
            // Sign APIs only — never inviteToShare / share.
            if (activeSignRequestId || activeInviteToken) {
              for (const placement of placements) {
                if (activeInviteToken) {
                  const submitted = await submitInviteSignRequest({
                    accessToken: authUserStore.getState().identity?.accessToken,
                    inviteToken: activeInviteToken,
                    signature: {
                      fieldId: placement.signatureId,
                      height: placement.height,
                      pageNumber: placement.pageNumber,
                      signatureImageBase64: placement.imageDataUrl,
                      signedAtClientUtc: new Date().toISOString(),
                      width: placement.width,
                      x: placement.x,
                      y: placement.y,
                    },
                  })
                  if (submitted.error) {
                    throw new Error(
                      toUiErrorMessage(
                        submitted.error,
                        'Unable to submit signature. Please try again.',
                      ),
                    )
                  }
                } else {
                  const submitted = await submitSignRequest({
                    signature: {
                      fieldId: placement.signatureId,
                      height: placement.height,
                      pageNumber: placement.pageNumber,
                      signatureImageBase64: placement.imageDataUrl,
                      signedAtClientUtc: new Date().toISOString(),
                      width: placement.width,
                      x: placement.x,
                      y: placement.y,
                    },
                    signRequestId: activeSignRequestId,
                  })
                  if (submitted.error) {
                    throw new Error(
                      toUiErrorMessage(
                        submitted.error,
                        'Unable to submit signature. Please try again.',
                      ),
                    )
                  }
                }
              }
              showToast({
                message: t`Signature submitted successfully.`,
                variant: 'success',
              })
              finishSigningSuccess()
              return
            }

            // Current-user Sign Save:
            // - If a pending request already exists → submit only (`/sign`)
            // - If none (owner free-sign) → create + submit so the file is stamped
            // Share → Sign invites still own the create call for other people.
            let requestId = String(activeSignRequestId || '').trim()
            if (!requestId && currentUserEmail) {
              const itemRequests = await listItemSignRequests({
                itemId: id,
                repositoryId,
              })
              const pending = (itemRequests.data || []).find((request) => {
                const status = String(request.status || '').toUpperCase()
                if (
                  status === 'CANCELLED' ||
                  status === 'COMPLETED' ||
                  status === 'DECLINED'
                ) {
                  return false
                }
                return (request.signers || []).some((signer) => {
                  const email = String(signer.email || '')
                    .trim()
                    .toLowerCase()
                  if (email !== currentUserEmail) return false
                  const signerStatus = String(signer.status || '').toUpperCase()
                  return (
                    !signerStatus.includes('SIGNED') &&
                    !signerStatus.includes('DECLINE') &&
                    !signerStatus.includes('CANCEL')
                  )
                })
              })
              requestId = String(pending?.signRequestId || '').trim()
              if (requestId) setActiveSignRequestId(requestId)
            }

            if (!requestId) {
              if (!currentUserEmail) {
                throw new Error('Signer email is required to submit signature.')
              }
              const created = await createSignRequest({
                itemId: id,
                message: 'Please sign this document',
                repositoryId,
                signers: [
                  {
                    email: currentUserEmail,
                    name: signerName || currentUserEmail,
                    order: 1,
                  },
                ],
                signingMode: 'single',
              })
              if (created.error || !created.data?.signRequestId) {
                throw new Error(
                  String(created.error || 'Unable to create sign request'),
                )
              }
              requestId = created.data.signRequestId
              setActiveSignRequestId(requestId)
            }

            for (const placement of placements) {
              const submitted = await submitSignRequest({
                signature: {
                  height: placement.height,
                  pageNumber: placement.pageNumber,
                  signatureImageBase64: placement.imageDataUrl,
                  signedAtClientUtc: new Date().toISOString(),
                  width: placement.width,
                  x: placement.x,
                  y: placement.y,
                },
                signRequestId: requestId,
              })
              if (submitted.error) {
                throw new Error(
                  toUiErrorMessage(
                    submitted.error,
                    'Unable to submit signature. Please try again.',
                  ),
                )
              }
            }

            showToast({
              message: t`Signature submitted successfully.`,
              variant: 'success',
            })
            finishSigningSuccess()
          }}
          onDeleteSavedSignature={(signatureId) => {
            setSavedSignatures((prev) =>
              prev.filter((item) => item.id !== signatureId),
            )
            showToast({
              message: t`Saved signature removed.`,
              variant: 'success',
            })
          }}
          onSaveSignature={(signature) => {
            const next: SavedSignature = {
              ...signature,
              id: `local-${Date.now()}`,
            }
            setSavedSignatures((prev) => [next, ...prev])
            showToast({
              message: t`Signature saved for reuse.`,
              variant: 'success',
            })
          }}
          onSignRequestCreated={(payload) => {
            if (payload?.signRequestId && payload.fields?.length) {
              setActiveSignRequestId(payload.signRequestId)
              setAssignedFields(payload.fields)
              setRestrictToFields(true)
              saveSignRequestFields({
                fields: payload.fields,
                itemId: id,
                repositoryId,
                signRequestId: payload.signRequestId,
              })
            }
            showToast({
              message: t`Sign request sent. Assigned places stay visible on the document.`,
              variant: 'success',
            })
            // Close the signing toolbar but keep field overlays on the PDF.
            setIsSigning(false)
          }}
          onStateChange={setSigningState}
        />
      ) : null}

      <div
        className={`no-print relative z-30 flex shrink-0 items-center justify-between gap-2 overflow-visible border-b border-gray-3 bg-surface-primary ${
          forceSigning ? 'h-[52px] px-3 sm:px-3.5' : 'h-[60px] px-3 sm:px-5'
        } max-md:h-auto max-md:flex-wrap max-md:px-2 max-md:py-2`}
      >
        <div className='mr-2 flex min-w-0 flex-1 items-center gap-2 max-md:mr-0 max-md:basis-full sm:mr-4 sm:gap-3'>
          {!forceSigning && !isGuestShare && onBack ? (
            <Button
              className='h-8 shrink-0 border-transparent px-2.5 text-[13px] shadow-none sm:px-3'
              onClick={onBack}
            >
              <ArrowLeft size={12} /> {t`Back`}
            </Button>
          ) : null}

          {data?.fileName && (
            <div className='flex min-w-0 items-center gap-2 select-none'>
              <Icon
                className='size-5 shrink-0 text-gray-10'
                name={getFileIcon(data.fileName)}
              />
              <span
                className='min-w-0 truncate text-[14px] font-semibold text-gray-12'
                title={data.fileName}
              >
                {data.fileName}
              </span>
            </div>
          )}
        </div>

        <div className='flex shrink-0 items-center gap-1 max-md:w-full max-md:shrink max-md:flex-wrap sm:gap-1.5'>
          {isEditingMetadata ? (
            <div className='animate-in fade-in flex items-center gap-1.5 duration-200'>
              <Button
                className='h-8 px-3.5 text-[13px] font-semibold'
                disabled={metadataForm.saving}
                type='button'
                onClick={cancelMetadataEdit}
              >
                {t`Cancel`}
              </Button>
              <PrimaryButton
                className='h-8 px-3.5 text-[13px] font-semibold active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
                disabled={metadataForm.saving || !metadataColumns.length}
                type='button'
                onClick={() => {
                  if (metadataForm.saving) return
                  void metadataForm.saveValues(saveMetadata)
                }}
              >
                {metadataForm.saving ? (
                  <Loader2 className='animate-spin' size={14} />
                ) : (
                  <DynamicIcon className='h-4 w-4' name='save' />
                )}
                {metadataForm.saving ? t`Saving...` : t`Save`}
              </PrimaryButton>
            </div>
          ) : !compactActions ? (
            <>
              {/* Users who only get the redacted file cannot edit it: saving would overwrite
                  the original with the masked copy. */}
              {isEditableDocType &&
              canEditDocument &&
              !isGuestShare &&
              !maskPiiMetadata ? (
                <Tooltip
                  position='bottom'
                  content={
                    isLoadingForEdit
                      ? t`Loading the file for editing...`
                      : streamedFileSize !== null &&
                          streamedFileSize > ONLINE_EDIT_MAX_BYTES
                        ? t`Too large to edit online (${streamedSizeLabel}). Download it to edit.`
                        : t`Edit file`
                  }
                >
                  <button
                    aria-label={t`Edit file`}
                    className='inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-12 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
                    type='button'
                    disabled={
                      (!previewBlobRef.current && streamedFileSize === null) ||
                      isPreviewLoading ||
                      isSigning ||
                      isLoadingForEdit
                    }
                    onClick={() => void handleEditClick()}
                  >
                    {isLoadingForEdit ? (
                      <DynamicIcon
                        className='h-4 w-4 animate-spin'
                        name='lucide:loader-circle'
                      />
                    ) : (
                      <DynamicIcon className='h-4 w-4' name='edit' />
                    )}
                  </button>
                </Tooltip>
              ) : null}

              {canPrint && !isGuestShare ? (
                <Tooltip
                  position='bottom'
                  content={
                    isDownloading && enablePiiRedaction
                      ? t`Preparing redacted file...`
                      : t`Print file`
                  }
                >
                  <button
                    aria-label={t`Print file`}
                    className='inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-12 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
                    disabled={!previewUrl || isPreviewLoading || isDownloading}
                    type='button'
                    onClick={() => void handlePrint()}
                  >
                    <DynamicIcon className='h-4 w-4' name='printer' />
                  </button>
                </Tooltip>
              ) : null}

              {canDownload && !isGuestShare ? (
                <Tooltip
                  content={isDownloading ? t`Downloading...` : t`Download file`}
                  position='bottom'
                >
                  <button
                    aria-label={t`Download file`}
                    className='inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-11 transition-all hover:bg-gray-2 hover:text-gray-12 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
                    disabled={isDownloading || isPreviewLoading}
                    type='button'
                    onClick={handleDownload}
                  >
                    <DynamicIcon className='h-4 w-4' name='download' />
                  </button>
                </Tooltip>
              ) : null}

              {canEditMetadata && !isGuestShare ? (
                <button
                  aria-label={t`Edit Metadata`}
                  className='inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-gray-3 bg-surface px-2.5 text-[13px] font-semibold text-gray-11 transition-all hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13 hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5'
                  disabled={loading || !data || isSigning}
                  title={t`Edit Metadata`}
                  type='button'
                  onClick={startMetadataEdit}
                >
                  <Icon className='size-4 text-blue-9' name='lucide:pencil' />
                  <span className='hidden xl:inline'>{t`Edit Metadata`}</span>
                </button>
              ) : null}
              {onWorkflow && !isGuestShare ? (
                <button
                  aria-label={t`Start Workflow`}
                  className='inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-gray-3 bg-surface px-2.5 text-[13px] font-semibold text-gray-11 transition-all hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13 hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5'
                  title={t`Start Workflow`}
                  type='button'
                  onClick={() => onWorkflow?.()}
                >
                  <DynamicIcon className='h-4 w-4 text-blue-9' name='play' />
                  <span className='hidden xl:inline'>{t`Start Workflow`}</span>
                </button>
              ) : null}
              {isGuestShare ? null : (
                <button
                  aria-label={t`AI Summary`}
                  className='inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-gray-3 bg-surface px-2.5 text-[13px] font-semibold text-gray-11 transition-all hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13 hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5'
                  disabled={!onAiSummary}
                  title={t`AI Summary`}
                  type='button'
                  onClick={() => onAiSummary?.()}
                >
                  <DynamicIcon className='h-4 w-4 text-violet-9' name='bot' />
                  <span className='hidden xl:inline'>{t`AI Summary`}</span>
                </button>
              )}
              {(isGuestShare ? guestShareCanSign : canSendForSignature) ? (
                <button
                  aria-label={isSigning ? t`Exit Signing` : t`Sign Document`}
                  disabled={isPreviewLoading}
                  title={isSigning ? t`Exit Signing` : t`Sign Document`}
                  type='button'
                  className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[13px] font-semibold transition-all hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5 ${
                    isSigning
                      ? 'border-red-6 bg-red-1 text-red-9 hover:border-red-7 hover:bg-red-2'
                      : 'border-gray-3 bg-surface text-gray-11 hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13'
                  }`}
                  onClick={() => {
                    if (isSigning) {
                      setConfirmExitSigningOpen(true)
                    } else {
                      setIsSigning(true)
                    }
                  }}
                >
                  <DynamicIcon
                    className={`h-4 w-4 ${isSigning ? 'text-red-9' : 'text-accent-primary'}`}
                    name='pen-tool'
                  />
                  <span className='hidden xl:inline'>
                    {isSigning ? t`Exit Signing` : t`Sign Document`}
                  </span>
                </button>
              ) : null}
              {isGuestShare ? null : (
                <div>
                  <FolderSharePopover
                    allowSign={canSendForSignature}
                    className='shrink-0'
                    defaultOpen={autoOpenShare}
                    sharedIds={sharedEmails}
                    sharedRoles={sharedRoles}
                    title={t`Share`}
                    shareTarget={
                      id && repositoryId
                        ? { itemId: id, repositoryId }
                        : undefined
                    }
                    onOpenChange={(open) => {
                      if (open && autoOpenShare) onShareOpened?.()
                    }}
                    onShare={async (shares, message, meta) => {
                      if (!id || !repositoryId) {
                        showToast({
                          message: t`Missing file context for share`,
                          variant: 'error',
                        })
                        return false
                      }
                      try {
                        const viewShares = shares.filter(
                          (share) =>
                            share.permission !== 'Sign' && share.action !== 2,
                        )
                        const signShares = canSendForSignature
                          ? shares.filter(
                              (share) =>
                                share.permission === 'Sign' ||
                                share.action === 2,
                            )
                          : []

                        if (
                          !canSendForSignature &&
                          shares.some(
                            (share) =>
                              share.permission === 'Sign' || share.action === 2,
                          )
                        ) {
                          showToast({
                            message: t`You do not have permission to send for signature.`,
                            variant: 'error',
                          })
                          return false
                        }

                        // View → share API only
                        for (const share of viewShares) {
                          await folderApi.inviteToShare({
                            addToUserList: share.addToUserList,
                            email: share.email,
                            expiresAtUtc: share.expiresAtUtc,
                            itemId: id,
                            message:
                              message ||
                              (data?.fileName
                                ? t`Please review this file: ${data.fileName}`
                                : t`Please review this file`),
                            permission: 'Can View',
                            repositoryId,
                          })
                        }

                        // Sign → sign API only (no share invite)
                        if (signShares.length) {
                          const created = await createSignRequest({
                            itemId: id,
                            message:
                              message ||
                              t`Please sign this document. You can place your signature anywhere.`,
                            repositoryId,
                            signers: signShares.map((share, index) => ({
                              email: share.email.trim(),
                              name:
                                share.email.split('@')[0] || share.email.trim(),
                              order: index + 1,
                            })),
                            signingMode:
                              meta?.signingMode ||
                              (signShares.length === 1 ? 'single' : 'multiple'),
                          })
                          if (created.error || !created.data?.signRequestId) {
                            throw new Error(
                              String(
                                created.error ||
                                  'Unable to create sign request',
                              ),
                            )
                          }
                        }

                        setSharedEmails((prev) => {
                          const next = new Set(prev)
                          shares.forEach((share) =>
                            next.add(share.email.trim().toLowerCase()),
                          )
                          return [...next]
                        })
                        setSharedRoles((prev) => {
                          const next = { ...prev }
                          shares.forEach((share) => {
                            const email = share.email.trim().toLowerCase()
                            next[email] =
                              share.permission === 'Sign' || share.action === 2
                                ? 'Sign'
                                : 'View'
                          })
                          return next
                        })
                        return signShares.length > 0 && viewShares.length === 0
                          ? t`Sign request sent successfully`
                          : signShares.length > 0 && viewShares.length > 0
                            ? t`File shared and sign request sent successfully`
                            : t`File shared successfully`
                      } catch (error) {
                        showToast({
                          message:
                            error instanceof Error
                              ? error.message
                              : t`Failed to share file`,
                          variant: 'error',
                        })
                        return false
                      }
                    }}
                  />
                </div>
              )}
            </>
          ) : null}
          {activeInviteToken && onDecline ? (
            <button
              aria-label={t`Decline`}
              className='inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-red-3 bg-red-1 px-3 text-[13px] font-semibold text-red-11 transition-all hover:border-red-5 hover:bg-red-2 hover:text-red-12 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
              disabled={isDeclining || isPreviewLoading}
              type='button'
              onClick={() => setShowDeclineForm((prev) => !prev)}
            >
              <DynamicIcon className='h-4 w-4 text-red-9' name='x-circle' />
              <span>{t`Decline`}</span>
            </button>
          ) : null}
          {canSign ? (
            <button
              aria-expanded={isSigning}
              aria-label={t`My Sign`}
              disabled={!previewUrl || isPreviewLoading}
              ref={signTriggerRef}
              type='button'
              className={`inline-flex h-8 items-center justify-center gap-2 rounded-lg border px-3.5 text-[13px] font-semibold transition-all hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 ${
                isSigning
                  ? 'border-primary-6 bg-primary-1 text-primary-9'
                  : 'border-gray-3 bg-surface text-gray-11 hover:border-gray-5 hover:bg-gray-2 hover:text-gray-13'
              }`}
              onClick={() => {
                // Only lock to assigned places when *this* user has a pending field.
                const hasMyAssignedPlace =
                  Boolean(currentUserEmail) &&
                  assignedFields.some((field) => {
                    const email = String(field.signerEmail || '')
                      .trim()
                      .toLowerCase()
                    return email === currentUserEmail
                  })
                setRestrictToFields(
                  Boolean(hasMyAssignedPlace && activeSignRequestId),
                )
                setSignPickerKey((value) => value + 1)
                setIsSigning(true)
              }}
            >
              <PenLine
                className={`h-4 w-4 ${isSigning ? 'text-primary-9' : 'text-violet-9'}`}
              />
              <span>{t`My Sign`}</span>
            </button>
          ) : null}
          {isSigning && (signingState.hasPlacements || signingState.canSave) ? (
            <button
              aria-label={t`Save`}
              className='inline-flex h-8 items-center justify-center gap-2 rounded-lg bg-primary-9 px-3.5 text-[13px] font-semibold text-white transition-all hover:bg-primary-10 hover:shadow-sm active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'
              type='button'
              disabled={
                !signingState.canSave ||
                signingState.isSaving ||
                isPreviewLoading
              }
              onClick={() => {
                void signingActionRef.current?.save()
              }}
            >
              {signingState.isSaving ? (
                <Loader2 className='h-4 w-4 animate-spin' />
              ) : (
                <CheckCircle2 className='h-4 w-4' />
              )}
              <span>
                {signingState.isSaving
                  ? t`Saving...`
                  : signingState.workspaceMode === 'assign'
                    ? t`Send`
                    : t`Save`}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      {showDeclineForm && (
        <div className='animate-in fade-in slide-in-from-top-2 border-b border-red-3 bg-red-1 px-4 py-3 duration-300'>
          <div className='flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between'>
            <div className='flex-1'>
              <label className='block text-xs font-semibold text-red-11'>
                {t`Reason for declining`}
              </label>
              <input
                className='mt-1 w-full max-w-lg rounded-md border border-red-4 bg-surface px-3 py-1.5 text-xs text-gray-13 placeholder:text-gray-8 focus:border-red-6 focus:outline-none'
                placeholder={t`e.g. Not my document`}
                type='text'
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
              />
            </div>
            <div className='flex items-center gap-2 pt-2 sm:pt-0'>
              <button
                className='inline-flex h-8 items-center justify-center rounded-md border border-gray-4 bg-surface px-3 text-xs font-medium text-gray-11 hover:bg-gray-2'
                type='button'
                onClick={() => setShowDeclineForm(false)}
              >
                {t`Cancel`}
              </button>
              <button
                className='inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-red-9 px-3 text-xs font-semibold text-white hover:bg-red-10 disabled:opacity-50'
                disabled={isDeclining}
                type='button'
                onClick={async () => {
                  setIsDeclining(true)
                  try {
                    await onDecline?.(declineReason.trim() || 'Not my document')
                  } catch (err: any) {
                    showToast({
                      message:
                        err?.message || t`Failed to decline sign request`,
                      variant: 'error',
                    })
                  } finally {
                    setIsDeclining(false)
                  }
                }}
              >
                {isDeclining ? (
                  <Loader2 className='h-3.5 w-3.5 animate-spin' />
                ) : null}
                <span>{t`Confirm Decline`}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        className={`min-h-0 flex-1 overflow-hidden ${
          forceSigning ? 'p-3 sm:p-3.5' : 'p-3 sm:p-5'
        }`}
      >
        <div
          className={`grid h-full ${forceSigning ? 'gap-3' : 'gap-4 sm:gap-5'} ${
            forceSigning && infoCards.length === 0
              ? 'grid-cols-1'
              : 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_400px]'
          }`}
        >
          <main
            className={`ez-detail-scroll min-w-0 ${
              forceSigning
                ? 'flex h-full min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0 pb-0'
                : 'space-y-4 overflow-y-auto pr-2 pb-6'
            }`}
          >
            {data.alert ? (
              <div className='flex shrink-0 items-center justify-between rounded-xl border border-orange-5 bg-orange-2 px-4 py-3'>
                <div className='flex items-start gap-3'>
                  <div className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-3'>
                    <DynamicIcon
                      className='h-4 w-4 text-orange-10'
                      name='clock'
                    />
                  </div>
                  <div>
                    <b className='text-[14px] font-semibold text-orange-11'>
                      {data.alert.title}
                    </b>
                    <p className='mt-0.5 text-[12px] text-orange-10'>
                      {data.alert.subtitle}
                    </p>
                  </div>
                </div>
                <div className='inline-flex h-7 min-w-[38px] items-center justify-center rounded-full bg-orange-9 px-3 text-[11px] font-bold text-white shadow-sm'>
                  {data.alert.badge}
                </div>
              </div>
            ) : null}

            <Card
              className={`overflow-hidden p-0 ${
                forceSigning ? 'flex h-full min-h-0 flex-1 flex-col' : ''
              }`}
            >
              {downloadError ? (
                <div className='border-b border-red-4 bg-red-1 px-5 py-2 text-[12px] font-medium text-red-10'>
                  {downloadError}
                </div>
              ) : null}

              <div
                className={`ez-detail-scroll overflow-hidden bg-gray-1 ${
                  forceSigning
                    ? 'flex h-full min-h-0 flex-1 flex-col'
                    : isSigning || assignedFields.length > 0
                      ? 'h-[min(72vh,820px)]'
                      : 'h-[560px]'
                }`}
              >
                {hasValidFileUrl || isPreviewLoading ? (
                  <div
                    className='relative flex h-full min-h-full w-full flex-1 flex-col'
                    ref={documentSurfaceRef}
                  >
                    <DocumentPreviewViewer
                      activeHighlightColor={activeHighlightColor}
                      activeHighlightTerm={activeHighlightTerm}
                      className='h-full min-h-full'
                      enablePiiNer={usePiiNer}
                      enablePiiRedaction={enablePiiRedaction}
                      fileBlob={previewBlobRef.current}
                      fileName={data.fileName}
                      fileUrl={previewUrl}
                      focusRequestId={fieldFocusRequestId}
                      highlightColors={fieldHighlightColors}
                      highlightTerms={fieldHighlightTerms}
                      httpHeaders={previewHeaders}
                      isImage={isImagePreview}
                      isLoading={isPreviewLoading}
                      isPdf={isPdfPreview}
                      isSigningMode={isSigning}
                      key={`pii-${enablePiiRedaction ? 'on' : 'off'}-${piiLevel}`}
                      permission={isEditingDoc ? 'edit' : 'readonly'}
                      piiBoostOrg={piiBoostOrg}
                      piiKnownOnly={piiKnownOnly}
                      probeTerms={fieldProbeTerms}
                      redactLabels={piiRedactLabels}
                      redactValues={piiRedactValues}
                      signerEmail={currentUserEmail}
                      signerName={signerName}
                      signRequestId={activeSignRequestId}
                      enableHighlight={
                        isPdfPreview && fieldHighlightTerms.length > 0
                      }
                      permissions={
                        permissions
                          ? {
                              ...permissions,
                              sendForSignature: canSendForSignature,
                            }
                          : { sendForSignature: canSendForSignature }
                      }
                      signatureFields={(assignedFields || []).map((f, i) => ({
                        height: f.height || 70,
                        id: f.fieldId || `field-${i}`,
                        page: f.pageNumber || 1,
                        signerName:
                          f.signerName ||
                          f.signerEmail ||
                          signerName ||
                          'Signer',
                        width: f.width || 200,
                        x: f.x || 100,
                        y: f.y || 150,
                      }))}
                      onCompleteSigning={async (placements) => {
                        if (!repositoryId || !id) {
                          throw new Error('Document context is missing.')
                        }
                        let requestId = String(activeSignRequestId || '').trim()
                        if (!requestId && currentUserEmail) {
                          const created = await createSignRequest({
                            itemId: id,
                            message: 'Please sign this document',
                            repositoryId,
                            signers: [
                              {
                                email: currentUserEmail,
                                name: signerName || currentUserEmail,
                                order: 1,
                              },
                            ],
                            signingMode: 'single',
                          })
                          if (created.data?.signRequestId) {
                            requestId = created.data.signRequestId
                            setActiveSignRequestId(requestId)
                          }
                        }
                        if (requestId) {
                          for (const placement of placements) {
                            await submitSignRequest({
                              signature: {
                                height: placement.height,
                                pageNumber: placement.page,
                                signatureImageBase64:
                                  placement.signatureData || '',
                                signedAtClientUtc: new Date().toISOString(),
                                width: placement.width,
                                x: placement.x,
                                y: placement.y,
                              },
                              signRequestId: requestId,
                            })
                          }
                        }
                        showToast({
                          message: t`Signature submitted successfully.`,
                          variant: 'success',
                        })
                        setIsSigning(false)
                        setPreviewRefreshKey((v) => v + 1)
                        onSigningComplete?.()
                      }}
                      onProbeComplete={handleFieldMatchProbe}
                    />
                  </div>
                ) : (
                  <DummyDocumentPreview
                    fileName={data.fileName}
                    fileType={data.fileType}
                  />
                )}
              </div>
            </Card>

            {hasLineItems ? (
              <Card
                className={`overflow-hidden p-0 ${forceSigning ? 'shrink-0' : ''}`}
              >
                <div className='border-b border-gray-3 px-5 py-4'>
                  <h3 className='text-[15px] font-semibold text-gray-13'>
                    {t`Invoice Line Items`}
                  </h3>
                </div>
                <div className='ez-scrollbar max-h-[min(42vh,360px)] overflow-auto overscroll-contain'>
                  <table className='w-max min-w-full border-separate border-spacing-0 text-[13px]'>
                    <thead>
                      <tr className='text-left text-gray-10'>
                        {lineItemColumns.map((key, index) => (
                          <th
                            key={key}
                            className={`sticky top-0 z-30 border-b border-gray-3 px-3 py-3 text-left text-[12px] font-semibold tracking-wide whitespace-nowrap text-gray-10 ${lineItemStickyClass(index, 'th')} ${
                              index < 2 ? 'z-40' : ''
                            }`}
                          >
                            {formatLineItemHeader(key)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {lineItems.map((row, rowIndex) => (
                        <tr className='group text-gray-13' key={rowIndex}>
                          {lineItemColumns.map((key, index) => (
                            <td
                              className={`border-b border-gray-3 px-3 py-3 font-medium whitespace-nowrap group-last:border-b-0 ${lineItemStickyClass(index, 'td')}`}
                              key={`${rowIndex}-${key}`}
                            >
                              <span className='block truncate'>
                                {toDisplayValue(row?.[key])}
                              </span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ) : null}

            {tableFields.map((table) => (
              <Card
                className={`overflow-hidden p-0 ${forceSigning ? 'shrink-0' : ''}`}
                key={table.key}
              >
                <div className='flex items-center justify-between border-b border-gray-3 px-5 py-4'>
                  <h3 className='text-[15px] font-semibold text-gray-13'>
                    {table.label}
                  </h3>
                  <span className='text-[12px] text-gray-10'>
                    {plural(table.rows.length, {
                      other: '# rows',
                      one: '# row',
                    })}
                  </span>
                </div>
                <div className='ez-scrollbar max-h-[min(42vh,360px)] overflow-auto overscroll-contain'>
                  <table className='w-max min-w-full border-separate border-spacing-0 text-[13px]'>
                    <thead>
                      <tr className='text-left text-gray-10'>
                        {table.columns.map((key, index) => (
                          <th
                            key={key}
                            className={`sticky top-0 z-30 border-b border-gray-3 px-3 py-3 text-left text-[12px] font-semibold tracking-wide whitespace-nowrap text-gray-10 ${lineItemStickyClass(index, 'th')} ${
                              index < 2 ? 'z-40' : ''
                            }`}
                          >
                            {key}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {table.rows.map((row, rowIndex) => (
                        <tr className='group text-gray-13' key={rowIndex}>
                          {table.columns.map((key, index) => (
                            <td
                              className={`border-b border-gray-3 px-3 py-3 font-medium whitespace-nowrap group-last:border-b-0 ${lineItemStickyClass(index, 'td')}`}
                              key={`${rowIndex}-${key}`}
                            >
                              <span className='block truncate'>
                                {toDisplayValue(row?.[key])}
                              </span>
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            ))}

            {!forceSigning ? (
              <>
                <div className='flex w-fit gap-1 rounded-xl bg-gray-2 p-1'>
                  {tabs.map((item) => (
                    <button
                      className={`inline-flex h-8 items-center gap-2 rounded-lg px-3 text-[13px] font-medium transition-all active:scale-95 ${tab === item.key ? 'bg-surface-primary text-gray-13 shadow-sm ring-1 ring-gray-3' : 'text-gray-10 hover:bg-gray-4 hover:text-gray-12'}`}
                      key={item.key}
                      type='button'
                      onClick={() => {
                        setTab(item.key)
                        if (item.key === 'comments') {
                          void loadComments({ silent: false })
                        }
                        if (item.key === 'relatedDocs') {
                          void loadRelatedDocs({ silent: false })
                        }
                      }}
                    >
                      <DynamicIcon className='h-4 w-4' name={item.icon} />
                      {item.label} {item.count ? `(${item.count})` : ''}
                    </button>
                  ))}
                </div>

                <Card className='flex max-h-[min(52vh,480px)] min-h-[320px] flex-col overflow-hidden p-0'>
                  {tab === 'timeline' ? (
                    <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-5'>
                      {timelineLoading ? (
                        <div className='py-10 text-center text-[13px] font-semibold text-gray-10'>
                          {t`Loading timeline...`}
                        </div>
                      ) : timeline.length ? (
                        <div className='space-y-0'>
                          {timeline.map((item, index) => {
                            const isLast = index === timeline.length - 1
                            const prevItem =
                              index > 0 ? timeline[index - 1] : null
                            const isSameDate =
                              prevItem &&
                              formatDateOnly(item.createdAtUtc) ===
                                formatDateOnly(prevItem.createdAtUtc)
                            const displayTime = isSameDate
                              ? formatTimeOnly(item.createdAtUtc)
                              : formatDateTime(item.createdAtUtc)
                            const isCommentEvent =
                              item.eventType?.toLowerCase() === 'comment' ||
                              item.eventType
                                ?.toLowerCase()
                                .includes('comment') ||
                              item.title?.toLowerCase().includes('comment')

                            return (
                              <div
                                className='relative flex gap-3'
                                key={`${item.id || item.title}-${index}`}
                              >
                                {/* Icon + vertical line column */}
                                <div className='flex flex-col items-center'>
                                  <span
                                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${
                                      isCommentEvent
                                        ? 'bg-amber-3 text-amber-11 dark:bg-amber-4/30 dark:text-amber-10'
                                        : 'bg-blue-3 text-blue-11'
                                    }`}
                                  >
                                    <DynamicIcon
                                      className='h-4 w-4'
                                      name={
                                        eventIconMap[item.eventType || ''] ||
                                        (isCommentEvent
                                          ? 'messageSquare'
                                          : 'clock')
                                      }
                                    />
                                  </span>
                                  {!isLast && (
                                    <div className='w-px flex-1 bg-gray-5' />
                                  )}
                                </div>

                                {/* Content */}
                                <div className='min-w-0 pb-5'>
                                  <p className='text-[13px] text-gray-11'>
                                    <b className='font-semibold text-gray-12'>
                                      {item.title}
                                    </b>
                                    {item.description ? (
                                      <span
                                        className={
                                          isCommentEvent
                                            ? 'text-amber-11 dark:text-amber-10 font-medium'
                                            : 'text-gray-10'
                                        }
                                      >
                                        {': '}
                                        <b className='font-semibold'>{'"'}</b>
                                        <span
                                          className={
                                            isCommentEvent
                                              ? 'font-normal italic'
                                              : 'font-normal not-italic'
                                          }
                                        >
                                          {item.description}
                                        </span>
                                        <b className='font-semibold'>{'"'}</b>
                                      </span>
                                    ) : null}
                                  </p>
                                  <p className='mt-0.5 text-[12px] text-gray-9'>
                                    {[
                                      item.actorName || item.actorType,
                                      displayTime,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </p>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <NoDataState
                          description={t`No activity timeline is available for this document.`}
                          icon='clock'
                          title={t`No timeline found`}
                        />
                      )}
                    </div>
                  ) : null}

                  {tab === 'comments' ? (
                    <div className='flex min-h-0 flex-1 flex-col'>
                      <div
                        className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-5'
                        ref={commentsContainerRef}
                        onScroll={handleCommentsScroll}
                      >
                        {commentsLoadingMore ? (
                          <div className='py-4 text-center text-[12px] font-semibold text-gray-10'>
                            {t`Loading older comments...`}
                          </div>
                        ) : null}
                        {commentsLoading && comments.length === 0 ? (
                          <div className='py-10 text-center text-[13px] font-semibold text-gray-10'>
                            {t`Loading comments...`}
                          </div>
                        ) : (
                          <>
                            {commentsLoading && comments.length > 0 ? (
                              <div className='py-2 text-center text-[12px] font-semibold text-gray-10'>
                                {t`Loading comments...`}
                              </div>
                            ) : null}
                            {comments.length ? (
                              <div className='flex flex-col gap-2'>
                                {(() => {
                                  let lastDateHeader = ''
                                  return comments.map((item, index) => {
                                    const author =
                                      item.authorName ||
                                      item.author ||
                                      item.actorName ||
                                      t`User`
                                    const message =
                                      item.body ||
                                      item.message ||
                                      item.comment ||
                                      item.text ||
                                      ''
                                    const isMine =
                                      item.authorEmail === currentUserEmail ||
                                      item.authorName === currentUserEmail ||
                                      item.authorUserId === currentUserEmail

                                    let dateHeader = ''
                                    const dateStr =
                                      item.createdAtUtc || item.date
                                    let messageTime = ''

                                    if (dateStr) {
                                      const d = new Date(
                                        dateStr.endsWith('Z')
                                          ? dateStr
                                          : dateStr + 'Z',
                                      )
                                      if (!isNaN(d.getTime())) {
                                        messageTime = d.toLocaleTimeString(
                                          undefined,
                                          {
                                            hour: 'numeric',
                                            minute: '2-digit',
                                          },
                                        )

                                        const today = new Date()
                                        const yesterday = new Date(today)
                                        yesterday.setDate(
                                          yesterday.getDate() - 1,
                                        )

                                        const isSameDay = (
                                          d1: Date,
                                          d2: Date,
                                        ) =>
                                          d1.getFullYear() ===
                                            d2.getFullYear() &&
                                          d1.getMonth() === d2.getMonth() &&
                                          d1.getDate() === d2.getDate()

                                        if (isSameDay(d, today))
                                          dateHeader = t`Today`
                                        else if (isSameDay(d, yesterday))
                                          dateHeader = t`Yesterday`
                                        else {
                                          const diffTime = Math.abs(
                                            today.getTime() - d.getTime(),
                                          )
                                          const diffDays = Math.ceil(
                                            diffTime / (1000 * 60 * 60 * 24),
                                          )
                                          if (diffDays <= 7) {
                                            dateHeader = d.toLocaleDateString(
                                              undefined,
                                              { weekday: 'long' },
                                            )
                                          } else {
                                            dateHeader = d.toLocaleDateString(
                                              undefined,
                                              {
                                                day: 'numeric',
                                                month: 'short',
                                                year: 'numeric',
                                              },
                                            )
                                          }
                                        }
                                      }
                                    }

                                    const showDateHeader =
                                      dateHeader &&
                                      dateHeader !== lastDateHeader
                                    if (showDateHeader) {
                                      lastDateHeader = dateHeader
                                    }

                                    return (
                                      <div
                                        key={`${item.id || author}-${index}`}
                                      >
                                        {showDateHeader && (
                                          <div className='my-4 flex justify-center'>
                                            <span className='px-3 py-1 text-[12px] font-medium text-gray-10'>
                                              {dateHeader}
                                            </span>
                                          </div>
                                        )}
                                        <div
                                          className={`mb-1.5 flex gap-3 ${isMine ? 'justify-end' : 'justify-start'}`}
                                        >
                                          {!isMine && (
                                            <div className='flex flex-col justify-end pb-1'>
                                              <span className='flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-blue-3 text-[12px] font-semibold text-blue-11'>
                                                {author.charAt(0).toUpperCase()}
                                              </span>
                                            </div>
                                          )}

                                          <div
                                            className={`relative flex max-w-[75%] min-w-[100px] flex-col px-3 py-2 shadow-sm ${
                                              isMine
                                                ? 'rounded-2xl rounded-br-none border border-gray-3 bg-surface-primary text-gray-13'
                                                : 'rounded-2xl rounded-bl-none bg-gray-3 text-gray-13'
                                            }`}
                                          >
                                            <p className='text-amber-11 dark:text-amber-10 pb-1 text-[13px] leading-5 font-normal break-words whitespace-pre-wrap'>
                                              {message}
                                            </p>

                                            <div
                                              className={`mt-0.5 flex items-end gap-2 ${!isMine ? 'justify-between' : 'justify-end'}`}
                                            >
                                              {!isMine && (
                                                <span
                                                  className='max-w-[120px] truncate text-[10px] text-gray-9'
                                                  title={author}
                                                >
                                                  {author}
                                                </span>
                                              )}

                                              <span className='shrink-0 text-[10px] text-gray-9'>
                                                {messageTime}
                                              </span>
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    )
                                  })
                                })()}
                                <div ref={commentsEndRef} />
                              </div>
                            ) : (
                              <NoDataState
                                description={t`No comments are available for this document. Add the first comment to start collaboration.`}
                                icon='messageSquare'
                                title={t`No comments found`}
                              />
                            )}
                          </>
                        )}
                      </div>

                      <div className='shrink-0 border-t border-[var(--gray-3)] bg-surface p-4'>
                        <div className='flex items-center gap-3'>
                          <textarea
                            className='h-12 flex-1 resize-none rounded-xl border border-[var(--gray-4)] bg-surface px-4 py-3 text-[13px] font-medium text-[var(--gray-13)] transition-all outline-none placeholder:text-[var(--gray-8)] focus:border-[var(--primary-6)] focus:ring-1 focus:ring-[var(--primary-4)]'
                            placeholder={t`Add a comment...`}
                            rows={1}
                            value={commentText}
                            onChange={(event) =>
                              setCommentText(event.target.value)
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault()
                                saveComment()
                              }
                            }}
                          />

                          <Buttons
                            className='px-3 py-3'
                            color='primary'
                            icon='lucide:send'
                            size='sm'
                            variant='solid'
                            onClick={saveComment}
                          />
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {tab === 'relatedDocs' ? (
                    <div className='ez-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-5'>
                      <RelatedDocumentsFinder
                        documentId={id}
                        metadata={data}
                        repositoryId={repositoryId}
                        supplierName={data?.fileName}
                        attachedIds={
                          new Set(relatedDocs.map((d) => String(d.id)))
                        }
                        onLinkDocument={async (hit) => {
                          const sourceRepositoryId = String(
                            repositoryId || '',
                          ).trim()
                          const sourceItemId = String(id || '').trim()
                          const linkedRepositoryId = String(
                            hit.id?.repositoryId || repositoryId || '',
                          ).trim()
                          const linkedItemId = String(
                            hit.id?.itemId || '',
                          ).trim()
                          if (
                            !sourceRepositoryId ||
                            !sourceItemId ||
                            !linkedRepositoryId ||
                            !linkedItemId
                          ) {
                            throw new Error(
                              t`This result cannot be added to related documents.`,
                            )
                          }

                          const saved = await folderApi.saveRelatedDocuments(
                            sourceRepositoryId,
                            sourceItemId,
                            [
                              {
                                fileName: getSearchHitTitle(hit),
                                itemId: linkedItemId,
                                matchScore: (() => {
                                  const pct = (hit as { pct?: number }).pct
                                  return typeof pct === 'number' ? pct : 0
                                })(),
                                repositoryId: linkedRepositoryId,
                                repositoryName:
                                  hit.name && hit.name !== 'Main Repository'
                                    ? hit.name
                                    : '',
                              },
                            ],
                          )

                          if (
                            Array.isArray(saved.data) &&
                            saved.data.length > 0
                          ) {
                            applyRelatedDocs(saved)
                            return
                          }

                          await loadRelatedDocs({ silent: true })
                        }}
                      />
                      {relatedDocsLoading && relatedDocs.length === 0 ? (
                        <div className='py-10 text-center text-[13px] font-semibold text-gray-10'>
                          {t`Loading related documents...`}
                        </div>
                      ) : (
                        <>
                          {relatedDocsLoading && relatedDocs.length > 0 ? (
                            <div className='py-2 text-center text-[12px] font-semibold text-gray-10'>
                              {t`Loading related documents...`}
                            </div>
                          ) : null}
                          {relatedDocs.length ? (
                            <div className='space-y-2'>
                              {relatedDocs.map((item) => {
                                const sizeLabel = formatRelatedFileSize(
                                  item.fileSize,
                                )
                                const dateLabel = item.createdAtUtc
                                  ? formatUtcToLocalDateTime(
                                      item.createdAtUtc,
                                      '',
                                    )
                                  : ''
                                const repoName =
                                  item.repositoryName &&
                                  item.repositoryName !== 'Main Repository'
                                    ? item.repositoryName
                                    : 'Accounts Payable'
                                const secondary = [
                                  dateLabel,
                                  repoName || item.supplier || null,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')
                                const ext = String(
                                  item.fileType ||
                                    item.fileName.split('.').pop() ||
                                    'pdf',
                                )
                                  .replace(/^\./, '')
                                  .toLowerCase()

                                return (
                                  <div
                                    className='flex items-center gap-3 rounded-xl border border-gray-3 bg-surface-primary px-3 py-2.5 transition-colors hover:border-gray-5 hover:bg-gray-1'
                                    key={`${item.repositoryId}:${item.id}`}
                                  >
                                    <button
                                      className='flex min-w-0 flex-1 items-center gap-3 text-left'
                                      type='button'
                                      onClick={() => {
                                        onOpenRelatedDocument?.({
                                          id: item.id,
                                          repositoryId: item.repositoryId,
                                        })
                                      }}
                                    >
                                      <span className='flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--gray-3)] bg-[var(--gray-2)]'>
                                        <Icon
                                          className='size-5 shrink-0'
                                          name={getFileIcon(item.fileName)}
                                        />
                                      </span>
                                      <span className='min-w-0 flex-1'>
                                        <span className='flex min-w-0 flex-wrap items-baseline gap-x-1.5'>
                                          <b className='truncate text-[13px] font-semibold text-gray-13'>
                                            {item.fileName}
                                          </b>
                                          {sizeLabel ? (
                                            <span className='shrink-0 text-[12px] text-gray-9'>
                                              ({sizeLabel})
                                            </span>
                                          ) : ext ? (
                                            <span className='shrink-0 text-[12px] text-gray-9 uppercase'>
                                              {ext}
                                            </span>
                                          ) : null}
                                        </span>
                                        {secondary ? (
                                          <span className='mt-0.5 block truncate text-[12px] text-gray-9'>
                                            {secondary}
                                          </span>
                                        ) : null}
                                      </span>
                                    </button>

                                    {canDownload ? (
                                      <Tooltip
                                        content={t`Download`}
                                        position='top'
                                      >
                                        <button
                                          aria-label={t`Download`}
                                          className='inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-9 transition-all hover:bg-gray-3 hover:text-gray-12 active:scale-95'
                                          type='button'
                                          onClick={async (event) => {
                                            event.stopPropagation()
                                            try {
                                              const response =
                                                await fileApi.viewBinaryV6(
                                                  item.repositoryId,
                                                  item.id,
                                                  'attachment',
                                                )
                                              if (
                                                !(
                                                  response?.data instanceof Blob
                                                )
                                              ) {
                                                throw new Error(
                                                  toUiErrorMessage(
                                                    response?.error,
                                                    t`Unable to download file`,
                                                  ),
                                                )
                                              }
                                              const downloadUrl =
                                                URL.createObjectURL(
                                                  response.data,
                                                )
                                              const link =
                                                document.createElement('a')
                                              link.href = downloadUrl
                                              link.download =
                                                item.fileName || 'document'
                                              document.body.appendChild(link)
                                              link.click()
                                              link.remove()
                                              URL.revokeObjectURL(downloadUrl)
                                            } catch (exception: any) {
                                              showToast({
                                                message: toUiErrorMessage(
                                                  exception?.message ||
                                                    exception,
                                                  t`Unable to download file`,
                                                ),
                                                variant: 'error',
                                              })
                                            }
                                          }}
                                        >
                                          <DynamicIcon
                                            className='h-4 w-4'
                                            name='download'
                                          />
                                        </button>
                                      </Tooltip>
                                    ) : null}
                                    <Tooltip
                                      content={t`Remove from related`}
                                      position='top'
                                    >
                                      <button
                                        aria-label={t`Remove from related`}
                                        className='inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-gray-9 transition-all hover:bg-red-2 hover:text-red-11 active:scale-95 disabled:opacity-50'
                                        type='button'
                                        disabled={
                                          removingRelatedKey ===
                                          `${item.relatedRepositoryId || item.repositoryId}:${item.relatedItemId || item.id}`
                                        }
                                        onClick={(event) => {
                                          event.stopPropagation()
                                          void removeRelatedDoc(item)
                                        }}
                                      >
                                        {removingRelatedKey ===
                                        `${item.relatedRepositoryId || item.repositoryId}:${item.relatedItemId || item.id}` ? (
                                          <DynamicIcon
                                            className='h-4 w-4 animate-spin'
                                            name='spinner'
                                          />
                                        ) : (
                                          <DynamicIcon
                                            className='h-4 w-4'
                                            name='trash'
                                          />
                                        )}
                                      </button>
                                    </Tooltip>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <NoDataState
                              description={t`No related documents are linked with this file yet.`}
                              icon='paperclip'
                              title={t`Related documents not found`}
                            />
                          )}
                        </>
                      )}
                    </div>
                  ) : null}
                </Card>
              </>
            ) : null}
          </main>

          {isEditingMetadata || infoCards.length > 0 || ticketData ? (
            <aside
              className={`ez-detail-scroll min-w-0 ${
                forceSigning
                  ? 'space-y-3 overflow-y-auto pr-0 pb-0'
                  : 'space-y-4 overflow-y-auto pr-2 pb-6'
              }`}
            >
              {isEditingMetadata ? (
                <InlineMetadataEditPanel
                  error={metadataSaveError}
                  fields={metadataColumns}
                  formValues={metadataForm.formValues}
                  invalidKeys={metadataInvalidKeys}
                  saving={metadataForm.saving}
                  onChange={(key, value) => {
                    metadataForm.updateFieldValue(key, value)
                    if (metadataInvalidKeys.includes(key)) {
                      setMetadataInvalidKeys((previous) =>
                        previous.filter((item) => item !== key),
                      )
                    }
                  }}
                  onFieldFocus={(key) => {
                    setEditFocusKey(key)
                    setFieldFocusRequestId((previous) => previous + 1)
                  }}
                />
              ) : null}
              {!isEditingMetadata && ticketData ? (
                <Card className='overflow-hidden p-0' key='ticket-info'>
                  <h3 className='flex items-center gap-2 border-b border-gray-3 px-4 py-3 text-[15px] font-semibold text-gray-13'>
                    <DynamicIcon
                      className='h-4 w-4 text-blue-11'
                      name='fileText'
                    />
                    Request Information
                  </h3>
                  <div className='space-y-3 p-4'>
                    {ticketList.length > 1 ? (
                      // The file is in more than one workflow: one row per workflow;
                      // the open row shows that ticket's details below its name.
                      <div className='space-y-2'>
                        {ticketList.map((ticket, index) => {
                          const selected =
                            ticket.workflowInstanceId ===
                            ticketData.workflowInstanceId
                          const expanded = openTicketIds
                            ? openTicketIds.includes(ticket.workflowInstanceId)
                            : index === 0
                          // The full ticket (with history) for the selected one.
                          const details = selected
                            ? { ...ticket, ...ticketData }
                            : ticket
                          const pending = String(ticket.ticketStatus || '')
                            .toLowerCase()
                            .includes('pending')
                          return (
                            <div
                              key={ticket.workflowInstanceId}
                              className={cn(
                                'overflow-hidden rounded-lg border transition-colors',
                                expanded
                                  ? 'border-primary-6 bg-surface'
                                  : 'border-gray-3 bg-surface hover:border-gray-5',
                              )}
                            >
                              <button
                                aria-expanded={expanded}
                                type='button'
                                className={cn(
                                  'group flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary-6 focus-visible:ring-inset active:bg-gray-3',
                                  expanded ? 'bg-primary-2' : 'hover:bg-gray-2',
                                )}
                                onClick={() => {
                                  const current =
                                    openTicketIds ??
                                    ticketList
                                      .slice(0, 1)
                                      .map((item) => item.workflowInstanceId)
                                  setOpenTicketIds(
                                    expanded
                                      ? current.filter(
                                          (item) =>
                                            item !== ticket.workflowInstanceId,
                                        )
                                      : [...current, ticket.workflowInstanceId],
                                  )
                                  // The form card follows the last opened ticket.
                                  if (!expanded) setTicketData(ticket)
                                }}
                              >
                                <Tooltip
                                  content={ticket.ticketStatus || t`Completed`}
                                  position='top'
                                >
                                  <span className='relative flex size-2 shrink-0'>
                                    {pending ? (
                                      <span className='absolute inset-0 animate-ping rounded-full bg-orange-6' />
                                    ) : null}
                                    <span
                                      className={cn(
                                        'relative size-2 rounded-full',
                                        pending ? 'bg-orange-9' : 'bg-green-9',
                                      )}
                                    />
                                  </span>
                                </Tooltip>
                                <span
                                  className='min-w-0 flex-1 truncate text-[13px] font-semibold text-gray-13'
                                  title={ticket.workflowName || undefined}
                                >
                                  {ticket.workflowName || t`Workflow`}
                                </span>
                                {ticket.referenceNumber ? (
                                  <span className='shrink-0 rounded bg-primary-3 px-1.5 py-px text-[10px] font-semibold tracking-wide text-primary-11'>
                                    {ticket.referenceNumber}
                                  </span>
                                ) : null}
                                <span
                                  className={cn(
                                    'flex size-6 shrink-0 items-center justify-center rounded-md text-gray-10 transition-all duration-200 group-hover:bg-gray-4 group-hover:text-gray-12 group-active:scale-90',
                                    expanded && 'text-primary-11',
                                  )}
                                >
                                  <Icon
                                    name='lucide:chevron-down'
                                    className={cn(
                                      'size-4 transition-transform duration-300 ease-out',
                                      expanded
                                        ? 'rotate-180 group-hover:-translate-y-0.5'
                                        : 'group-hover:translate-y-0.5',
                                    )}
                                  />
                                </span>
                              </button>
                              {/* Grid rows 0fr -> 1fr animates the panel's height open and closed. */}
                              <div
                                aria-hidden={!expanded}
                                inert={!expanded}
                                className={cn(
                                  'grid transition-[grid-template-rows,opacity] duration-300 ease-out',
                                  expanded
                                    ? 'grid-rows-[1fr] opacity-100'
                                    : 'grid-rows-[0fr] opacity-0',
                                )}
                              >
                                <div className='min-h-0 overflow-hidden'>
                                  <div className='space-y-3 border-t border-gray-3 px-3 py-3'>
                                    {renderTicketDetails(details)}
                                  </div>
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ) : (
                      renderTicketDetails(ticketData)
                    )}
                  </div>
                </Card>
              ) : null}
              {(isEditingMetadata ? [] : withFormCard(infoCards, formCard)).map(
                (card) => (
                  <Card className='overflow-hidden p-0' key={card.id}>
                    <h3 className='flex items-center gap-2 border-b border-gray-3 px-4 py-3 text-[15px] font-semibold text-gray-13'>
                      <DynamicIcon
                        className='h-4 w-4 text-blue-11'
                        name={card.iconKey}
                      />
                      {card.title}
                    </h3>
                    <div>
                      {card.rows.map((row) => {
                        const rowKey = `${card.id}:${row.id ?? row.label}`
                        const fieldValue = getFieldDisplayValue(row.value)
                        const maskField = isSelectedPiiLabel(row.label)
                        const hasPdfMatch =
                          !maskField &&
                          Boolean(
                            fieldValue && matchedFieldValues.has(fieldValue),
                          )
                        const isActive = activeFieldKey === rowKey
                        const plainVal = toDisplayValue(row.value)
                        const maskedTail =
                          plainVal.length <= 3 ? plainVal : plainVal.slice(-3)
                        const canFocusField = Boolean(fieldValue) && !maskField
                        const focusField = () => {
                          if (!canFocusField) return
                          setActiveFieldKey(rowKey)
                          setFieldFocusRequestId((previous) => previous + 1)
                        }
                        return (
                          // A div (not a button) so the label / value text can
                          // be selected and copied like normal text.
                          <div
                            key={rowKey}
                            role={canFocusField ? 'button' : undefined}
                            tabIndex={canFocusField ? 0 : undefined}
                            className={`group flex w-full items-start gap-2 border-b border-gray-3 px-3.5 py-2.5 text-left transition-all outline-none select-text last:border-0 focus-visible:ring-2 focus-visible:ring-primary-6 ${
                              isActive
                                ? 'z-10 bg-gray-2 ring-1 ring-primary-5/30'
                                : 'hover:bg-gray-1'
                            } ${canFocusField ? 'cursor-pointer' : 'cursor-default'}`}
                            onClick={() => {
                              // Selecting text to copy shouldn't jump the preview.
                              const selection = window.getSelection()
                              if (selection && !selection.isCollapsed) return
                              focusField()
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== 'Enter' && event.key !== ' ') {
                                return
                              }
                              event.preventDefault()
                              focusField()
                            }}
                          >
                            {/* 1. OCR Icon Only with Tooltip (when the value is found in the PDF) */}
                            <span className='flex h-5 w-5 shrink-0 items-center justify-center pt-0.5'>
                              {hasPdfMatch ? (
                                <Tooltip
                                  content={t`Source: OCR Document`}
                                  position='top'
                                >
                                  <span className='inline-flex h-5 w-5 items-center justify-center rounded border border-[var(--teal-3)] bg-[var(--teal-1)] text-[var(--teal-9)] shadow-2xs transition-all hover:scale-105'>
                                    <ScanText className='h-3 w-3' />
                                  </span>
                                </Tooltip>
                              ) : null}
                            </span>

                            {/* 2. Label */}
                            <div className='min-w-0 flex-1 overflow-hidden pt-0.5 text-[13px] text-gray-10'>
                              <span
                                className='block truncate text-left hover:overflow-hidden hover:break-words hover:whitespace-normal'
                                title={row.label}
                              >
                                {row.label}
                              </span>
                            </div>

                            {/* 3. Value — truncated on one line; hover wraps in this column only */}
                            <div className='ml-auto max-w-[50%] min-w-0 shrink-0 overflow-hidden pt-0.5 text-right'>
                              {maskField ? (
                                <b
                                  aria-label={t`Redacted`}
                                  className='block font-mono text-[13px] font-semibold whitespace-nowrap text-gray-13'
                                >
                                  {`*****${maskedTail}`}
                                </b>
                              ) : row.table ? (
                                <span className='flex justify-end'>
                                  {row.table.length ? (
                                    <DynamicTableColumnCell
                                      rawVal={row.table}
                                      title={row.label}
                                    />
                                  ) : (
                                    <b className='text-[13px] font-semibold text-gray-13'>
                                      -
                                    </b>
                                  )}
                                </span>
                              ) : row.label.toLowerCase() === 'status' ? (
                                <StatusPill status={plainVal} />
                              ) : (
                                <b
                                  className='block w-full min-w-0 truncate text-right text-[13px] font-semibold text-gray-13 hover:overflow-hidden hover:break-words hover:whitespace-normal'
                                  title={plainVal}
                                >
                                  {plainVal}
                                </b>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </Card>
                ),
              )}
              {!isEditingMetadata &&
              onCompareVersions &&
              !isGuestShare &&
              !inviteToken &&
              repositoryId &&
              id ? (
                <VersionHistoryCard
                  fileName={data?.fileName || fileName}
                  itemId={id}
                  repositoryId={repositoryId}
                  siblings={versionSiblings}
                  onCompare={(leftId, rightId) =>
                    onCompareVersions({ leftId, rightId })
                  }
                  onOpenVersion={(version) =>
                    onOpenRelatedDocument?.({
                      id: version.id,
                      repositoryId: version.repositoryId,
                    })
                  }
                />
              ) : null}
              {!isEditingMetadata &&
              hasTicketForm &&
              (ticketForm.isLoading || ticketForm.isError) ? (
                <Card className='overflow-hidden p-0' key='ticket-form-state'>
                  <h3 className='flex items-center gap-2 border-b border-gray-3 px-4 py-3 text-[15px] font-semibold text-gray-13'>
                    <DynamicIcon
                      className='h-4 w-4 text-blue-11'
                      name='fileText'
                    />
                    {t`Form Details`}
                  </h3>
                  {ticketForm.isLoading ? (
                    <div aria-busy='true' className='divide-y divide-gray-3'>
                      {[0, 1, 2, 3, 4, 5].map((index) => (
                        <div
                          className='flex items-center justify-between gap-3 px-3.5 py-3'
                          key={index}
                        >
                          <Skeleton className='h-3.5 w-24' />
                          <Skeleton className='h-3.5 w-32' />
                        </div>
                      ))}
                    </div>
                  ) : ticketForm.isError ? (
                    <div className='flex flex-col items-center gap-3 px-6 py-8 text-center'>
                      <p className='text-[13px] font-medium text-gray-12'>
                        {t`We couldn't load the request form.`}
                      </p>
                      <Buttons
                        icon='tabler:refresh'
                        label={t`Retry`}
                        size='sm'
                        variant='outline'
                        onClick={ticketForm.retry}
                      />
                    </div>
                  ) : null}
                </Card>
              ) : null}
            </aside>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Exit Signing`}
        description={t`Are you sure you want to exit signing mode? Any unsaved signature placements will be lost.`}
        opened={confirmExitSigningOpen}
        title={t`Exit Signing`}
        variant='danger'
        onCancel={() => setConfirmExitSigningOpen(false)}
        onConfirm={() => {
          setConfirmExitSigningOpen(false)
          setIsSigning(false)
        }}
      />
    </div>
  )
}

function DummyDocumentPreview({
  fileName,
  fileType,
}: {
  fileName: string
  fileType: string
}) {
  const { t } = useLingui()

  return (
    <div className='flex h-full min-h-[560px] items-center justify-center bg-blue-3/30'>
      <div className='text-center'>
        <div className='mx-auto flex h-16 w-16 items-center justify-center rounded-xl border border-gray-3 bg-surface-primary shadow-sm'>
          <DynamicIcon className='h-8 w-8 text-red-8' name='fileText' />
        </div>
        <p className='mt-4 text-[14px] font-semibold text-gray-10'>
          {fileName}
        </p>
        <p className='mt-2 text-[12px] text-gray-10'>{t`${fileType} Viewer`}</p>
      </div>
    </div>
  )
}

function NoDataState({
  description,
  icon = 'paperclip',
  title,
}: {
  description: string
  icon?: string
  title: string
}) {
  return (
    <div className='flex min-h-[200px] items-center justify-center px-6 py-10 text-center'>
      <div className='max-w-[520px]'>
        <div className='mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-gray-3'>
          <div className='flex h-14 w-14 items-center justify-center rounded-full bg-surface-primary shadow-sm'>
            <DynamicIcon className='h-7 w-7 text-gray-10' name={icon} />
          </div>
        </div>
        <h3 className='mt-5 text-[16px] font-bold text-gray-13'>{title}</h3>
        <p className='mt-2 text-[14px] leading-6 text-gray-10'>{description}</p>
      </div>
    </div>
  )
}

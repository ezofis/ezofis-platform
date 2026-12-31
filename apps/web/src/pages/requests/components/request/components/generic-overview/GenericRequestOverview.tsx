import { useLingui } from '@lingui/react/macro'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { AttachmentItem } from '@/pages/requests/hooks/useAttachments'
import type { CommentItem } from '@/pages/requests/hooks/useComments'
import { getRepositoryById, uploadForOcr } from '@/api/v6/folder/folder'
import uploadAndIndexApi from '@/api/v6/uploadAndIndex'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import ScrollArea from '@/components/base/scroll-area/ScrollArea'
import showToast from '@/components/base/toast/showToast'
import DocumentPreviewViewer from '@/components/common/document-preview/DocumentPreviewViewer'
import PhonePaneTabs, {
  type PhonePane,
} from '@/components/common/PhonePaneTabs'
import folderApi from '@/pages/folders/api/folderApi'
import { DynamicIcon } from '@/pages/folders/components/icons'
import { resolveDocumentPreviewKind } from '@/pages/folders/utils/documentDetailsUtils'
import {
  buildMergedOcrFieldHints,
  buildRepoFieldHints,
  buildRepoMetadata,
  extractOcrText,
  mapOcrFieldsToModel,
  SYNTHETIC_FIELD_PREFIX,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import { resolveFormLayout } from '@/pages/requests/components/workflow-request/utils/formLayout'
import {
  attachmentToFormFileValue,
  getFirstFileUploadField,
  getFirstReceivedAttachment,
  getFormPanels,
  getLatestAttachment,
  getRecentDocumentAttachment,
  getWorkflowRepositoryId,
  hasStoredFileValue,
} from '@/pages/requests/components/workflow-request/utils/gmailFormAttachment'
import WorkflowFormRenderer from '@/pages/requests/components/workflow-request/WorkflowFormRenderer'
import useAgentRuns from '@/pages/requests/hooks/useAgentRuns'
import { useAttachmentPreviewUrl } from '@/pages/requests/hooks/useAttachmentPreviewUrl'
import { useHistory } from '@/pages/requests/hooks/useHistory'
import useRefreshOnStepChange from '@/pages/requests/hooks/useRefreshOnStepChange'
import { useStableRequestKey } from '@/pages/requests/hooks/useStableRequestKey'
import requestStore from '@/pages/requests/stores/useRequestStore'
import { showsFormDataTab } from '@/pages/requests/utils/emailRequest'
import { setFieldForAttachment } from '@/pages/requests/utils/fieldAttachmentMap'
import {
  planRepositoryFolderMetadata,
  uploadInstanceAttachment,
} from '@/pages/requests/utils/instanceAttachmentUpload'
import {
  applyDateFieldDefaults,
  applyFilenamePreFill,
  getFolderStructureFields,
  type RepositoryFieldSchema,
  toUploadMetadata,
} from '@/pages/requests/utils/repoFolderMetadata'
import {
  getStageEditableFieldIds,
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '@/pages/requests/utils/stageFormAccess'
import { isStageFormView } from '@/pages/requests/utils/stageFormView'
import {
  computeWorkflowStages,
  listWorkflowStages,
  type WorkflowStageStep,
} from '@/pages/requests/utils/workflow.utils'
import authUserStore from '@/stores/authUserStore'
import cn from '@/utils/cn'
import SubProcessPanel from '../../../sub-workflow/SubProcessPanel'
import GenericAgentDetail from '../agent-result/GenericAgentDetail'
import Attachments from '../sections/attachment/Attachments'
import Comments from '../sections/comment/Comments'
import History from '../sections/history/History'
import AgentDetailPlaceholder from './AgentDetailPlaceholder'
import AgentSummaryBoxes, {
  type AgentBlock,
  formatAgentDisplayLabel,
  getAgentResponseTabs,
  getMergedAgentBlocks,
  isRunCardType,
  isShownInRequestPage,
  orderBlocksByFlow,
} from './AgentSummaryBoxes'
import AttachmentEditAction from './AttachmentEditAction'
import AttachmentPreviewPanel from './AttachmentPreviewPanel'
import AttachmentSplitView from './AttachmentSplitView'
import { showsDocumentBesideForm } from './documentBesideForm'
import LeftViewerAttachmentStrip, {
  attachmentKeyOf,
} from './LeftViewerAttachmentStrip'
import SplitResizeHandle, {
  RIGHT_PANE_DEFAULT,
  RIGHT_PANE_DEFAULT_EMAIL,
  RIGHT_PANE_MAX,
  useRightPaneWidth,
} from './SplitResizeHandle'
import TaskRequirements from './TaskRequirements'

interface ChecklistItem {
  id: string
  label: string
  required: boolean
}

// A file picked through a form field, waiting on the indexing page so the
// uploader can review inherited / OCR values, fill blanks, and change
// existing fields before the file is posted.
interface PendingFieldUpload {
  baseMetadata: Record<string, string>
  fieldId: string
  file: File
  isFirstFile: boolean
  ocrFieldList?: { name?: string; type?: string | null; value?: string }[]
  ocrHints?: string[]
  ocrJson?: string
}

const overlayIndexingMetadata = (
  folderFields: RepositoryFieldSchema[],
  inherited: Record<string, string>,
  fromForm: Record<string, string>,
): Record<string, string> => {
  const next: Record<string, string> = {}
  for (const field of folderFields) {
    const formVal = String(
      fromForm[field.sqlColumnName] || fromForm[field.name] || '',
    ).trim()
    const inheritedVal = String(
      inherited[field.sqlColumnName] || inherited[field.name] || '',
    ).trim()
    next[field.sqlColumnName] = formVal || inheritedVal
  }
  return next
}

interface Props {
  // Fetched once at the Request level (so the header's attachment count and
  // this view's file-field display and Attachments panel all agree on the
  // same list instead of each fetching it separately).
  attachments: AttachmentItem[]
  formModel: Record<string, any>
  rawWorkflowData: any
  rightView: 'overview' | 'history' | 'attachments' | 'comments' | 'subProcess'
  selectedItem: any
  /**
   * Agent buttons (Re-run, Retry) only: false while the person may not run agents on this request. Unlike `viewOnly` it stays open while the
   * request sits on an agent step, because that is when a failed step needs them. Defaults to `viewOnly`.
   */
  agentViewOnly?: boolean
  /** True while the attachment list is still being fetched. */
  attachmentsLoading?: boolean
  // Manual User (INTERNAL_ACTOR) task requirements for the current stage,
  // owned/gated by Request.tsx before it lets the action buttons submit.
  checklistChecked?: Record<string, boolean>
  checklistItems?: ChecklistItem[]
  // Fetched once at the Request level, same reasoning as attachments above
  // — keeps the header's comment count and this panel in sync.
  comments?: CommentItem[]
  documentRequired?: boolean
  signatureConfirmed?: boolean
  userSignatureRequired?: boolean
  // Sent/Closed (or not assigned) — the form is display-only.
  viewOnly?: boolean
  /** Multi-form requests: wraps the request's form in one tab per connected form. */
  renderConnectedForms?: (firstForm: ReactNode) => ReactNode
  setRightView: (
    view: 'overview' | 'history' | 'attachments' | 'comments' | 'subProcess',
  ) => void
  onAttachmentsChanged?: () => void
  onChecklistToggle?: (id: string, checked: boolean) => void
  onCommentsChanged?: () => Promise<void>
  onFieldChange: (fieldId: string, value: any) => void
  onFieldsChange?: (patch: Record<string, any>) => void
  onSignatureToggle?: (confirmed: boolean) => void
  /** Workflow stages for the compact stage trail in the request header. */
  onStagesChange?: (stages: WorkflowStageStep[]) => void
  /** Called with true while a form file upload (OCR / indexing) is in progress. */
  onUploadingChange?: (uploading: boolean) => void
}

// Split layout tailored specifically for "Document Approval"
const DocumentApprovalSplitLayout = ({
  attachments,
  documentOnly = false,
  formModel,
  formNode,
  repositoryId,
  selectedItem,
  taskNode,
}: {
  attachments: AttachmentItem[]
  /** No form (document-only workflow): the document takes the whole page. */
  documentOnly?: boolean
  formModel?: Record<string, any>
  formNode: ReactNode
  repositoryId: string | number | undefined
  selectedItem: any
  taskNode: ReactNode
}) => {
  const { t } = useLingui()
  const firstAttachment =
    getFirstReceivedAttachment(attachments) || attachments[0]
  const [documentInfo, setDocumentInfo] = useState<any>(null)

  const [isApproversOpen, setIsApproversOpen] = useState(true)
  const [phonePane, setPhonePane] = useState<PhonePane>('details')
  const [isDocDetailsOpen, setIsDocDetailsOpen] = useState(true)

  const targetRepoId =
    firstAttachment?.repositoryId || repositoryId || selectedItem?.repositoryId
  const targetItemId =
    firstAttachment?.itemId || firstAttachment?.id || selectedItem?.itemId

  const previewAttachment = firstAttachment
    ? {
        ...firstAttachment,
        itemId: targetItemId,
        repositoryId: targetRepoId,
      }
    : selectedItem?.itemId || selectedItem?._localFileUrl
      ? {
          _localFileUrl: selectedItem?._localFileUrl,
          fileExtension:
            (
              selectedItem?.repositoryItem?.fileName ||
              selectedItem?._localFileName
            )
              ?.split('.')
              .pop() || 'pdf',
          fileName:
            selectedItem?.repositoryItem?.fileName ||
            selectedItem?.name ||
            selectedItem?._localFileName,
          itemId: selectedItem?.itemId,
          name:
            selectedItem?.repositoryItem?.fileName ||
            selectedItem?.name ||
            selectedItem?._localFileName,
          repositoryId: selectedItem?.repositoryId,
          type: selectedItem?._localFileType || undefined,
        }
      : null

  // This layout always shows the first received file, so the uploaded copy
  // stays on screen when its server copy arrives.
  const approvalRequestKey = useStableRequestKey([
    selectedItem?.itemId,
    selectedItem?.id,
    selectedItem?.requestId,
    selectedItem?.transactionId,
    selectedItem?.processId,
    selectedItem?.workflowInstanceId,
  ])
  const {
    isLoading: previewLoading,
    mimeType,
    previewUrl,
  } = useAttachmentPreviewUrl(previewAttachment as any, targetRepoId, {
    keepLocalPreview: true,
    request: {
      instanceId:
        selectedItem?.workflowInstanceId ||
        selectedItem?.instanceId ||
        selectedItem?.processId,
      workflowId: selectedItem?.workflowId,
    },
    requestKey: approvalRequestKey,
  })

  const previewFileName =
    previewAttachment?.fileName ||
    previewAttachment?.name ||
    (previewAttachment?.fileExtension
      ? `file.${previewAttachment.fileExtension}`
      : undefined)
  const previewKind = resolveDocumentPreviewKind(mimeType, previewFileName)
  useEffect(() => {
    if (!targetItemId || !targetRepoId) return
    let cancelled = false
    folderApi
      .getDocumentDetail(String(targetRepoId), String(targetItemId))
      .then((detail) => {
        if (!cancelled) setDocumentInfo(detail)
      })
      .catch((e) => console.error('Failed to fetch doc details', e))
    return () => {
      cancelled = true
    }
  }, [targetItemId, targetRepoId])

  return (
    <div className='flex h-full min-h-0 w-full flex-row overflow-hidden bg-[var(--gray-1)] max-md:flex-col'>
      {documentOnly ? null : (
        <PhonePaneTabs value={phonePane} onChange={setPhonePane} />
      )}
      <div
        className={cn(
          'relative flex h-full flex-col overflow-hidden bg-surface max-md:min-h-0 max-md:w-full max-md:flex-1',
          documentOnly
            ? 'min-w-0 flex-1'
            : 'w-[50%] max-w-[800px] min-w-[280px] shrink-0 border-r border-[var(--gray-3)]',
          !documentOnly && phonePane !== 'document' && 'max-md:hidden',
        )}
      >
        {documentOnly ? taskNode : null}
        {previewAttachment ? (
          <DocumentPreviewViewer
            fileName={previewFileName}
            fileUrl={previewUrl || null}
            isImage={previewKind === 'image' || previewKind === 'tiff'}
            isLoading={previewLoading}
            isPdf={previewKind === 'pdf'}
          />
        ) : (
          <div className='flex h-full items-center justify-center text-13 text-gray-9'>
            {t`No document attached`}
          </div>
        )}
      </div>

      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-5 overflow-hidden bg-[var(--gray-1)] p-4 max-md:min-h-0 max-md:p-3',
          phonePane !== 'details' && 'max-md:hidden',
          documentOnly && 'hidden',
        )}
      >
        <ScrollArea className='flex-1 pr-3.5' height='100%' type='always'>
          <div className='space-y-4 pb-4'>
            <div className='rounded-xl border border-gray-3 bg-surface-primary shadow-sm'>
              <button
                className='flex w-full items-center justify-between border-b border-gray-3 px-4 py-2.5 transition-colors hover:bg-gray-2'
                onClick={() => setIsApproversOpen(!isApproversOpen)}
              >
                <h2 className='flex items-center gap-2 text-sm font-semibold text-gray-13'>
                  <DynamicIcon className='h-4 w-4 text-blue-11' name='users' />
                  {t`Configure Approvers`}
                </h2>
                <DynamicIcon
                  className={`h-4 w-4 text-gray-10 transition-transform ${isApproversOpen ? 'rotate-180' : ''}`}
                  name='chevronDown'
                />
              </button>
              {isApproversOpen && (
                <div className='flex flex-col space-y-4 p-4'>
                  {taskNode}
                  {formNode}
                </div>
              )}
            </div>

            <div className='rounded-xl border border-gray-3 bg-surface-primary shadow-sm'>
              <button
                className='flex w-full items-center justify-between border-b border-gray-3 px-4 py-2.5 transition-colors hover:bg-gray-2'
                onClick={() => setIsDocDetailsOpen(!isDocDetailsOpen)}
              >
                <h2 className='flex items-center gap-2 text-sm font-semibold text-gray-13'>
                  <DynamicIcon
                    className='h-4 w-4 text-blue-11'
                    name='fileText'
                  />
                  {t`Document Details`}
                </h2>
                <DynamicIcon
                  className={`h-4 w-4 text-gray-10 transition-transform ${isDocDetailsOpen ? 'rotate-180' : ''}`}
                  name='chevronDown'
                />
              </button>
              {isDocDetailsOpen && (
                <div className='flex flex-col'>
                  {documentInfo?.infoCards?.flatMap(
                    (card: any) => card.rows || [],
                  ).length > 0 ? (
                    documentInfo.infoCards
                      .flatMap((card: any) => card.rows || [])
                      .map((row: any, idx: number) => (
                        <div
                          className='flex items-center justify-between border-b border-gray-2 px-5 py-3 last:border-b-0'
                          key={idx}
                        >
                          <span className='flex items-center gap-2 text-[12px] text-gray-9'>
                            <DynamicIcon
                              className='h-3.5 w-3.5 text-gray-8'
                              name='maximize'
                            />
                            {row.label}
                          </span>
                          <span className='max-w-[200px] truncate text-[13px] font-medium text-gray-12'>
                            {row.value || '-'}
                          </span>
                        </div>
                      ))
                  ) : (
                    <div className='px-5 py-4 text-center text-xs text-gray-9'>
                      {t`No document details available.`}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

const FORM_DATA_TAB = 'form_data'

const DocumentFormSplitLayout = ({
  agentViewOnly,
  attachments,
  attachmentsCount,
  attachmentsLoading = false,
  attachmentsNode,
  commentsCount,
  commentsNode,
  formDataNode,
  formModel,
  formNode,
  hiddenFieldIds,
  hideDocumentPane = false,
  historyNode,
  lineItemsNode,
  rawWorkflowData,
  readOnlyFieldIds,
  repositoryId,
  selectedItem,
  taskNode,
  viewOnly,
  onAttachmentsChanged,
  onFieldChange,
  onFieldsChange,
}: {
  agentViewOnly?: boolean
  attachments: AttachmentItem[]
  attachmentsCount?: number
  attachmentsLoading?: boolean
  attachmentsNode?: ReactNode
  commentsCount?: number
  commentsNode?: ReactNode
  // Workflow with "Show form on initiate": the form's values, shown in a Form
  // Data tab before Attachments. Left out for other workflows.
  formDataNode?: ReactNode
  formModel?: Record<string, any>
  formNode: ReactNode
  hiddenFieldIds?: Set<string>
  // No document on the ticket: leave out the document pane and its divider
  hideDocumentPane?: boolean
  historyNode?: ReactNode
  lineItemsNode?: ReactNode
  rawWorkflowData: any
  readOnlyFieldIds?: Set<string>
  repositoryId: string | number | undefined
  selectedItem: any
  taskNode: ReactNode
  viewOnly?: boolean
  onAttachmentsChanged?: () => void
  onFieldChange?: (fieldId: string, value: any) => void
  onFieldsChange?: (patch: Record<string, any>) => void
}) => {
  const { t } = useLingui()
  const viewerInstanceId =
    selectedItem?.workflowInstanceId ||
    selectedItem?.instanceId ||
    selectedItem?.processId ||
    selectedItem?.id ||
    ''
  // The viewer centres on the request's original file(s) (isOriginal). Older
  // data without the flag falls back to every attachment.
  const originalAttachments = useMemo(() => {
    const originals = attachments.filter((file) => file?.isOriginal === true)
    return originals.length > 0 ? originals : attachments
  }, [attachments])

  // Default left-pane doc: the original file — a real document when there is
  // one, otherwise the original itself (e.g. the inbound .eml).
  const recentDocument = useMemo(
    () =>
      getRecentDocumentAttachment(originalAttachments) ||
      getLatestAttachment(originalAttachments) ||
      originalAttachments[0],
    [originalAttachments],
  )

  const [viewerAttachmentKey, setViewerAttachmentKey] = useState(() =>
    attachmentKeyOf(recentDocument),
  )
  const knownAttachmentKeysRef = useRef<Set<string>>(new Set())
  // Around the document viewers, so Sign can place signatures inline.
  const viewerSurfaceRef = useRef<HTMLDivElement | null>(null)
  const hasSeededAttachmentKeysRef = useRef(false)
  const seededRequestIdentityRef = useRef('')
  const [newAttachmentKeys, setNewAttachmentKeys] = useState<Set<string>>(
    () => new Set(),
  )
  // Files uploaded while this request is open. Unlike newAttachmentKeys
  // (cleared once viewed), these stay in the viewer strip for the session.
  const [sessionAddedKeys, setSessionAddedKeys] = useState<Set<string>>(
    () => new Set(),
  )

  const requestIdentity = String(
    selectedItem?.itemId ||
      selectedItem?.id ||
      selectedItem?.requestId ||
      selectedItem?.transactionId ||
      '',
  )

  // Same request keeps the same key when ids arrive later (an upload starts as
  // a temporary request), so the viewer is not rebuilt when it is replaced.
  const stableRequestKey = useStableRequestKey([
    selectedItem?.itemId,
    selectedItem?.id,
    selectedItem?.requestId,
    selectedItem?.transactionId,
    selectedItem?.processId,
    selectedItem?.workflowInstanceId,
    selectedItem?.apAgentJobId ? `job-${selectedItem.apAgentJobId}` : undefined,
  ])
  // True once the user opened another file or a new upload was added, so the
  // viewer must follow the new file instead of keeping the first upload.
  const viewerFileChangedRef = useRef({ changed: false, key: stableRequestKey })
  if (viewerFileChangedRef.current.key !== stableRequestKey) {
    viewerFileChangedRef.current = { changed: false, key: stableRequestKey }
  }

  // Reset baseline when navigating to a different request.
  useEffect(() => {
    hasSeededAttachmentKeysRef.current = false
    knownAttachmentKeysRef.current = new Set()
    setNewAttachmentKeys(new Set())
    setSessionAddedKeys(new Set())
    setViewerAttachmentKey(attachmentKeyOf(recentDocument))
  }, [requestIdentity])

  // Seed existing docs on first load; only mark later arrivals as New.
  useEffect(() => {
    const keys = (attachments || []).map(attachmentKeyOf).filter(Boolean)

    if (!hasSeededAttachmentKeysRef.current) {
      // Wait until the initial attachment list arrives so open-time docs
      // are not falsely marked New.
      if (keys.length === 0) return
      knownAttachmentKeysRef.current = new Set(keys)
      hasSeededAttachmentKeysRef.current = true
      seededRequestIdentityRef.current = requestIdentity
      const stillExists = keys.includes(viewerAttachmentKey)
      if (!stillExists) {
        setViewerAttachmentKey(attachmentKeyOf(recentDocument))
      }
      return
    }

    const known = knownAttachmentKeysRef.current
    const added = keys.filter((key) => !known.has(key))
    // Keep previously known keys so removals/reordering do not re-flag New.
    for (const key of keys) known.add(key)

    if (added.length === 0) {
      const stillExists = keys.includes(viewerAttachmentKey)
      if (!stillExists) {
        setViewerAttachmentKey(attachmentKeyOf(recentDocument))
      }
      return
    }

    setNewAttachmentKeys((prev) => new Set([...prev, ...added]))
    setSessionAddedKeys((prev) => new Set([...prev, ...added]))
    // Open the file that was just uploaded, not the original.
    const addedSet = new Set(added)
    const addedFiles = attachments.filter((file) =>
      addedSet.has(attachmentKeyOf(file)),
    )
    const newestKey = attachmentKeyOf(
      getRecentDocumentAttachment(addedFiles) ||
        getLatestAttachment(addedFiles) ||
        addedFiles[addedFiles.length - 1],
    )
    if (newestKey) {
      viewerFileChangedRef.current.changed = true
      setViewerAttachmentKey(newestKey)
    }
  }, [attachments, recentDocument, viewerAttachmentKey])

  // A file that has just arrived is shown in the same render that lists it. The
  // effect above only records it afterwards, which cost one more render of this
  // large screen with the old file still on display.
  const pendingNewAttachment = (() => {
    if (!hasSeededAttachmentKeysRef.current) return null
    // Right after switching to another request the old baseline is still here.
    if (seededRequestIdentityRef.current !== requestIdentity) return null
    const known = knownAttachmentKeysRef.current
    const added = attachments.filter((file) => {
      const key = attachmentKeyOf(file)
      return Boolean(key) && !known.has(key)
    })
    if (!added.length) return null
    return (
      getRecentDocumentAttachment(added) ||
      getLatestAttachment(added) ||
      added[added.length - 1] ||
      null
    )
  })()
  const pendingNewAttachmentKey = pendingNewAttachment
    ? attachmentKeyOf(pendingNewAttachment)
    : ''

  // Viewer strip: original files plus anything uploaded during this visit,
  // so a freshly uploaded file shown in the viewer can be switched back to.
  const viewerStripAttachments = useMemo(
    () =>
      attachments.filter(
        (file) =>
          originalAttachments.includes(file) ||
          sessionAddedKeys.has(attachmentKeyOf(file)) ||
          (pendingNewAttachmentKey !== '' &&
            attachmentKeyOf(file) === pendingNewAttachmentKey),
      ),
    [
      attachments,
      originalAttachments,
      pendingNewAttachmentKey,
      sessionAddedKeys,
    ],
  )

  const viewerAttachment = useMemo(() => {
    if (!attachments.length) return recentDocument
    if (pendingNewAttachmentKey) {
      const arrived = attachments.find(
        (file) => attachmentKeyOf(file) === pendingNewAttachmentKey,
      )
      if (arrived) return arrived
    }
    return (
      attachments.find(
        (file) => attachmentKeyOf(file) === viewerAttachmentKey,
      ) ||
      recentDocument ||
      attachments[0]
    )
  }, [
    attachments,
    pendingNewAttachmentKey,
    recentDocument,
    viewerAttachmentKey,
  ])

  const handleSelectViewerAttachment = useCallback((file: AttachmentItem) => {
    const key = attachmentKeyOf(file)
    viewerFileChangedRef.current.changed = true
    setViewerAttachmentKey(key)
    if (!key) return
    setNewAttachmentKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])

  const agentBlocks: AgentBlock[] = useMemo(() => {
    const blocks = rawWorkflowData?.workflowJson?.blocks || []
    return orderBlocksByFlow(
      blocks.filter((b: any) => b.type && b.type.includes('AGENT')),
      rawWorkflowData,
    )
  }, [rawWorkflowData])

  // Generic Agent nodes (type AGENT): run records from the agent-runs endpoint.
  const hasGenericAgents = agentBlocks.some((b) => isRunCardType(b.type))
  const genericRuns = useAgentRuns(
    selectedItem?.workflowId || rawWorkflowData?.id,
    selectedItem?.workflowInstanceId || selectedItem?.processId,
    undefined,
    {
      enabled: hasGenericAgents,
      expectActivityId: isRunCardType(selectedItem?.stageType)
        ? selectedItem?.activityId
        : null,
      expectRun: isRunCardType(selectedItem?.stageType),
    },
  )
  useRefreshOnStepChange(selectedItem)
  const agentResponseTabs = useMemo(
    () =>
      getAgentResponseTabs(
        agentBlocks,
        selectedItem,
        rawWorkflowData,
        genericRuns.runsByActivity,
      ),
    [agentBlocks, genericRuns.runsByActivity, rawWorkflowData, selectedItem],
  )
  const agentResponseTabKey = agentResponseTabs.map((b) => b.id).join('|')
  const hasAgents = agentBlocks.length > 0
  // Status cards at the top only for agents with "Show agent on request page".
  const summaryAgentBlocks = useMemo(
    () => agentBlocks.filter(isShownInRequestPage),
    [agentBlocks],
  )
  const hasAgentResponseTabs = agentResponseTabs.length > 0

  const initialAgentId =
    agentResponseTabs[0]?.id ??
    agentBlocks.find(
      (b) =>
        String(b.type || '') !== 'DOCUMENT_GENERATE_AGENT' &&
        String(b.settings?.subtype || '').toUpperCase() !== 'DOCUMENT_GENERATE',
    )?.id ??
    null
  const [selectedAgentBlockId, setSelectedAgentBlockId] = useState<
    string | null
  >(initialAgentId)
  const [activeTab, setActiveTab] = useState(
    initialAgentId ? `agent:${initialAgentId}` : 'summary',
  )
  const prevAgentResponseTabKey = useRef('')
  // True once the person chose a tab themselves; a new agent result then no longer switches the tab for them.
  const userPickedTabRef = useRef(false)

  // When a new agent response arrives (or on first load), open that tab first.
  // Do not re-open agent tabs when the user navigates to Attachments/Comments/History.
  useEffect(() => {
    if (!hasAgentResponseTabs) return
    const newestId = agentResponseTabs[0]?.id
    if (!newestId) return
    const prevKey = prevAgentResponseTabKey.current
    const isFirstLoad = prevKey === ''
    const isNewResponse = prevKey !== agentResponseTabKey
    prevAgentResponseTabKey.current = agentResponseTabKey
    // A newer result opens its tab by itself, unless the person already picked a tab on purpose (then it only shows up in the tab bar).
    if (isFirstLoad || (isNewResponse && !userPickedTabRef.current)) {
      setSelectedAgentBlockId(newestId)
      setActiveTab(`agent:${newestId}`)
    }
  }, [agentResponseTabKey, agentResponseTabs, hasAgentResponseTabs])

  useEffect(() => {
    if (!selectedAgentBlockId) return
    const stillVisible = agentResponseTabs.some(
      (block) => block.id === selectedAgentBlockId,
    )
    if (stillVisible) return
    const fallbackId = agentResponseTabs[0]?.id
    if (!fallbackId) {
      setSelectedAgentBlockId(null)
      setActiveTab('summary')
      return
    }
    setSelectedAgentBlockId(fallbackId)
    setActiveTab(`agent:${fallbackId}`)
  }, [agentResponseTabs, selectedAgentBlockId])

  useEffect(() => {
    if (selectedAgentBlockId || !hasAgents) return
    if (selectedItem?.isProcessing) {
      const activeStage = selectedItem?.stage || selectedItem?.currentStage
      if (activeStage) {
        const matchingBlock = agentResponseTabs.find(
          (b) => b.settings?.label === activeStage,
        )
        if (matchingBlock) {
          setSelectedAgentBlockId(matchingBlock.id)
          setActiveTab(`agent:${matchingBlock.id}`)
        }
      }
    }
  }, [
    selectedItem?.isProcessing,
    selectedItem?.stage,
    selectedItem?.currentStage,
    selectedAgentBlockId,
    agentResponseTabs,
    hasAgents,
  ])

  const selectedAgentBlock = useMemo(() => {
    if (!selectedAgentBlockId) return null
    return agentBlocks.find((b) => b.id === selectedAgentBlockId) || null
  }, [selectedAgentBlockId, agentBlocks])
  // Earlier Agent nodes set to "show together with the next Agent step" appear as sections inside the selected node's tab.
  const mergedAgents = useMemo(
    () =>
      selectedAgentBlock
        ? getMergedAgentBlocks(
            selectedAgentBlock.id,
            agentBlocks,
            selectedItem,
            rawWorkflowData,
            genericRuns.runsByActivity,
          ).map((block) => ({
            block,
            run: genericRuns.runsByActivity[block.id],
            title: formatAgentDisplayLabel(block),
          }))
        : [],
    [
      agentBlocks,
      genericRuns.runsByActivity,
      rawWorkflowData,
      selectedAgentBlock,
      selectedItem,
    ],
  )

  const formDataTab = useMemo(
    () =>
      formDataNode
        ? { icon: 'tabler:forms', id: FORM_DATA_TAB, label: t`Form Data` }
        : null,
    [formDataNode, t],
  )

  const standardTabs = useMemo(
    () =>
      [
        { icon: 'tabler:file-text', id: 'summary', label: t`Extracted Data` },
        lineItemsNode
          ? {
              icon: 'tabler:layers-linked',
              id: 'line_items',
              label: t`Line Items`,
            }
          : null,
        formDataTab,
        {
          count: attachmentsCount,
          icon: 'tabler:paperclip',
          id: 'attachments',
          label: t`Attachments`,
        },
        {
          count: commentsCount,
          icon: 'tabler:message-circle',
          id: 'comments',
          label: t`Comments`,
        },
        { icon: 'tabler:history', id: 'history', label: t`History` },
      ].filter(Boolean) as Array<{
        count?: number
        icon: string
        id: string
        label: string
      }>,
    [attachmentsCount, commentsCount, formDataTab, lineItemsNode, t],
  )

  const tabs = useMemo(() => {
    if (!hasAgents) return standardTabs
    if (!hasAgentResponseTabs) return standardTabs
    const agentTabs = agentResponseTabs.map((block) => ({
      icon: block.icon || 'lucide:cpu',
      id: `agent:${block.id}`,
      label: formatAgentDisplayLabel(block),
    }))
    return [
      ...agentTabs,
      ...(formDataTab ? [formDataTab] : []),
      {
        count: attachmentsCount,
        icon: 'tabler:paperclip',
        id: 'attachments',
        label: t`Attachments`,
      },
      {
        count: commentsCount,
        icon: 'tabler:message-circle',
        id: 'comments',
        label: t`Comments`,
      },
      { icon: 'tabler:history', id: 'history', label: t`History` },
    ]
  }, [
    agentResponseTabs,
    attachmentsCount,
    commentsCount,
    formDataTab,
    hasAgentResponseTabs,
    hasAgents,
    standardTabs,
    t,
  ])

  const selectTab = (tabId: string) => {
    userPickedTabRef.current = true
    setActiveTab(tabId)
    if (tabId.startsWith('agent:')) {
      setSelectedAgentBlockId(tabId.slice('agent:'.length))
    } else {
      setSelectedAgentBlockId(null)
    }
  }

  const targetRepoId =
    viewerAttachment?.repositoryId || repositoryId || selectedItem?.repositoryId
  const targetItemId =
    viewerAttachment?.itemId || viewerAttachment?.id || selectedItem?.itemId

  // Until the attachment list arrives, the request's own item is not
  // necessarily the original file (for an email it can be one of its images).
  // Starting from it would download that file, throw it away and download the
  // real one a moment later, so wait for the list first.
  const [waitExpired, setWaitExpired] = useState(false)
  useEffect(() => {
    // Never wait forever if the list cannot be fetched.
    const timer = window.setTimeout(() => setWaitExpired(true), 8000)
    return () => window.clearTimeout(timer)
  }, [])
  const waitingForAttachments =
    attachmentsLoading &&
    attachments.length === 0 &&
    !waitExpired &&
    !selectedItem?._localFileUrl
  const previewAttachment = waitingForAttachments
    ? null
    : viewerAttachment
      ? {
          ...viewerAttachment,
          itemId: targetItemId,
          repositoryId: targetRepoId,
        }
      : selectedItem?.itemId || selectedItem?._localFileUrl
        ? {
            _localFileUrl: selectedItem?._localFileUrl,
            fileExtension:
              (
                selectedItem?.repositoryItem?.fileName ||
                selectedItem?._localFileName
              )
                ?.split('.')
                .pop() || 'pdf',
            fileName:
              selectedItem?.repositoryItem?.fileName ||
              selectedItem?.name ||
              selectedItem?._localFileName,
            itemId: selectedItem?.itemId,
            name:
              selectedItem?.repositoryItem?.fileName ||
              selectedItem?.name ||
              selectedItem?._localFileName,
            repositoryId: selectedItem?.repositoryId,
            type: selectedItem?._localFileType || undefined,
          }
        : null

  const {
    isLoading: previewLoading,
    mimeType: previewMimeType,
    previewUrl,
  } = useAttachmentPreviewUrl(previewAttachment as any, targetRepoId, {
    keepLocalPreview: !viewerFileChangedRef.current.changed,
    request: {
      instanceId: viewerInstanceId,
      workflowId: selectedItem?.workflowId || rawWorkflowData?.id,
    },
    requestKey: stableRequestKey,
  })

  const viewerFileName =
    previewAttachment?.fileName ||
    previewAttachment?.name ||
    (previewAttachment?.fileExtension
      ? `file.${previewAttachment.fileExtension}`
      : undefined)
  const viewerKind = resolveDocumentPreviewKind(previewMimeType, viewerFileName)
  // With the attachment strip on the left, the tab labels are centred in the
  // same-height bar so they line up with the strip's cards.
  const tabsCenteredOnStrip =
    summaryAgentBlocks.length === 0 && viewerStripAttachments.length > 1
  // Slider between the document and the agent view: the right side takes 30-100 % of the width.
  const defaultRightPct = /\.(eml|msg)$/i.test(viewerFileName ?? '')
    ? RIGHT_PANE_DEFAULT_EMAIL
    : RIGHT_PANE_DEFAULT
  const { rightPct, setRightPct } = useRightPaneWidth(defaultRightPct)
  const [phonePane, setPhonePane] = useState<PhonePane>('details')
  const splitRowRef = useRef<HTMLDivElement>(null)
  const leftHidden = rightPct >= RIGHT_PANE_MAX
  return (
    <div
      className='flex h-full min-h-0 w-full flex-row overflow-hidden bg-gray-1 max-md:flex-col'
      ref={splitRowRef}
    >
      {hideDocumentPane ? null : (
        <PhonePaneTabs value={phonePane} onChange={setPhonePane} />
      )}
      {hideDocumentPane ? null : (
        <>
          <div
            aria-hidden={leftHidden}
            style={{ width: `${100 - rightPct}%` }}
            className={cn(
              'relative flex h-full shrink-0 flex-col overflow-hidden bg-gray-1',
              leftHidden && 'invisible',
              'max-md:visible max-md:min-h-0 max-md:!w-full max-md:flex-1',
              phonePane !== 'document' && 'max-md:hidden',
            )}
          >
            <LeftViewerAttachmentStrip
              attachments={viewerStripAttachments}
              newAttachmentKeys={newAttachmentKeys}
              selectedKey={attachmentKeyOf(viewerAttachment)}
              onOpenAttachmentsTab={() => selectTab('attachments')}
              onSelect={handleSelectViewerAttachment}
            />
            <div
              className={cn(
                'min-h-0 flex-1 p-4',
                // Under the attachment strip, start level with the right pane's
                // tab content (p-3 inset) instead of leaving a larger gap.
                viewerStripAttachments.length > 1 && 'pt-3',
              )}
            >
              <div className='relative h-full min-h-0 overflow-hidden rounded-xl border border-gray-3 bg-surface shadow-2xs'>
                {!viewOnly && viewerAttachment ? (
                  <div className='absolute top-2 right-2 z-10'>
                    <AttachmentEditAction
                      attachment={viewerAttachment}
                      instanceId={viewerInstanceId}
                      surfaceRef={viewerSurfaceRef}
                      workflowId={rawWorkflowData?.id}
                      onSaved={(saved) => {
                        onAttachmentsChanged?.()
                        // Show the new version (the latest) in the viewer.
                        if (saved) handleSelectViewerAttachment(saved)
                      }}
                    />
                  </div>
                ) : null}
                {previewAttachment || waitingForAttachments ? (
                  <div
                    className='relative flex h-full w-full flex-col'
                    ref={viewerSurfaceRef}
                  >
                    <DocumentPreviewViewer
                      fileName={viewerFileName}
                      fileUrl={previewUrl || null}
                      isImage={viewerKind === 'image' || viewerKind === 'tiff'}
                      isLoading={previewLoading || waitingForAttachments}
                      isPdf={viewerKind === 'pdf'}
                    />
                  </div>
                ) : (
                  <div className='flex h-full items-center justify-center text-13 text-gray-9'>
                    {t`No document attached`}
                  </div>
                )}
              </div>
            </div>
          </div>

          <SplitResizeHandle
            containerRef={splitRowRef}
            defaultPct={defaultRightPct}
            rightPct={rightPct}
            onChange={setRightPct}
          />
        </>
      )}

      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--gray-1)] max-md:min-h-0',
          !hideDocumentPane && phonePane !== 'details' && 'max-md:hidden',
        )}
      >
        {summaryAgentBlocks.length > 0 && (
          <div className='px-4 pt-3 pb-2'>
            <AgentSummaryBoxes
              agentBlocks={summaryAgentBlocks}
              agentRuns={genericRuns.runsByActivity}
              requestData={selectedItem}
              workflow={rawWorkflowData}
            />
          </div>
        )}
        {/* Plain text tabs with a primary underline on the active one (same
            look as the Requests list tabs). Without agent cards above, the
            bar is the pane header, matching the left attachment strip height. */}
        <div
          className={cn(
            'no-scrollbar sticky top-0 z-10 shrink-0 scrollbar-none overflow-x-auto border-b border-[var(--gray-3)] bg-[var(--surface-primary)] px-4',
            summaryAgentBlocks.length > 0
              ? 'pt-1.5'
              : viewerStripAttachments.length > 1
                ? 'flex min-h-[60px] items-stretch'
                : // No strip on the left: the tab text starts level with the
                  // top of the viewer card (its p-4 inset).
                  'flex items-end pt-3',
          )}
        >
          <div
            className={cn(
              'flex min-w-0 flex-1 justify-between gap-4',
              tabsCenteredOnStrip ? 'items-stretch' : 'items-end',
            )}
          >
            <div
              className={cn(
                'no-scrollbar flex min-w-0 gap-6 overflow-x-auto',
                tabsCenteredOnStrip ? 'items-stretch' : 'items-end',
              )}
            >
              {tabs.map((tab) => (
                <button
                  aria-selected={activeTab === tab.id}
                  key={tab.id}
                  role='tab'
                  type='button'
                  className={cn(
                    'flex shrink-0 items-center border-b-2 text-13 font-medium whitespace-nowrap transition-colors outline-none focus-visible:underline active:scale-95',
                    tabsCenteredOnStrip ? 'pt-0.5' : 'pt-1 pb-3',
                    activeTab === tab.id
                      ? 'border-accent-primary text-gray-13'
                      : 'border-transparent text-gray-10 hover:border-primary-4 hover:text-gray-12',
                  )}
                  onClick={() => selectTab(tab.id)}
                >
                  {tab.label}
                  {'count' in tab && tab.count !== undefined
                    ? ` (${tab.count})`
                    : null}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
          {activeTab.startsWith('agent:') && selectedAgentBlock ? (
            <div className='flex min-h-0 min-w-0 flex-1 [scrollbar-gutter:stable] flex-col overflow-x-hidden overflow-y-scroll p-3'>
              {selectedAgentBlock.type === 'AGENT' ? (
                <GenericAgentDetail
                  agentBlock={selectedAgentBlock}
                  attachments={attachments}
                  isLoading={genericRuns.isLoading}
                  merged={mergedAgents}
                  rawWorkflowData={rawWorkflowData}
                  requestData={selectedItem}
                  run={genericRuns.runsByActivity[selectedAgentBlock.id]}
                  title={formatAgentDisplayLabel(selectedAgentBlock)}
                  viewOnly={agentViewOnly ?? viewOnly}
                  formView={{
                    formModel,
                    hiddenFieldIds,
                    readOnlyFieldIds,
                    onFieldChange,
                    onFieldsChange,
                  }}
                  onOpenAttachments={() => selectTab('attachments')}
                  onOpenForm={() => selectTab('summary')}
                />
              ) : (
                <AgentDetailPlaceholder
                  agentBlock={selectedAgentBlock}
                  attachments={attachments}
                  formModel={formModel}
                  hiddenFieldIds={hiddenFieldIds}
                  hideBack={hasAgentResponseTabs}
                  rawWorkflowData={rawWorkflowData}
                  readOnlyFieldIds={readOnlyFieldIds}
                  repositoryId={repositoryId}
                  requestData={selectedItem}
                  viewOnly={viewOnly}
                  onBack={() => {
                    setSelectedAgentBlockId(null)
                    setActiveTab(
                      hasAgentResponseTabs
                        ? `agent:${agentResponseTabs[0]?.id}`
                        : 'summary',
                    )
                  }}
                  onFieldChange={onFieldChange}
                  onFieldsChange={onFieldsChange}
                />
              )}
            </div>
          ) : activeTab === 'summary' ||
            (!hasAgents && activeTab === 'summary') ? (
            <div className='flex min-h-0 flex-1 flex-col overflow-y-auto p-4'>
              {taskNode}
              {formNode}
            </div>
          ) : activeTab === FORM_DATA_TAB && formDataNode ? (
            <div className='flex min-h-0 flex-1 flex-col overflow-y-auto p-4'>
              {taskNode}
              {formDataNode}
            </div>
          ) : activeTab === 'attachments' && attachmentsNode ? (
            // Attachments has no scroll of its own here (no onClose): this tab scrolls the list.
            <div className='flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-4 pb-4'>
              {attachmentsNode}
            </div>
          ) : activeTab === 'comments' && commentsNode ? (
            <div className='flex min-h-0 flex-1 flex-col px-4 pt-4 pb-0'>
              {commentsNode}
            </div>
          ) : activeTab === 'history' && historyNode ? (
            // History has no scroll of its own: this tab scrolls the list.
            <div className='flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-4 pb-4'>
              {historyNode}
            </div>
          ) : activeTab === 'line_items' && lineItemsNode ? (
            <div className='flex min-h-0 flex-1 flex-col space-y-6 overflow-y-auto p-4'>
              {lineItemsNode}
            </div>
          ) : (
            <div className='flex h-32 items-center justify-center text-sm text-[var(--gray-9)]'>
              {t`No data available yet.`}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// Generic (non-Accounts-Payable) request detail: the submitted form
// rendered editable with the same component used to compose it in New
// Request, always visible on the left; History/Attachments/Comments open
// as a right-side panel driven by the header's icon buttons (rightView),
// using the existing workflow-agnostic components for those. Opening or
// uploading a file swaps the whole area for AttachmentSplitView, matching
// the New Request compose layout.
const GenericRequestOverview = ({
  agentViewOnly,
  attachments,
  attachmentsLoading = false,
  checklistChecked = {},
  checklistItems = [],
  comments = [],
  documentRequired = false,
  formModel,
  rawWorkflowData,
  renderConnectedForms,
  rightView,
  selectedItem,
  signatureConfirmed = false,
  userSignatureRequired = false,
  viewOnly = false,
  setRightView,
  onAttachmentsChanged,
  onChecklistToggle,
  onCommentsChanged,
  onFieldChange,
  onFieldsChange,
  onSignatureToggle,
  onStagesChange,
  onUploadingChange,
}: Props) => {
  const { t } = useLingui()
  const wrapForm = (node: ReactNode) =>
    renderConnectedForms ? renderConnectedForms(node) : node
  const kanbanMissingFieldIds = requestStore(
    (state) => state.kanbanMissingFieldIds,
  )
  const storeSelectedItem = requestStore((state) => state.selectedItem)
  const missingMandatoryFieldIds = useMemo(
    () => new Set(kanbanMissingFieldIds || []),
    [kanbanMissingFieldIds],
  )

  const workflowId = rawWorkflowData?.id
  const instanceId =
    selectedItem?.workflowInstanceId ||
    selectedItem?.instanceId ||
    selectedItem?.processId ||
    selectedItem?.id ||
    ''
  const processId = selectedItem?.processId
  const repositoryId = rawWorkflowData?.repositoryId

  const isCompleted =
    Boolean(selectedItem?.isCompleted) ||
    Boolean(selectedItem?.completedAtUtc) ||
    Boolean(selectedItem?.completedAt) ||
    [
      'completed',
      'approved',
      'closed',
      'paid',
      'success',
      'succeeded',
    ].includes(
      String(selectedItem?.status || '')
        .toLowerCase()
        .trim(),
    )
  const currentActivityId = selectedItem?.activityId
    ? String(selectedItem.activityId)
    : undefined

  const { data: hookHistory = [] } = useHistory(
    workflowId,
    instanceId || processId,
    Boolean(workflowId && (instanceId || processId)),
  )

  const historyList = useMemo(() => {
    if (hookHistory && hookHistory.length > 0) return hookHistory
    if (Array.isArray(selectedItem?._history)) return selectedItem._history
    if (Array.isArray(selectedItem?.history)) return selectedItem.history
    return []
  }, [hookHistory, selectedItem?._history, selectedItem?.history])

  const panels = useMemo(
    () => getFormPanels(rawWorkflowData),
    [rawWorkflowData],
  )
  // A Document & Form ticket with no document at all (raised with the e-form).
  // While the list is still loading the split view keeps its own loader.
  const isFormOnlyTicket =
    !attachmentsLoading &&
    attachments.length === 0 &&
    !(selectedItem || storeSelectedItem)?._localFileUrl &&
    !(selectedItem || storeSelectedItem)?.itemId
  // Workflow set to Document & Form with "Show form on initiate": a request
  // raised with the e-form also gets a Form Data tab (before Attachments) with
  // the form's values. One raised by email does not.
  const showFormDataTab = useMemo(
    () => showsFormDataTab(rawWorkflowData, attachments, attachmentsLoading),
    [rawWorkflowData, attachments, attachmentsLoading],
  )

  // Form Settings → Form Layout (Classic / Single page), as on New Request.
  const formLayout = useMemo(
    () => resolveFormLayout(rawWorkflowData?.formJson),
    [rawWorkflowData?.formJson],
  )
  const workflowStages = useMemo(
    () =>
      computeWorkflowStages({
        currentActivityId,
        history: historyList,
        isCompleted,
        workflow: rawWorkflowData,
      }),
    [rawWorkflowData, historyList, currentActivityId, isCompleted],
  )

  // The header shows these as a compact trail instead of a full stage bar.
  useEffect(() => {
    onStagesChange?.(workflowStages)
  }, [onStagesChange, workflowStages])

  const missingRequiredLabels = useMemo(() => {
    if (!kanbanMissingFieldIds?.length) return []
    const byId = new Map<string, string>()
    panels.forEach((panel: any) => {
      ;(panel.fields || []).forEach((field: any) => {
        byId.set(
          String(field.id),
          String(field.label || field.name || field.id),
        )
      })
    })
    const labels: string[] = []
    const seen = new Set<string>()
    kanbanMissingFieldIds.forEach((id) => {
      const label = byId.get(id) || id
      if (seen.has(id) || seen.has(label)) return
      seen.add(id)
      seen.add(label)
      labels.push(label)
    })
    return labels
  }, [kanbanMissingFieldIds, panels])

  useEffect(() => {
    if (!kanbanMissingFieldIds?.length) return
    const timer = window.setTimeout(() => {
      const target = kanbanMissingFieldIds
        .map((id) =>
          document.querySelector(`[data-field-id="${CSS.escape(id)}"]`),
        )
        .find((node) => node instanceof HTMLElement)
      if (target instanceof HTMLElement) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 280)
    return () => window.clearTimeout(timer)
  }, [kanbanMissingFieldIds])

  // The current activity's block carries the Manual User (INTERNAL_ACTOR)
  // Security & Form Access settings authored in the workflow builder -
  // which fields this acting user can edit/see at this stage.
  const currentBlock = useMemo(() => {
    const activityId = selectedItem?.activityId
    if (!activityId) return null
    return (
      (rawWorkflowData?.workflowJson?.blocks || []).find(
        (b: any) => b.id === activityId,
      ) || null
    )
  }, [rawWorkflowData, selectedItem?.activityId])
  const blockSettings: Record<string, any> = currentBlock?.settings || {}

  const allFieldIds = useMemo(() => {
    const ids: string[] = []
    panels.forEach((panel: any) =>
      (panel.fields || []).forEach((f: any) => ids.push(String(f.id))),
    )
    return ids
  }, [panels])

  const currentUserId = String(authUserStore.getState().session?.id || '')

  const readOnlyFieldIds = useMemo(
    () => getStageReadOnlyFieldIds(blockSettings, allFieldIds, currentUserId),
    [blockSettings, allFieldIds, currentUserId],
  )

  const hiddenFieldIds = useMemo(
    () => getStageHiddenFieldIds(blockSettings, allFieldIds, currentUserId),
    [blockSettings, allFieldIds, currentUserId],
  )

  // Fields this stage explicitly opens for editing — they override a form
  // read-only setting/rule.
  const stageEditableFieldIds = useMemo(
    () => getStageEditableFieldIds(blockSettings, currentUserId),
    [blockSettings, currentUserId],
  )

  const summaryHiddenFieldIds = useMemo(() => {
    const ids = new Set(hiddenFieldIds || [])
    allFieldIds.forEach((id) => {
      const field = panels
        .flatMap((p: any) => p.fields || [])
        .find((f: any) => String(f.id) === id)
      if (field && (field.type === 'DYNAMIC_TABLE' || field.type === 'TABLE')) {
        ids.add(id)
      }
    })
    return ids
  }, [hiddenFieldIds, allFieldIds, panels])

  const lineItemsHiddenFieldIds = useMemo(() => {
    const ids = new Set(hiddenFieldIds || [])
    let hasLineItems = false
    allFieldIds.forEach((id) => {
      const field = panels
        .flatMap((p: any) => p.fields || [])
        .find((f: any) => String(f.id) === id)
      if (field && (field.type === 'DYNAMIC_TABLE' || field.type === 'TABLE')) {
        hasLineItems = true
      } else {
        ids.add(id)
      }
    })
    return { hasLineItems, ids }
  }, [hiddenFieldIds, allFieldIds, panels])

  const agentBlocks: AgentBlock[] = useMemo(() => {
    const blocks = rawWorkflowData?.workflowJson?.blocks || []
    return orderBlocksByFlow(
      blocks.filter(
        (b: any) =>
          b.type &&
          b.type.includes('AGENT') &&
          b.type !== 'FTP_AGENT' &&
          b.type !== 'CLASSIFICATION_AGENT',
      ),
      rawWorkflowData,
    )
  }, [rawWorkflowData])

  // Generic Agent nodes (type AGENT): run records from the agent-runs endpoint.
  const hasGenericAgents = agentBlocks.some((b) => isRunCardType(b.type))
  const genericRuns = useAgentRuns(
    selectedItem?.workflowId || rawWorkflowData?.id,
    selectedItem?.workflowInstanceId || selectedItem?.processId,
    undefined,
    {
      enabled: hasGenericAgents,
      expectActivityId: isRunCardType(selectedItem?.stageType)
        ? selectedItem?.activityId
        : null,
      expectRun: isRunCardType(selectedItem?.stageType),
    },
  )
  useRefreshOnStepChange(selectedItem)

  // Status cards at the top only for agents with "Show agent on request page".
  const summaryAgentBlocks = useMemo(
    () => agentBlocks.filter(isShownInRequestPage),
    [agentBlocks],
  )
  const showAgentProcess = summaryAgentBlocks.some((block) => {
    const type = String(block.type || '')
    const subtype = String(block.settings?.subtype || '').toUpperCase()
    return type !== 'DOCUMENT_GENERATE_AGENT' && subtype !== 'DOCUMENT_GENERATE'
  })

  const [selectedAgentBlockId, setSelectedAgentBlockId] = useState<
    string | null
  >(null)
  const selectedAgentBlock = useMemo(() => {
    if (!selectedAgentBlockId) return null
    return agentBlocks.find((b) => b.id === selectedAgentBlockId) || null
  }, [selectedAgentBlockId, agentBlocks])

  const showSidePanel = rightView !== 'overview'
  // A workflow that starts from a document and has no form: show the document,
  // not an empty form. Attachments / Comments / History stay in the header.
  const initiateUsingType = String(
    rawWorkflowData?.settings?.general?.initiateUsing?.type ||
      rawWorkflowData?.workflowJson?.settings?.general?.initiateUsing?.type ||
      '',
  ).toUpperCase()
  const isDocumentOnly =
    initiateUsingType === 'DOCUMENT' &&
    panels.length === 0 &&
    agentBlocks.length === 0

  const seededFileFieldRef = useRef('')

  useEffect(() => {
    const firstReceived = getFirstReceivedAttachment(attachments)
    const attachmentId =
      firstReceived?.itemId ?? firstReceived?.id ?? firstReceived?.fileId
    const seedKey =
      instanceId && attachmentId ? `${instanceId}:${attachmentId}` : ''
    if (!seedKey || seededFileFieldRef.current === seedKey) return

    const firstField = getFirstFileUploadField(panels)
    const fieldId = firstField?.id || firstField?.jsonId
    if (!fieldId) return

    const current = formModel[fieldId]
    if (hasStoredFileValue(current)) {
      const currentId = String(current.itemId || current.fileId || '')
      if (currentId === String(attachmentId) || current?.rawFile) {
        seededFileFieldRef.current = seedKey
        return
      }
    }

    const stored = attachmentToFormFileValue(
      firstReceived,
      getWorkflowRepositoryId(
        rawWorkflowData,
        repositoryId || selectedItem?.repositoryId,
      ),
    )
    if (!stored) return

    seededFileFieldRef.current = seedKey
    onFieldChange(fieldId, stored)
    setFieldForAttachment(instanceId, stored.itemId, fieldId)
  }, [
    attachments,
    formModel,
    instanceId,
    onFieldChange,
    panels,
    rawWorkflowData,
    repositoryId,
    selectedItem?.repositoryId,
  ])

  const [selectedAttachment, setSelectedAttachment] =
    useState<AttachmentItem | null>(null)
  // Full-screen file workspace (preview left, repository fields right) —
  // opened either by clicking an uploaded file or by picking a new one
  // through a form field.
  // Around the opened attachment's viewer, so Sign can place signatures inline.
  const splitViewerSurfaceRef = useRef<HTMLDivElement | null>(null)
  const [openedAttachment, setOpenedAttachment] =
    useState<AttachmentItem | null>(null)
  // Form file fields know only the stored file's item id. Open the matching
  // attachment row instead, so the workspace gets a real attachment (Edit
  // needs its id).
  const openAttachmentFromForm = useCallback(
    (file: AttachmentItem | null) => {
      if (!file) return setOpenedAttachment(null)
      const itemId = String(file.itemId ?? '').toLowerCase()
      const row =
        itemId && String(file.id ?? '').toLowerCase() === itemId
          ? attachments.find(
              (a) => String(a.itemId ?? '').toLowerCase() === itemId,
            )
          : undefined
      setOpenedAttachment(row ?? file)
    },
    [attachments],
  )
  const [pendingUpload, setPendingUpload] = useState<PendingFieldUpload | null>(
    null,
  )
  const [isUploading, setIsUploading] = useState(false)
  const [preparePhase, setPreparePhase] = useState<
    'extracting' | 'uploading' | null
  >(null)
  const [preparingFieldId, setPreparingFieldId] = useState<string | null>(null)
  const [folderFields, setFolderFields] = useState<RepositoryFieldSchema[]>([])
  const returnToFieldIdRef = useRef<string | null>(null)

  // Let the request header hold its action buttons while a file is still uploading.
  const isUploadBusy = isUploading || preparePhase !== null
  useEffect(() => {
    onUploadingChange?.(isUploadBusy)
    return () => onUploadingChange?.(false)
  }, [isUploadBusy, onUploadingChange])

  useEffect(() => {
    if (pendingUpload?.fieldId) {
      returnToFieldIdRef.current = String(pendingUpload.fieldId)
      return
    }
    const fieldId = returnToFieldIdRef.current
    if (!fieldId) return
    const timeoutId = window.setTimeout(() => {
      const node = document.querySelector(
        `[data-field-id="${CSS.escape(fieldId)}"]`,
      )
      node?.scrollIntoView({ block: 'center', inline: 'nearest' })
      returnToFieldIdRef.current = null
    }, 80)
    return () => window.clearTimeout(timeoutId)
  }, [pendingUpload])

  useEffect(() => {
    setSelectedAttachment(null)
  }, [rightView, selectedItem])

  // The repository's folder-structure schema — both panes of the split
  // view read from it.
  useEffect(() => {
    if (!repositoryId) return
    let cancelled = false
    getRepositoryById(String(repositoryId)).then((res) => {
      if (cancelled) return
      setFolderFields(getFolderStructureFields(res?.data?.fields || []))
    })
    return () => {
      cancelled = true
    }
  }, [repositoryId])

  const handleRequestUpload = useCallback(
    async (fieldId: string, file: File) => {
      if (!workflowId || !instanceId || !repositoryId) return
      setPreparePhase('extracting')
      setPreparingFieldId(fieldId)
      try {
        const isFirstFile = attachments.length === 0
        const uploadField = panels
          .flatMap((panel: any) => panel.fields || [])
          .find((f: any) => String(f.id) === String(fieldId))
        const ocrHints = buildMergedOcrFieldHints(
          buildRepoFieldHints(folderFields),
          panels,
          uploadField,
        )
        const { data: ocrData, error: ocrError } = await uploadForOcr(
          String(repositoryId),
          file,
          ocrHints,
        )
        if (ocrError) {
          console.warn('[uploadForOcr] OCR extraction warning:', ocrError)
        }

        setPreparePhase('uploading')

        const ocrPatch = mapOcrFieldsToModel(panels, ocrData?.ocrFieldList)
        for (const [id, value] of Object.entries(ocrPatch)) {
          if (id.startsWith(SYNTHETIC_FIELD_PREFIX)) continue
          if (String(id) === String(fieldId)) continue
          onFieldChange(id, value)
        }

        const existingItem = attachments.find((a) => a.itemId)
        const { baseMetadata } = await planRepositoryFolderMetadata(
          String(repositoryId),
          existingItem
            ? {
                itemId: existingItem.itemId,
                repositoryId: existingItem.repositoryId || repositoryId,
              }
            : undefined,
        )
        const formMeta = buildRepoMetadata(
          folderFields,
          panels,
          { ...formModel, ...ocrPatch },
          file.name,
        )
        const seeded = applyDateFieldDefaults(
          applyFilenamePreFill(
            overlayIndexingMetadata(folderFields, baseMetadata, formMeta),
            folderFields,
            file.name,
          ),
          folderFields,
        )

        if (folderFields.length === 0) {
          if (isFirstFile) {
            const { data, error } = await uploadAndIndexApi.uploadWithOcr({
              fields: ocrHints,
              file,
              metadata: formMeta,
              ocrFieldList: ocrData?.ocrFieldList,
              ocrJson: ocrData?.ocrJson,
              ocrText: extractOcrText(ocrData?.ocrJson),
              repositoryId: String(repositoryId),
            })
            if (error || !data) {
              showToast({
                message: t`Failed to upload the file.`,
                variant: 'error',
              })
              return
            }
            onFieldChange(fieldId, {
              fileId: data.fileId,
              fileName: file.name,
              ocrChecked: true,
              repositoryId: data.repositoryId || repositoryId,
            })
            return
          }

          const res = await uploadInstanceAttachment(
            workflowId,
            instanceId,
            repositoryId,
            file,
            seeded,
          )
          if (res.error) {
            showToast({
              message: t`Failed to upload the file.`,
              variant: 'error',
            })
          } else {
            const uploadedId =
              res.data?.itemId || res.data?.id || res.data?.fileId
            if (uploadedId) {
              setFieldForAttachment(instanceId, uploadedId, fieldId)
              onFieldChange(fieldId, {
                fileId: uploadedId,
                fileName: file.name,
                itemId: uploadedId,
                ocrChecked: true,
                repositoryId: res.data?.repositoryId || repositoryId,
              })
            }
            onAttachmentsChanged?.()
          }
          return
        }

        setPendingUpload({
          baseMetadata: seeded,
          fieldId,
          file,
          isFirstFile,
          ocrFieldList: ocrData?.ocrFieldList,
          ocrHints,
          ocrJson: ocrData?.ocrJson,
        })
      } finally {
        setPreparePhase(null)
        setPreparingFieldId(null)
      }
    },
    [
      attachments,
      folderFields,
      formModel,
      instanceId,
      panels,
      repositoryId,
      workflowId,
      onAttachmentsChanged,
      onFieldChange,
      t,
    ],
  )

  const handleConfirmUpload = async (values: Record<string, string>) => {
    if (!pendingUpload || !workflowId || !instanceId || !repositoryId) return
    setIsUploading(true)
    try {
      const metadata = toUploadMetadata(folderFields, values)

      if (pendingUpload.isFirstFile) {
        const { data, error } = await uploadAndIndexApi.uploadWithOcr({
          fields: pendingUpload.ocrHints,
          file: pendingUpload.file,
          metadata,
          ocrFieldList: pendingUpload.ocrFieldList,
          ocrJson: pendingUpload.ocrJson,
          ocrText: extractOcrText(pendingUpload.ocrJson),
          repositoryId: String(repositoryId),
        })
        if (error || !data) {
          showToast({
            message: t`Failed to upload the file.`,
            variant: 'error',
          })
          return
        }
        onFieldChange(pendingUpload.fieldId, {
          fileId: data.fileId,
          fileName: pendingUpload.file.name,
          ocrChecked: true,
          repositoryId: data.repositoryId || repositoryId,
        })
        setPendingUpload(null)
        onAttachmentsChanged?.()
        return
      }

      const res = await uploadInstanceAttachment(
        workflowId,
        instanceId,
        repositoryId,
        pendingUpload.file,
        metadata,
      )
      if (res.error) {
        showToast({ message: t`Failed to upload the file.`, variant: 'error' })
        return
      }
      const uploadedId = res.data?.itemId || res.data?.id || res.data?.fileId
      if (uploadedId) {
        setFieldForAttachment(instanceId, uploadedId, pendingUpload.fieldId)
        onFieldChange(pendingUpload.fieldId, {
          fileId: uploadedId,
          fileName: pendingUpload.file.name,
          itemId: uploadedId,
          ocrChecked: true,
          repositoryId: res.data?.repositoryId || repositoryId,
        })
      }
      setPendingUpload(null)
      onAttachmentsChanged?.()
    } finally {
      setIsUploading(false)
    }
  }

  const showIndexing = Boolean(pendingUpload || openedAttachment)

  return (
    <div className='relative flex h-full min-h-0 flex-1 overflow-hidden'>
      <div className='relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden'>
        <div
          aria-hidden={showIndexing}
          className={
            showIndexing
              ? 'pointer-events-none invisible absolute inset-0 flex h-full min-h-0 overflow-hidden'
              : 'flex h-full min-h-0 flex-1 overflow-hidden'
          }
        >
          {isStageFormView(blockSettings) ? (
            // Stage set to "Form View": the whole form, full width, nothing else.
            <ScrollArea className='flex-1' height='100%'>
              <div className='animate-in fade-in mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 pt-4 pb-6 duration-300'>
                <TaskRequirements
                  attachmentCount={attachments.length}
                  checklistChecked={checklistChecked}
                  checklistItems={checklistItems}
                  documentRequired={documentRequired}
                  signatureConfirmed={signatureConfirmed}
                  userSignatureRequired={userSignatureRequired}
                  onChecklistToggle={onChecklistToggle}
                  onSignatureToggle={onSignatureToggle}
                />
                {wrapForm(
                  <WorkflowFormRenderer
                    attachments={attachments}
                    currentActivityId={currentActivityId}
                    disableOwnScroll={true}
                    formModel={formModel}
                    hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                    hiddenFieldIds={hiddenFieldIds}
                    instanceId={instanceId}
                    layout={formLayout}
                    panels={panels}
                    preparePhase={preparePhase}
                    preparingFieldId={preparingFieldId}
                    readOnlyFieldIds={readOnlyFieldIds}
                    repositoryId={repositoryId}
                    stageEditableFieldIds={stageEditableFieldIds}
                    viewOnly={viewOnly}
                    workflowId={workflowId}
                    missingMandatoryFieldIds={
                      missingMandatoryFieldIds.size > 0
                        ? missingMandatoryFieldIds
                        : undefined
                    }
                    onFieldChange={onFieldChange}
                    onOpenAttachment={openAttachmentFromForm}
                    onRequestUpload={viewOnly ? undefined : handleRequestUpload}
                  />,
                )}
              </div>
            </ScrollArea>
          ) : isDocumentOnly ? (
            <DocumentApprovalSplitLayout
              attachments={attachments}
              formNode={null}
              repositoryId={repositoryId}
              selectedItem={selectedItem || storeSelectedItem}
              documentOnly
              taskNode={
                <TaskRequirements
                  attachmentCount={attachments.length}
                  checklistChecked={checklistChecked}
                  checklistItems={checklistItems}
                  documentRequired={documentRequired}
                  signatureConfirmed={signatureConfirmed}
                  userSignatureRequired={userSignatureRequired}
                  onChecklistToggle={onChecklistToggle}
                  onSignatureToggle={onSignatureToggle}
                />
              }
            />
          ) : rawWorkflowData?.name === 'Document Approval' ? (
            <DocumentApprovalSplitLayout
              attachments={attachments}
              formModel={formModel}
              repositoryId={repositoryId}
              selectedItem={selectedItem || storeSelectedItem}
              formNode={wrapForm(
                <WorkflowFormRenderer
                  attachments={attachments}
                  currentActivityId={currentActivityId}
                  disableOwnScroll={true}
                  formModel={formModel}
                  hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                  hiddenFieldIds={hiddenFieldIds}
                  hidePanels={true}
                  instanceId={instanceId}
                  layout={formLayout}
                  panels={panels}
                  preparePhase={preparePhase}
                  preparingFieldId={preparingFieldId}
                  readOnlyFieldIds={readOnlyFieldIds}
                  repositoryId={repositoryId}
                  stageEditableFieldIds={stageEditableFieldIds}
                  viewOnly={viewOnly}
                  workflowId={workflowId}
                  missingMandatoryFieldIds={
                    missingMandatoryFieldIds.size > 0
                      ? missingMandatoryFieldIds
                      : undefined
                  }
                  onFieldChange={onFieldChange}
                  onOpenAttachment={openAttachmentFromForm}
                  onRequestUpload={viewOnly ? undefined : handleRequestUpload}
                />,
              )}
              taskNode={
                <TaskRequirements
                  attachmentCount={attachments.length}
                  checklistChecked={checklistChecked}
                  checklistItems={checklistItems}
                  documentRequired={documentRequired}
                  signatureConfirmed={signatureConfirmed}
                  userSignatureRequired={userSignatureRequired}
                  onChecklistToggle={onChecklistToggle}
                  onSignatureToggle={onSignatureToggle}
                />
              }
            />
          ) : showsDocumentBesideForm(
              initiateUsingType,
              agentBlocks.length,
              attachments.length > 0 || attachmentsLoading,
            ) ? (
            <DocumentFormSplitLayout
              agentViewOnly={agentViewOnly}
              attachments={attachments}
              attachmentsCount={attachments.length}
              attachmentsLoading={attachmentsLoading}
              commentsCount={comments.length}
              formModel={formModel}
              hiddenFieldIds={hiddenFieldIds}
              // Raised with the e-form and no document: the tabs take the
              // full width instead of an empty document pane
              hideDocumentPane={isFormOnlyTicket}
              rawWorkflowData={rawWorkflowData}
              readOnlyFieldIds={readOnlyFieldIds}
              repositoryId={repositoryId}
              selectedItem={selectedItem || storeSelectedItem}
              viewOnly={viewOnly}
              attachmentsNode={
                <Attachments
                  canUpload={!viewOnly}
                  initialData={attachments}
                  instanceId={instanceId}
                  processId={processId}
                  repositoryId={repositoryId}
                  workflowId={workflowId}
                  enabled
                  onAttachmentsChanged={onAttachmentsChanged}
                  onSelect={setOpenedAttachment}
                />
              }
              commentsNode={
                <Comments
                  comments={comments}
                  instanceId={instanceId}
                  processId={processId}
                  refetch={onCommentsChanged}
                  workflowId={workflowId}
                  enabled
                />
              }
              formDataNode={
                showFormDataTab
                  ? // The form as filled in, laid out like the form view: its
                    // panels and layout, the form's own settings/rules first,
                    // then this stage's hidden/read-only fields on top.
                    wrapForm(
                      <WorkflowFormRenderer
                        attachments={attachments}
                        currentActivityId={currentActivityId}
                        disableOwnScroll={true}
                        formModel={formModel}
                        hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                        hiddenFieldIds={hiddenFieldIds}
                        instanceId={instanceId}
                        layout={formLayout}
                        panels={panels}
                        preparePhase={preparePhase}
                        preparingFieldId={preparingFieldId}
                        readOnlyFieldIds={readOnlyFieldIds}
                        repositoryId={repositoryId}
                        stageEditableFieldIds={stageEditableFieldIds}
                        viewOnly={viewOnly}
                        workflowId={workflowId}
                        missingMandatoryFieldIds={
                          missingMandatoryFieldIds.size > 0
                            ? missingMandatoryFieldIds
                            : undefined
                        }
                        onFieldChange={onFieldChange}
                        onOpenAttachment={openAttachmentFromForm}
                        onRequestUpload={
                          viewOnly ? undefined : handleRequestUpload
                        }
                      />,
                    )
                  : undefined
              }
              formNode={wrapForm(
                <WorkflowFormRenderer
                  attachments={attachments}
                  currentActivityId={currentActivityId}
                  disableOwnScroll={true}
                  formModel={formModel}
                  hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                  hiddenFieldIds={summaryHiddenFieldIds}
                  hidePanels={agentBlocks.length > 0}
                  instanceId={instanceId}
                  panels={panels}
                  preparePhase={preparePhase}
                  preparingFieldId={preparingFieldId}
                  presentation='extracted'
                  readOnlyFieldIds={readOnlyFieldIds}
                  repositoryId={repositoryId}
                  stageEditableFieldIds={stageEditableFieldIds}
                  viewOnly={viewOnly}
                  workflowId={workflowId}
                  missingMandatoryFieldIds={
                    missingMandatoryFieldIds.size > 0
                      ? missingMandatoryFieldIds
                      : undefined
                  }
                  onFieldChange={onFieldChange}
                  onOpenAttachment={openAttachmentFromForm}
                  onRequestUpload={viewOnly ? undefined : handleRequestUpload}
                />,
              )}
              historyNode={
                <History
                  instanceId={instanceId}
                  processId={processId}
                  workflowId={workflowId}
                  enabled
                  isCompleted={
                    selectedItem?.isCompleted ||
                    Boolean(selectedItem?.completedAtUtc) ||
                    Boolean(selectedItem?.completedAt) ||
                    ['completed', 'approved', 'closed', 'paid'].includes(
                      String(selectedItem?.status || '')
                        .toLowerCase()
                        .trim(),
                    )
                  }
                />
              }
              lineItemsNode={
                lineItemsHiddenFieldIds.hasLineItems ? (
                  <WorkflowFormRenderer
                    attachments={attachments}
                    currentActivityId={currentActivityId}
                    disableOwnScroll={true}
                    formModel={formModel}
                    hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                    hiddenFieldIds={lineItemsHiddenFieldIds.ids}
                    hidePanels={agentBlocks.length > 0}
                    instanceId={instanceId}
                    layout={formLayout}
                    panels={panels}
                    preparePhase={preparePhase}
                    preparingFieldId={preparingFieldId}
                    readOnlyFieldIds={readOnlyFieldIds}
                    repositoryId={repositoryId}
                    stageEditableFieldIds={stageEditableFieldIds}
                    viewOnly={viewOnly}
                    workflowId={workflowId}
                    missingMandatoryFieldIds={
                      missingMandatoryFieldIds.size > 0
                        ? missingMandatoryFieldIds
                        : undefined
                    }
                    onFieldChange={onFieldChange}
                    onOpenAttachment={openAttachmentFromForm}
                    onRequestUpload={viewOnly ? undefined : handleRequestUpload}
                  />
                ) : undefined
              }
              taskNode={
                <TaskRequirements
                  attachmentCount={attachments.length}
                  checklistChecked={checklistChecked}
                  checklistItems={checklistItems}
                  documentRequired={documentRequired}
                  signatureConfirmed={signatureConfirmed}
                  userSignatureRequired={userSignatureRequired}
                  onChecklistToggle={onChecklistToggle}
                  onSignatureToggle={onSignatureToggle}
                />
              }
              onAttachmentsChanged={onAttachmentsChanged}
              onFieldChange={onFieldChange}
              onFieldsChange={onFieldsChange}
            />
          ) : (
            <div className='flex min-w-0 flex-1 flex-col overflow-hidden'>
              {showAgentProcess && (
                <div className='px-6 pt-5 pb-1'>
                  <AgentSummaryBoxes
                    agentBlocks={summaryAgentBlocks}
                    agentRuns={genericRuns.runsByActivity}
                    requestData={selectedItem}
                    workflow={rawWorkflowData}
                  />
                </div>
              )}

              <ScrollArea className='flex-1' height='100%'>
                {selectedAgentBlock ? (
                  <div className='p-6 pt-2'>
                    {selectedAgentBlock.type === 'AGENT' ? (
                      <GenericAgentDetail
                        agentBlock={selectedAgentBlock}
                        attachments={attachments}
                        isLoading={genericRuns.isLoading}
                        rawWorkflowData={rawWorkflowData}
                        requestData={selectedItem}
                        run={genericRuns.runsByActivity[selectedAgentBlock.id]}
                        title={formatAgentDisplayLabel(selectedAgentBlock)}
                        viewOnly={agentViewOnly ?? viewOnly}
                        formView={{
                          formModel,
                          hiddenFieldIds,
                          readOnlyFieldIds,
                          onFieldChange,
                          onFieldsChange,
                        }}
                        onOpenAttachments={() => {
                          setSelectedAgentBlockId(null)
                          setRightView('attachments')
                        }}
                        onOpenForm={() => setSelectedAgentBlockId(null)}
                      />
                    ) : (
                      <AgentDetailPlaceholder
                        agentBlock={selectedAgentBlock}
                        attachments={attachments}
                        formModel={formModel}
                        hiddenFieldIds={hiddenFieldIds}
                        rawWorkflowData={rawWorkflowData}
                        readOnlyFieldIds={readOnlyFieldIds}
                        repositoryId={repositoryId}
                        requestData={selectedItem}
                        viewOnly={viewOnly}
                        onBack={() => setSelectedAgentBlockId(null)}
                        onFieldChange={onFieldChange}
                        onFieldsChange={onFieldsChange}
                      />
                    )}
                  </div>
                ) : (
                  <div
                    className={cn(
                      'flex flex-col',
                      agentBlocks.length > 0 && 'px-6 pt-4 pb-6',
                    )}
                  >
                    <TaskRequirements
                      attachmentCount={attachments.length}
                      checklistChecked={checklistChecked}
                      checklistItems={checklistItems}
                      documentRequired={documentRequired}
                      signatureConfirmed={signatureConfirmed}
                      userSignatureRequired={userSignatureRequired}
                      onChecklistToggle={onChecklistToggle}
                      onSignatureToggle={onSignatureToggle}
                    />
                    {/* {missingRequiredLabels.length > 0 ? (
                    <div className='mx-6 mt-3 rounded-lg border border-red-4 bg-red-1 px-3 py-2 text-12 font-medium text-red-11'>
                      {t`Please fill required field(s): ${missingRequiredLabels.join(', ')}`}
                    </div>
                  ) : null} */}
                    {wrapForm(
                      <WorkflowFormRenderer
                        attachments={attachments}
                        currentActivityId={currentActivityId}
                        disableOwnScroll={true}
                        formModel={formModel}
                        hasAttemptedSubmit={missingMandatoryFieldIds.size > 0}
                        hidePanels={agentBlocks.length > 0}
                        instanceId={instanceId}
                        layout={formLayout}
                        panels={panels}
                        preparePhase={preparePhase}
                        preparingFieldId={preparingFieldId}
                        readOnlyFieldIds={readOnlyFieldIds}
                        repositoryId={repositoryId}
                        stageEditableFieldIds={stageEditableFieldIds}
                        viewOnly={viewOnly}
                        workflowId={workflowId}
                        // Table controls are only held back when agent steps show
                        // them in their own detail view; a plain workflow has no
                        // other place to render them.
                        hiddenFieldIds={
                          agentBlocks.length > 0
                            ? summaryHiddenFieldIds
                            : hiddenFieldIds
                        }
                        missingMandatoryFieldIds={
                          missingMandatoryFieldIds.size > 0
                            ? missingMandatoryFieldIds
                            : undefined
                        }
                        onFieldChange={onFieldChange}
                        onOpenAttachment={openAttachmentFromForm}
                        onRequestUpload={
                          viewOnly ? undefined : handleRequestUpload
                        }
                      />,
                    )}
                  </div>
                )}
              </ScrollArea>
            </div>
          )}
        </div>

        {pendingUpload ? (
          <div className='flex h-full min-h-0 min-w-0 flex-1 overflow-hidden'>
            <AttachmentSplitView
              file={pendingUpload.file}
              folderFields={folderFields}
              isSubmitting={isUploading}
              metadata={pendingUpload.baseMetadata}
              repositoryId={repositoryId}
              title={pendingUpload.file.name}
              onClose={() => setPendingUpload(null)}
              onConfirm={handleConfirmUpload}
            />
          </div>
        ) : null}

        {openedAttachment && !pendingUpload ? (
          <div className='flex h-full min-h-0 min-w-0 flex-1 overflow-hidden'>
            <AttachmentSplitView
              attachment={openedAttachment}
              folderFields={folderFields}
              repositoryId={repositoryId}
              title={openedAttachment.name || t`Attachment`}
              viewerRef={splitViewerSurfaceRef}
              headerActions={
                viewOnly ? null : (
                  <AttachmentEditAction
                    attachment={openedAttachment}
                    instanceId={instanceId}
                    surfaceRef={splitViewerSurfaceRef}
                    workflowId={workflowId}
                    onSaved={(saved) => {
                      // The saved file is a new version (own attachment):
                      // open it so the latest version is the one selected.
                      setOpenedAttachment(saved ?? null)
                      onAttachmentsChanged?.()
                    }}
                  />
                )
              }
              onClose={() => setOpenedAttachment(null)}
            />
          </div>
        ) : null}
      </div>
      {showSidePanel && (
        <div className='flex h-full min-h-0 w-[380px] shrink-0 flex-col overflow-hidden border-l border-gray-3 bg-gray-1'>
          {rightView === 'history' && (
            <div className='flex h-full min-h-0 flex-col'>
              <div className='flex shrink-0 items-center justify-between border-b border-gray-3 px-3 py-2.5'>
                <span className='text-xs font-semibold text-gray-12'>
                  {t`History`}
                </span>
                <IconButton
                  ariaLabel={t`Close`}
                  icon='tabler:x'
                  size='sm'
                  variant='ghost'
                  onClick={() => setRightView('overview')}
                />
              </div>
              <div className='min-h-0 flex-1 overflow-y-auto px-4 py-4'>
                <History
                  instanceId={instanceId}
                  processId={processId}
                  workflowId={workflowId}
                  enabled
                  isCompleted={
                    selectedItem?.isCompleted ||
                    Boolean(selectedItem?.completedAtUtc) ||
                    Boolean(selectedItem?.completedAt) ||
                    ['completed', 'approved', 'closed', 'paid'].includes(
                      String(selectedItem?.status || '')
                        .toLowerCase()
                        .trim(),
                    )
                  }
                />
              </div>
            </div>
          )}
          {rightView === 'attachments' &&
            (selectedAttachment ? (
              <div className='flex h-full min-h-0 flex-col'>
                <AttachmentPreviewPanel
                  file={selectedAttachment}
                  repositoryId={repositoryId}
                  onBack={() => setSelectedAttachment(null)}
                />
              </div>
            ) : (
              <Attachments
                canUpload={!viewOnly}
                initialData={attachments}
                instanceId={instanceId}
                processId={processId}
                repositoryId={repositoryId}
                workflowId={workflowId}
                enabled
                onAttachmentsChanged={onAttachmentsChanged}
                onClose={() => setRightView('overview')}
                onSelect={setOpenedAttachment}
              />
            ))}
          {rightView === 'subProcess' && (
            <SubProcessPanel
              processId={instanceId}
              workflowId={workflowId}
              onClose={() => setRightView('overview')}
            />
          )}
          {rightView === 'comments' && (
            <Comments
              comments={comments}
              instanceId={instanceId}
              processId={processId}
              refetch={onCommentsChanged}
              workflowId={workflowId}
              enabled
              onClose={() => setRightView('overview')}
            />
          )}
        </div>
      )}
    </div>
  )
}

GenericRequestOverview.displayName = 'GenericRequestOverview'
export default GenericRequestOverview

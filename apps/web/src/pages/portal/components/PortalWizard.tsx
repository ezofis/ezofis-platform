import { useLingui } from '@lingui/react/macro'
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { PortalWorkflowViewFormat } from '@/pages/settings/helpers/portalConfigStorage'
import { uploadForOcr } from '@/api/v6/folder/folder'
import uploadAndIndexApi from '@/api/v6/uploadAndIndex'
import { getWorkflowRequestDraft } from '@/api/v6/workflowRequestDrafts'
import workflowsApiV6 from '@/api/v6/workflows'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Drawer from '@/components/base/Drawer'
import Icon from '@/components/base/icon/Icon'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import { getTableFieldErrors } from '@/pages/form-builder/helpers/runtimeValidation'
import { isFileColumnType } from '@/pages/form-builder/helpers/tableColumnFiles'
import DocumentFormUpload from '@/pages/requests/components/request/components/newrequest/DocumentFormUpload'
import { DOCUMENT_ACCEPT } from '@/pages/requests/components/request/components/newrequest/utils'
import {
  getFileIcon,
  getFileIconClasses,
} from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import CommentsPanel, {
  type LocalComment,
} from '@/pages/requests/components/workflow-request/components/CommentsPanel'
import CompactDropzone from '@/pages/requests/components/workflow-request/components/CompactDropzone'
import RepoFieldsPanel from '@/pages/requests/components/workflow-request/components/RepoFieldsPanel'
import UploadedFilePreview from '@/pages/requests/components/workflow-request/components/UploadedFilePreview'
import { readStartedInstanceId } from '@/pages/requests/components/workflow-request/hooks/useWorkflowForm'
import { buildStartWorkflowPayload } from '@/pages/requests/components/workflow-request/utils/buildStartWorkflowPayload'
import {
  applyDateFieldDefaultsToFormModel,
  applyFilenamePreFillToFormModel,
  buildFormFieldOcrHints,
  buildInitialFormModel,
  buildRepoFieldDescriptors,
  buildRepoFieldHints,
  buildRepoMetadata,
  extractOcrText,
  getDependentChildFieldIds,
  getFileExtension,
  getMissingMandatoryFieldIds,
  getMissingMandatoryFields,
  getRepoFieldValue,
  hydrateFormModel,
  mergeOcrFieldHints,
  stringifyFieldValue,
  syntheticFieldId,
  withoutRequestNumberMandatory,
} from '@/pages/requests/components/workflow-request/utils/fieldRendering'
import WorkflowFormRenderer from '@/pages/requests/components/workflow-request/WorkflowFormRenderer'
import {
  type TableUploadRequest,
  WorkflowNameContext,
  WorkflowRepositoryIdContext,
  WorkflowTableUploadContext,
} from '@/pages/requests/components/workflow-request/WorkflowNameContext'
import { useHeaderBudget } from '@/pages/requests/hooks/useMasterFormValue'
import {
  computeWorkflowStages,
  getStageTrail,
} from '@/pages/requests/utils/workflow.utils'
import {
  getStartStageHiddenFieldIds,
  getWorkflowInitiateType,
  offersFormOnInitiate,
} from '@/pages/requests/utils/workflow.utils'
import cn from '@/utils/cn'
import { getCurrentFormUser } from '@/utils/currentFormUser'
import type { PortalHeaderInfo } from './PortalShell'
import {
  formPanelSectionId,
  getInitiateNodeLabel,
  PORTAL_FORM_WRAPPER_CLASS,
  PORTAL_SECTION_DOCUMENT,
} from '../helpers/portalDetail'
import {
  type AnswerMap,
  applyOcrFieldListToAnswers,
  applyRepoMandatoryToFormPanels,
  buildPortalFormModel,
  getMissingPortalRequiredFields,
  isAnswerFilled,
  mergeExtractedAnswers,
  parseInboxFormData,
} from '../helpers/portalForm'
import {
  getPortalDocumentField,
  resolvePortalViewParts,
  startsWithUploadScreen,
} from '../helpers/portalViewFormat'
import {
  loadPortalWizard,
  type PortalWizardSource,
} from '../helpers/portalWizardLoad'
import { getStartActionLabel } from '../helpers/portalWorkflowAccess'
import {
  type DraftSaveStatus,
  usePortalDraftAutoSave,
} from '../hooks/usePortalDraftAutoSave'
import PortalDocumentUpload from './PortalDocumentUpload'
import { PortalDetailSkeleton } from './PortalLayoutSkeleton'
import { notifyPortalSuccess } from './PortalSuccessCelebration'

const MAX_FILE_SIZE = 10 * 1024 * 1024
const AP_POLL_ATTEMPTS = 12
const AP_POLL_MS = 10000

type PendingOcrFile = {
  file: File
  fileId?: string
  fileName: string
  ocrChecked: boolean
  ocrFieldList?: { name?: string; type?: string | null; value?: string }[]
  ocrJson?: string
  repositoryId: string
}

type PortalWizardProps = {
  // False on New Submission Only portals: there is no My Submissions list
  // there, so the "track it" hint is left out of the success message.
  // Default true.
  canTrackSubmissions?: boolean
  // Reopen this saved draft instead of starting a new submission
  draftId?: string
  // Portal the submission is made from (drafts are listed per portal)
  portalId?: string
  // Portal setting: Same as workflow, Document & Form, Form or Document
  viewFormat?: PortalWorkflowViewFormat
  workflowId: string
  workflowName?: string
  onCancel?: () => void
  onChromeChange?: (
    chrome: {
      // True once there is something typed or saved to throw away
      canDiscard: boolean
      canSubmit: boolean
      // Auto-save state, shown as the draft icon in the top bar
      draftStatus: DraftSaveStatus
      // Initiated by a form (not a document / document form)
      isFormInitiated: boolean
      stageLabel?: string
      submitLabel: string
      submitting: boolean
      title: string
      onDiscard: () => Promise<void>
      onOpenPanel?: (panel: 'attachments' | 'comments') => void
      onSubmit: () => void
    } | null,
  ) => void
  onCountsChange?: (counts: { attachments: number; comments: number }) => void
  // The draft was deleted: the parent starts a blank form
  onDiscarded?: () => void
  /** Stage trail and budget shown in the portal header. */
  onHeaderInfoChange?: (info: PortalHeaderInfo | null) => void
  onSubmitted: () => void
}

const FILE_FIELD_TYPES = new Set(['FILE_UPLOAD', 'IMAGE_UPLOAD'])
const TABLE_FIELD_TYPES = new Set(['TABLE', 'DYNAMIC_TABLE'])
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The start-workflow response may arrive as a JSON string or nest the
// request number under items/data.
const readRequestNo = (data: unknown): string | null => {
  let record: any = data
  if (typeof record === 'string') {
    try {
      record = JSON.parse(record)
    } catch {
      return null
    }
  }
  const requestNo =
    record?.requestNo ||
    record?.items?.[0]?.requestNo ||
    record?.data?.requestNo
  return requestNo ? String(requestNo) : null
}

const PortalWizard = ({
  canTrackSubmissions = true,
  draftId,
  portalId,
  viewFormat,
  workflowId,
  workflowName,
  onCancel,
  onChromeChange,
  onCountsChange,
  onDiscarded,
  onHeaderInfoChange,
  onSubmitted,
}: PortalWizardProps) => {
  const { t } = useLingui()
  // Notes for the approver, posted to the request once it is created (same as
  // the in-app new request's Comments panel)
  const [comments, setComments] = useState<LocalComment[]>([])
  const [commentDraft, setCommentDraft] = useState('')
  const [source, setSource] = useState<PortalWizardSource | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null)
  const [answers, setAnswers] = useState<AnswerMap>({})
  const [fieldError, setFieldError] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [extraFiles, setExtraFiles] = useState<File[]>([])
  const [processing, setProcessing] = useState(false)
  const [processingText, setProcessingText] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [apInstanceId, setApInstanceId] = useState<string | null>(null)
  const [apRequestNo, setApRequestNo] = useState<string | null>(null)
  const [primaryPending, setPrimaryPending] = useState<PendingOcrFile | null>(
    null,
  )
  const [extraPending, setExtraPending] = useState<PendingOcrFile[]>([])
  const [staging, setStaging] = useState(false)
  const [attemptedSubmit, setAttemptedSubmit] = useState(false)
  // Document view hides the form; it comes back when required fields are left
  const [revealForm, setRevealForm] = useState(false)
  // "Open the form" was chosen on the upload screen
  const [usingForm, setUsingForm] = useState(false)
  // Attachments / Comments drawer, opened from the portal top bar
  const [openPanel, setOpenPanel] = useState<'attachments' | 'comments' | null>(
    null,
  )
  const [preparingFieldId, setPreparingFieldId] = useState<string | null>(null)
  // Set by the user's first key press or click in the form (see auto-save)
  const [userEdited, setUserEdited] = useState(false)
  // The draft this submission auto-saves to: the one reopened, or a new id
  const [activeDraft, setActiveDraft] = useState<{
    id: string
    version: number
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError('')
    setActiveDraft(null)
    setUserEdited(false)
    void Promise.all([
      loadPortalWizard(workflowId, workflowName),
      draftId ? getWorkflowRequestDraft(draftId) : Promise.resolve(null),
    ])
      .then(([result, savedDraft]) => {
        if (cancelled) return
        const restored =
          savedDraft?.data && savedDraft.data.status === 'DRAFT'
            ? savedDraft.data
            : null
        if (draftId && !restored) {
          showToast({
            message: t`This draft is no longer available. Starting a new submission.`,
            variant: 'info',
          })
        }
        setSource(result)
        setRevealForm(false)
        // A reopened draft goes back to its form where the form can be opened
        // on its own. Otherwise it asks for the document again (not saved).
        setUsingForm(Boolean(restored) && offersFormOnInitiate(result.workflow))
        // Seed the form's configured defaults (user email/name, today's date,
        // single-option selects, table starting rows, calculated fields) the
        // same way the in-app new request does.
        const seeded = hydrateFormModel(result.panels, null, {
          formRules: result.formRules,
          initialDefaults: buildInitialFormModel(result.panels),
        })
        // A reopened draft brings back what the user typed, over the defaults
        setAnswers(
          restored
            ? { ...seeded, ...(restored.formValues as AnswerMap) }
            : seeded,
        )
        setActiveDraft(
          restored
            ? { id: restored.id, version: restored.version }
            : { id: crypto.randomUUID(), version: 0 },
        )
        setFiles([])
        setExtraFiles([])
        setComments([])
        setCommentDraft('')
        setApInstanceId(null)
        setApRequestNo(null)
        setPrimaryPending(null)
        setExtraPending([])
        setAttemptedSubmit(false)
        setPreparingFieldId(null)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        setLoadError(
          error instanceof Error
            ? error.message
            : t`Unable to load this workflow form.`,
        )
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [draftId, t, workflowId, workflowName])

  const panels = useMemo(() => source?.panels || [], [source])
  const hasUploadScreen = Boolean(
    source &&
    startsWithUploadScreen(
      viewFormat,
      source.workflow,
      source.isAccountsPayable,
    ),
  )
  // "Open the form" on the upload screen behaves as the Form view
  const startedWithForm = hasUploadScreen && usingForm
  // As in the app, removing the document brings the upload screen back
  const showStartScreen = hasUploadScreen && !usingForm && files.length === 0
  const canOpenForm = Boolean(source && offersFormOnInitiate(source.workflow))
  // Same rule as the in-app new request: the document upload is only for
  // workflows that start from a document (plus Accounts Payable invoices).
  // Other forms keep their file fields inline and use Attachments below.
  // The portal's Workflow View Format can override it for this portal only.
  const viewParts = useMemo(
    () =>
      source
        ? resolvePortalViewParts(
            startedWithForm ? 'FORM' : viewFormat,
            source.workflow,
            source.isAccountsPayable,
          )
        : { showDocument: false, showForm: true },
    [source, startedWithForm, viewFormat],
  )
  const needsDocumentSection = viewParts.showDocument
  // The file field filled from the document upload, when the form has just one.
  // Accounts Payable treats every file field as the invoice.
  const documentField = useMemo(
    () =>
      needsDocumentSection && !source?.isAccountsPayable
        ? getPortalDocumentField(panels)
        : null,
    [needsDocumentSection, panels, source?.isAccountsPayable],
  )

  // Auto-save what the user types as a draft, so they can leave and come back
  const draftSave = usePortalDraftAutoSave({
    draftId: activeDraft?.id ?? null,
    enabled: Boolean(source) && !loading,
    initialVersion: activeDraft?.version ?? 0,
    portalId,
    userEdited,
    values: answers,
    workflowId: source?.workflowId || workflowId,
  })
  const showFormSections = viewParts.showForm || revealForm
  const documentTitle = source?.isAccountsPayable
    ? source.fileFields[0]?.label || t`Invoice`
    : String(documentField?.label || t`Document`)

  // Fields the workflow's start step hides from the initiator
  const stageHiddenFieldIds = useMemo(
    () =>
      source
        ? getStartStageHiddenFieldIds(
            source.workflow,
            panels,
            getCurrentFormUser().id,
          )
        : new Set<string>(),
    [panels, source],
  )

  const hiddenFileFieldIds = useMemo(() => {
    const stageHidden = stageHiddenFieldIds
    if (!needsDocumentSection) {
      return stageHidden.size > 0 ? stageHidden : undefined
    }
    const ids = new Set<string>(stageHidden)
    const addField = (field: { id?: unknown; jsonId?: unknown }) => {
      if (field.id) ids.add(String(field.id))
      if (field.jsonId) ids.add(String(field.jsonId))
    }
    if (!source?.isAccountsPayable) {
      if (documentField) addField(documentField)
      return ids.size > 0 ? ids : undefined
    }
    source.fileFields.forEach(addField)
    panels.forEach((panel) => {
      ;(panel.fields || []).forEach(
        (field: { id?: string; jsonId?: string; type?: string }) => {
          if (!FILE_FIELD_TYPES.has(String(field.type || '').toUpperCase())) {
            return
          }
          addField(field)
        },
      )
    })
    return ids
  }, [documentField, needsDocumentSection, panels, source, stageHiddenFieldIds])

  const repositoryFields = useMemo(
    () => source?.repositoryFields || [],
    [source?.repositoryFields],
  )
  const repoFieldHints = useMemo(
    () => buildRepoFieldHints(repositoryFields),
    [repositoryFields],
  )
  const ocrFieldHints = useMemo(() => {
    const fileFields = (source?.panels || []).flatMap(
      (panel: any) => panel.fields || [],
    )
    return mergeOcrFieldHints(
      repoFieldHints,
      ...fileFields.map((field: any) =>
        buildFormFieldOcrHints(
          source?.panels || [],
          field?.settings?.validation?.assignOtherControls,
        ),
      ),
    )
  }, [repoFieldHints, source?.panels])
  // A table file column indexes each file through the file viewer, which asks
  // for the repository's own mandatory fields there. Those fields are not
  // form fields, so they are not added to the form or required on submit.
  const hasTableFileColumns = useMemo(
    () =>
      (source?.panels || []).some((panel: any) =>
        (panel.fields || []).some(
          (field: any) =>
            TABLE_FIELD_TYPES.has(String(field.type || '').toUpperCase()) &&
            (field.settings?.specific?.tableColumns || []).some((col: any) =>
              isFileColumnType(col?.type),
            ),
        ),
      ),
    [source?.panels],
  )
  const repoFieldDescriptors = useMemo(() => {
    const descriptors = withoutRequestNumberMandatory(
      buildRepoFieldDescriptors(repositoryFields, source?.panels || []),
    )
    if (!hasTableFileColumns) return descriptors
    return descriptors.map((descriptor) =>
      descriptor.matchedFieldId || !descriptor.repoField.isMandatory
        ? descriptor
        : {
            ...descriptor,
            repoField: { ...descriptor.repoField, isMandatory: false },
          },
    )
  }, [hasTableFileColumns, repositoryFields, source?.panels])
  // A file's folder index values, as the in-app new request builds them: the
  // form's values, the file name in the folder's file-name field, and today's
  // Year / Month when the form has none (else the folder files it under Inbox).
  const repoMetadataFor = (formModel: Record<string, any>, fileName: string) =>
    buildRepoMetadata(
      repositoryFields,
      source?.panels || [],
      applyDateFieldDefaultsToFormModel(
        applyFilenamePreFillToFormModel(
          formModel,
          repoFieldDescriptors,
          fileName,
        ),
        repoFieldDescriptors,
      ),
      fileName,
    )
  const formPanels = useMemo(
    () => applyRepoMandatoryToFormPanels(panels, repoFieldDescriptors),
    [panels, repoFieldDescriptors],
  )
  const pendingUploadFileName = useMemo(() => {
    if (primaryPending?.fileName) return primaryPending.fileName
    if (files[0]?.name) return files[0].name
    const extra = extraPending.find((item) => item.fileName)?.fileName
    if (extra) return extra
    if (extraFiles[0]?.name) return extraFiles[0].name
    for (const val of Object.values(answers)) {
      if (val && typeof val === 'object' && (val as any).fileName) {
        return (val as any).fileName as string
      }
    }
    return ''
  }, [answers, extraFiles, extraPending, files, primaryPending?.fileName])
  const portalFormModel = useMemo(
    () =>
      applyFilenamePreFillToFormModel(
        buildPortalFormModel(source?.questions || [], answers),
        repoFieldDescriptors,
        pendingUploadFileName,
      ),
    [answers, pendingUploadFileName, repoFieldDescriptors, source?.questions],
  )
  // Table file waiting on mandatory repository fields: queued by the table and
  // shown in the file viewer with the repository fields beside it.
  const [tableUploads, setTableUploads] = useState<TableUploadRequest[]>([])
  const [tableUploadValues, setTableUploadValues] = useState<
    Record<string, unknown>
  >({})
  const [confirmingTableUpload, setConfirmingTableUpload] = useState(false)
  const [highlightTerm, setHighlightTerm] = useState<string | null>(null)
  const [highlightRequestId, setHighlightRequestId] = useState(0)
  const activeTableUpload = tableUploads[0] ?? null
  const requestTableUpload = useCallback((request: TableUploadRequest) => {
    setTableUploads((prev) => [...prev, request])
  }, [])

  useEffect(() => {
    if (!activeTableUpload) {
      setTableUploadValues({})
      return
    }
    const seeded: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(
      activeTableUpload.initialValues,
    )) {
      if (value) seeded[syntheticFieldId(name)] = value
    }
    setTableUploadValues(seeded)
  }, [activeTableUpload])

  const tableUploadDescriptors = useMemo(
    () =>
      activeTableUpload
        ? withoutRequestNumberMandatory(
            buildRepoFieldDescriptors(activeTableUpload.repoFields, panels),
          )
        : [],
    [activeTableUpload, panels],
  )
  const tableUploadModel = useMemo(
    () => ({ ...portalFormModel, ...tableUploadValues }),
    [portalFormModel, tableUploadValues],
  )
  const missingTableUploadIds = useMemo(
    () =>
      getMissingMandatoryFieldIds(
        tableUploadDescriptors,
        panels,
        tableUploadModel,
        { hasUploadedFile: true, repoOnly: true },
      ),
    [tableUploadDescriptors, panels, tableUploadModel],
  )

  const finishTableUpload = () => setTableUploads((prev) => prev.slice(1))

  const handleCancelTableUpload = () => {
    activeTableUpload?.onCancel()
    finishTableUpload()
  }

  const handleConfirmTableUpload = async () => {
    if (!activeTableUpload || missingTableUploadIds.size > 0) return
    const values: Record<string, string> = {}
    for (const descriptor of tableUploadDescriptors) {
      values[descriptor.repoField.name!] = stringifyFieldValue(
        getRepoFieldValue(descriptor, tableUploadModel),
      )
    }
    setConfirmingTableUpload(true)
    try {
      await activeTableUpload.onConfirm(values)
      finishTableUpload()
    } catch {
      showToast({
        message: t`Failed to upload the file. Please try again.`,
        variant: 'error',
      })
    } finally {
      setConfirmingTableUpload(false)
    }
  }

  // Folder-mandatory fields the initiator can fill in. A folder field that maps
  // to a form field the start step hides (or the form hides) can't be filled
  // here, so it must not block the submit, the same as in-app.
  const fillableRepoDescriptors = useMemo(
    () =>
      repoFieldDescriptors.filter((descriptor) => {
        const matchedId = String(descriptor.matchedFieldId || '')
        return !matchedId || !stageHiddenFieldIds.has(matchedId)
      }),
    [repoFieldDescriptors, stageHiddenFieldIds],
  )
  const missingMandatoryFields = useMemo(
    () =>
      getMissingMandatoryFields(
        fillableRepoDescriptors,
        formPanels,
        portalFormModel,
        { repoOnly: true },
      ),
    [fillableRepoDescriptors, formPanels, portalFormModel],
  )
  const missingMandatoryFieldIds = useMemo(() => {
    const ids = getMissingMandatoryFieldIds(
      fillableRepoDescriptors,
      formPanels,
      portalFormModel,
      { repoOnly: true },
    )
    fillableRepoDescriptors.forEach((descriptor) => {
      if (!ids.has(descriptor.fieldId) || !descriptor.matchedFieldId) return
      ids.add(descriptor.matchedFieldId)
    })
    getMissingPortalRequiredFields(
      formPanels,
      portalFormModel,
      hiddenFileFieldIds,
    ).forEach((field) => {
      if (field.id) ids.add(String(field.id))
      if (field.jsonId) ids.add(String(field.jsonId))
    })
    return ids
  }, [fillableRepoDescriptors, formPanels, hiddenFileFieldIds, portalFormModel])

  const wizardStepCount =
    (showFormSections ? formPanels.length : 0) +
    1 +
    (needsDocumentSection ? 1 : 0)

  const selectSection = (id: string) => {
    const root = scrollEl
    const target =
      root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`) ||
      document.getElementById(id)
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const jumpAfterApFill = (nextAnswers: AnswerMap) => {
    if (!source) return
    const firstEmptyPanel = source.questionPanels.findIndex((panel) =>
      panel.questions.some(
        (question) => !isAnswerFilled(nextAnswers[question.id]),
      ),
    )
    const panelIndex = firstEmptyPanel === -1 ? 0 : firstEmptyPanel
    const panel = source.panels[panelIndex]
    if (!panel) return
    selectSection(formPanelSectionId(panel, panelIndex))
  }

  const startAccountsPayable = async (file: File) => {
    if (!source) return
    setProcessing(true)
    setProcessingText(t`setting up...`)
    setFieldError('')

    try {
      const formData = new FormData()
      formData.append('file', file)
      formData.append('context', '')
      formData.append('envType', 'trial')

      const startRes = await workflowsApiV6.startWorkflow(
        source.workflowId,
        formData,
      )
      if (startRes.error || !startRes.data) {
        throw new Error(
          String(startRes.error || t`Unable to start this workflow.`),
        )
      }

      const parsed =
        typeof startRes.data === 'string'
          ? JSON.parse(startRes.data)
          : startRes.data
      const instanceId = parsed?.instanceId
      if (instanceId) setApInstanceId(String(instanceId))
      setApRequestNo(readRequestNo(parsed))

      let filledAnswers: AnswerMap | null = null
      for (let attempt = 0; attempt < AP_POLL_ATTEMPTS; attempt++) {
        setProcessingText(t`setting up...`)
        await sleep(AP_POLL_MS)
        const inboxRes = await workflowsApiV6.getInboxList(
          source.workflowId,
          1,
          5,
          instanceId,
        )
        const item = inboxRes.data?.items?.[0]
        if (!item?.formData) continue

        const extracted = parseInboxFormData(item.formData)
        let nonEmptyCount = 0
        Object.values(extracted).forEach((value) => {
          if (
            value !== undefined &&
            value !== null &&
            String(value).trim() !== ''
          ) {
            nonEmptyCount += 1
          }
        })
        if (nonEmptyCount < 2) continue

        filledAnswers = mergeExtractedAnswers(
          source.questions,
          answers,
          extracted,
        )
        setAnswers(filledAnswers)
        break
      }

      if (filledAnswers) {
        jumpAfterApFill(filledAnswers)
      } else {
        showToast({
          message: t`Document attached. Please confirm the details on the next steps.`,
        })
      }
    } catch (error) {
      console.error(error)
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Unable to process this document.`,
        variant: 'error',
      })
    } finally {
      setProcessing(false)
      setProcessingText('')
    }
  }

  const takeAcceptedFiles = (list: FileList | null) => {
    const incoming = Array.from(list || [])
    if (!incoming.length) return []
    const accepted = incoming.filter((file) => file.size <= MAX_FILE_SIZE)
    if (accepted.length !== incoming.length) {
      showToast({
        message: t`This file is too large. Please upload a file smaller than 10 MB.`,
        variant: 'error',
      })
    }
    return accepted
  }

  const applyOcrToAnswers = (
    ocrFieldList: { name?: string; value?: string }[] | undefined,
  ) => {
    if (!source) return
    setAnswers((prev) => {
      const next = applyOcrFieldListToAnswers(
        source.questions,
        source.panels,
        prev,
        ocrFieldList,
      )
      repoFieldDescriptors.forEach((descriptor) => {
        const name = descriptor.repoField.name
        if (!name) return
        const folderLabel = name.trim().toLowerCase()
        const ocrItem = (ocrFieldList || []).find(
          (item) =>
            item?.name && item.name.trim().toLowerCase() === folderLabel,
        )
        const value =
          ocrItem?.value ??
          next[descriptor.fieldId] ??
          (descriptor.matchedFieldId
            ? next[descriptor.matchedFieldId]
            : undefined)
        if (
          value === undefined ||
          value === null ||
          String(value).trim() === ''
        ) {
          return
        }
        next[descriptor.fieldId] = value
        if (descriptor.matchedFieldId) next[descriptor.matchedFieldId] = value
        const question = source.questions.find((item) => {
          const formLabel = item.label.trim().toLowerCase()
          return (
            formLabel === folderLabel ||
            item.id === descriptor.matchedFieldId ||
            String(item.field.id) === descriptor.matchedFieldId ||
            String(item.field.jsonId) === descriptor.matchedFieldId
          )
        })
        if (!question) return
        next[question.id] = value
        if (question.field.id) next[String(question.field.id)] = value
        if (question.field.jsonId) next[String(question.field.jsonId)] = value
      })
      return applyCalculatedFields(
        source.panels as any[],
        next,
        source.formRules,
      )
    })
    const firstPanel = source.panels[0]
    if (firstPanel) selectSection(formPanelSectionId(firstPanel, 0))
  }

  const handleFieldChange = (fieldId: string, value: unknown) => {
    setFieldError('')
    setAnswers((prev) => {
      const next = { ...prev, [fieldId]: value }
      // Same as the in-app new request: clear fields that depend on this one
      // and recompute calculated fields.
      const finish = (model: AnswerMap) => {
        if (!source) return model
        for (const childId of getDependentChildFieldIds(
          fieldId,
          source.panels,
        )) {
          delete model[childId]
        }
        return applyCalculatedFields(
          source.panels as any[],
          model,
          source.formRules,
        )
      }
      const question = source?.questions.find(
        (item) =>
          item.id === fieldId ||
          String(item.field.id) === fieldId ||
          String(item.field.jsonId) === fieldId,
      )
      if (question) {
        next[question.id] = value
        if (question.field.id) next[String(question.field.id)] = value
        if (question.field.jsonId) next[String(question.field.jsonId)] = value
      }
      const descriptor = repoFieldDescriptors.find((item) => {
        if (item.fieldId === fieldId || item.matchedFieldId === fieldId) {
          return true
        }
        if (!question || !item.repoField.name) return false
        return (
          item.repoField.name.trim().toLowerCase() ===
          question.label.trim().toLowerCase()
        )
      })
      if (!descriptor) return finish(next)
      next[descriptor.fieldId] = value
      if (descriptor.matchedFieldId) next[descriptor.matchedFieldId] = value
      const matchedQuestion = source?.questions.find(
        (item) =>
          item.id === descriptor.matchedFieldId ||
          String(item.field.id) === descriptor.matchedFieldId ||
          String(item.field.jsonId) === descriptor.matchedFieldId,
      )
      if (matchedQuestion) {
        next[matchedQuestion.id] = value
        if (matchedQuestion.field.id) {
          next[String(matchedQuestion.field.id)] = value
        }
        if (matchedQuestion.field.jsonId) {
          next[String(matchedQuestion.field.jsonId)] = value
        }
      }
      return finish(next)
    })
  }

  const runOcrForPrimary = async (file: File) => {
    if (!source?.repositoryId) {
      setPrimaryPending(null)
      return
    }
    setProcessing(true)
    setProcessingText(t`Extracting data from the document…`)
    setFieldError('')
    try {
      const { data, error } = await uploadForOcr(
        String(source.repositoryId),
        file,
        ocrFieldHints,
      )
      if (error || !data) {
        console.warn(
          '[uploadForOcr] OCR extraction warning:',
          error || 'OCR data unavailable',
        )
        setPrimaryPending({
          file,
          fileName: file.name,
          ocrChecked: true,
          repositoryId: String(source.repositoryId),
        })
        return
      }
      applyOcrToAnswers(data.ocrFieldList)
      setPrimaryPending({
        file,
        fileName: file.name,
        ocrChecked: true,
        ocrFieldList: data.ocrFieldList,
        ocrJson: data.ocrJson,
        repositoryId: String(source.repositoryId),
      })
    } catch (error) {
      console.error(error)
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Unable to process this document.`,
        variant: 'error',
      })
      setPrimaryPending({
        file,
        fileName: file.name,
        ocrChecked: true,
        repositoryId: String(source.repositoryId),
      })
    } finally {
      setProcessing(false)
      setProcessingText('')
    }
  }

  const attachStagedFileToModel = (
    formModel: Record<string, unknown>,
    pending: PendingOcrFile,
  ) => {
    if (!pending.fileId || !source) return formModel
    const value = {
      fileId: pending.fileId,
      fileName: pending.fileName,
      repositoryId: pending.repositoryId,
    }
    source.fileFields.forEach((field) => {
      formModel[field.id] = value
    })
    source.panels.forEach((panel) => {
      ;(panel.fields || []).forEach((field) => {
        if (
          FILE_FIELD_TYPES.has(String(field.type || '').toUpperCase()) &&
          field.id
        ) {
          formModel[String(field.id)] = value
        }
      })
    })
    return formModel
  }

  const stagePrimaryFile = async (pending = primaryPending) => {
    if (!source?.repositoryId || !pending || pending.fileId) return pending
    const formModel = applyFilenamePreFillToFormModel(
      buildPortalFormModel(source.questions, answers),
      repoFieldDescriptors,
      pending.fileName,
    )
    const { data, error } = await uploadAndIndexApi.uploadWithOcr({
      fields: ocrFieldHints,
      file: pending.file,
      metadata: repoMetadataFor(formModel, pending.fileName),
      ocrFieldList: pending.ocrFieldList,
      ocrJson: pending.ocrJson,
      ocrText: extractOcrText(pending.ocrJson),
      repositoryId: pending.repositoryId || String(source.repositoryId),
    })
    if (error || !data?.fileId) {
      const fileName = pending.fileName
      throw new Error(error || t`Unable to upload ${fileName}.`)
    }
    const nextPending = {
      ...pending,
      fileId: data.fileId,
      repositoryId: data.repositoryId || pending.repositoryId,
    }
    setPrimaryPending(nextPending)
    return nextPending
  }

  const stageExtraFiles = async () => {
    const extraAttachments: { fileId: string; repositoryId: string }[] = []
    if (!source?.repositoryId) return extraAttachments
    const nextPending = [...extraPending]
    for (let index = 0; index < nextPending.length; index++) {
      const pending = nextPending[index]
      if (pending.fileId) {
        extraAttachments.push({
          fileId: pending.fileId,
          repositoryId: pending.repositoryId,
        })
        continue
      }
      const formModel = applyFilenamePreFillToFormModel(
        buildPortalFormModel(source.questions, answers),
        repoFieldDescriptors,
        pending.fileName,
      )
      const { data, error } = await uploadAndIndexApi.uploadWithOcr({
        fields: ocrFieldHints,
        file: pending.file,
        metadata: repoMetadataFor(formModel, pending.fileName),
        ocrFieldList: pending.ocrFieldList,
        ocrJson: pending.ocrJson,
        ocrText: extractOcrText(pending.ocrJson),
        repositoryId: pending.repositoryId || String(source.repositoryId),
      })
      if (error || !data?.fileId) {
        const fileName = pending.fileName
        throw new Error(error || t`Unable to upload ${fileName}.`)
      }
      nextPending[index] = {
        ...pending,
        fileId: data.fileId,
        repositoryId: data.repositoryId || pending.repositoryId,
      }
      extraAttachments.push({
        fileId: data.fileId,
        repositoryId: data.repositoryId || pending.repositoryId,
      })
    }
    setExtraPending(nextPending)
    return extraAttachments
  }

  // Puts the uploaded document in the form field(s) it stands for
  const setDocumentFieldValue = (value: unknown) => {
    if (source?.isAccountsPayable) {
      source.fileFields.forEach((field) => handleFieldChange(field.id, value))
    } else if (documentField) {
      handleFieldChange(String(documentField.id), value)
    }
  }

  const handleSelectPrimaryFiles = (list: FileList | null) => {
    const accepted = takeAcceptedFiles(list)
    if (!accepted.length) return
    const file = accepted[0]
    setFiles([file])
    setFieldError('')
    setPrimaryPending(null)
    setDocumentFieldValue({ fileName: file.name, rawFile: file })
    if (source?.isAccountsPayable && !apInstanceId) {
      void startAccountsPayable(file)
    } else if (source?.repositoryId) {
      void runOcrForPrimary(file)
    }
  }

  const handleAnalyzeDocument = async () => {
    const file = files[0]
    if (!file) return
    if (source?.isAccountsPayable && !apInstanceId) {
      await startAccountsPayable(file)
      return
    }
    if (!source?.repositoryId) {
      showToast({
        message: t`File upload isn't available for this request. Please contact your administrator.`,
        variant: 'error',
      })
      return
    }
    await runOcrForPrimary(file)
  }

  const handleRequestUpload = async (fieldId: string, file: File) => {
    setPreparingFieldId(fieldId)
    handleFieldChange(fieldId, { fileName: file.name, rawFile: file })
    setFiles([file])
    setFieldError('')
    setPrimaryPending(null)
    try {
      if (source?.isAccountsPayable && !apInstanceId) {
        await startAccountsPayable(file)
        return
      }
      if (!source?.repositoryId) return
      await runOcrForPrimary(file)
    } finally {
      setPreparingFieldId(null)
    }
  }

  const handleExtraFiles = async (list: FileList | null) => {
    const accepted = takeAcceptedFiles(list)
    if (!accepted.length) return
    setExtraFiles((prev) => [...prev, ...accepted])
    setFieldError('')

    if (source?.isAccountsPayable || !source?.repositoryId) {
      setExtraPending((prev) => [
        ...prev,
        ...accepted.map((file) => ({
          file,
          fileName: file.name,
          ocrChecked: true,
          repositoryId: String(source?.repositoryId || ''),
        })),
      ])
      return
    }

    setProcessing(true)
    setProcessingText(t`Extracting data from the document…`)
    try {
      for (const file of accepted) {
        const { data, error } = await uploadForOcr(
          String(source.repositoryId),
          file,
          ocrFieldHints,
        )
        if (!error && data) applyOcrToAnswers(data.ocrFieldList)
        setExtraPending((prev) => [
          ...prev,
          {
            file,
            fileName: file.name,
            ocrChecked: true,
            ocrFieldList: data?.ocrFieldList,
            ocrJson: data?.ocrJson,
            repositoryId: String(source.repositoryId),
          },
        ])
      }
    } catch (error) {
      console.error(error)
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Unable to process this document.`,
        variant: 'error',
      })
      setExtraPending((prev) => [
        ...prev,
        ...accepted.map((file) => ({
          file,
          fileName: file.name,
          ocrChecked: true,
          repositoryId: String(source.repositoryId),
        })),
      ])
    } finally {
      setProcessing(false)
      setProcessingText('')
    }
  }

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, fileIndex) => fileIndex !== index))
    setPrimaryPending(null)
    // A removed document must not still be sent through its form field
    setDocumentFieldValue('')
  }

  const removeExtraFile = (index: number) => {
    setExtraFiles((prev) => prev.filter((_, fileIndex) => fileIndex !== index))
    setExtraPending((prev) =>
      prev.filter((_, fileIndex) => fileIndex !== index),
    )
  }

  const wizardTitle = source?.workflowName || workflowName || t`New Submission`
  const submitLabel = source ? getStartActionLabel(source.workflow) : t`Submit`
  const canSubmit =
    Boolean(source) &&
    !showStartScreen &&
    !activeTableUpload &&
    !processing &&
    !submitting &&
    !staging &&
    !loading &&
    !loadError

  const collectMissingRequiredLabels = () => {
    const labels: string[] = []
    const seen = new Set<string>()
    const add = (label: string) => {
      const key = label.trim().toLowerCase()
      if (!key || seen.has(key)) return
      seen.add(key)
      labels.push(label)
    }
    getMissingPortalRequiredFields(
      formPanels,
      portalFormModel,
      hiddenFileFieldIds,
    ).forEach((field) => {
      add(String(field.label || field.name || t`Required field`))
    })
    missingMandatoryFields.forEach((name) => add(name))
    return labels
  }

  const addComment = () => {
    const text = commentDraft.trim()
    if (!text) return
    setComments((prev) => [
      ...prev,
      { createdAt: new Date().toISOString(), id: crypto.randomUUID(), text },
    ])
    setCommentDraft('')
  }

  // Posts the locally composed comments to the started request. Returns an
  // error message when they could not be attached (the request itself exists).
  const postPendingComments = async (
    instanceId: string | null,
    texts: string[],
  ): Promise<string> => {
    if (!source || texts.length === 0) return ''
    if (!instanceId) {
      return t`Request was created, but the comments could not be attached.`
    }
    for (const text of texts) {
      const posted = await workflowsApiV6.addInstanceComment(
        String(source.workflowId),
        instanceId,
        { comments: text, showTo: 2 },
      )
      if (posted.error) {
        return t`Request was created, but the comments could not be attached.`
      }
    }
    return ''
  }

  // Phones get the celebration card; larger screens keep the toast
  const notifyRequestCreated = (requestNo: string | null) =>
    notifyPortalSuccess({
      icon: 'tabler:send',
      message: canTrackSubmissions
        ? t`You can track it from My Submissions.`
        : undefined,
      title: requestNo ? t`Request ${requestNo} created.` : t`Request created.`,
    })

  const handleSubmit = async () => {
    setAttemptedSubmit(true)
    if (!source || processing || submitting || staging) return

    // Document view is the upload alone, so there has to be a document
    if (viewFormat === 'DOCUMENT' && !files.length && !apInstanceId) {
      showToast({
        message: t`Please upload a document before you submit.`,
        variant: 'info',
      })
      return
    }

    const missing = collectMissingRequiredLabels()
    if (missing.length > 0) {
      setRevealForm(true)
      const fieldList = missing.join(', ')
      showToast({
        message: t`Please fill in the required fields: ${fieldList}`,
        variant: 'info',
      })
      return
    }

    // Table columns have their own rules (required, ranges, formats), checked
    // as in the in-app new request. Accounts Payable doesn't send the form here.
    const tableErrors = source.isAccountsPayable
      ? []
      : getTableFieldErrors(
          formPanels.map((panel) => ({
            ...panel,
            fields: (panel.fields || []).filter(
              (field) => !hiddenFileFieldIds?.has(String(field.id)),
            ),
          })),
          portalFormModel,
          { formRules: source.formRules },
        )
    if (tableErrors.length > 0) {
      setRevealForm(true)
      const problems = tableErrors.join(' | ')
      showToast({ message: t`Please correct: ${problems}`, variant: 'info' })
      return
    }

    setSubmitting(true)

    try {
      if (source.isAccountsPayable) {
        if (apInstanceId) {
          const commentError = await postPendingComments(
            apInstanceId,
            comments.map((comment) => comment.text.trim()).filter(Boolean),
          )
          notifyRequestCreated(apRequestNo)
          if (commentError) {
            showToast({ message: commentError, variant: 'error' })
          }
          await draftSave.markSubmitted(apInstanceId)
          onSubmitted()
        }
        return
      }

      let stagedPrimary = primaryPending
      let extraAttachments: { fileId: string; repositoryId: string }[] = []
      if (source.repositoryId) {
        setStaging(true)
        const pending =
          primaryPending ||
          (files[0]
            ? {
                file: files[0],
                fileName: files[0].name,
                ocrChecked: false,
                repositoryId: String(source.repositoryId),
              }
            : null)
        if (pending && needsDocumentSection)
          stagedPrimary = await stagePrimaryFile(pending)
        extraAttachments = await stageExtraFiles()
        setStaging(false)
      }

      const formModel = applyFilenamePreFillToFormModel(
        buildPortalFormModel(source.questions, answers),
        repoFieldDescriptors,
        stagedPrimary?.fileName || pendingUploadFileName,
      )

      if (source.repositoryId) {
        setStaging(true)
        for (const panel of source.panels) {
          for (const field of panel.fields || []) {
            const fieldType = String(field.type || '').toUpperCase()
            if (fieldType !== 'FILE_UPLOAD' && fieldType !== 'IMAGE_UPLOAD') {
              continue
            }
            const fieldId = String(field.id || '')
            const value = formModel[fieldId] as any
            if (!value || value.fileId || !value.rawFile) continue

            const { data, error } = await uploadAndIndexApi.uploadWithOcr({
              fields: repoFieldHints,
              file: value.rawFile,
              metadata: repoMetadataFor(formModel, value.fileName),
              ocrFieldList: value.ocrFieldList,
              ocrJson: value.ocrJson,
              ocrText: extractOcrText(value.ocrJson),
              repositoryId: value.repositoryId || String(source.repositoryId),
            })
            if (error || !data?.fileId) {
              throw new Error(error || t`Failed to upload ${value.fileName}.`)
            }
            formModel[fieldId] = {
              fileId: data.fileId,
              fileName: value.fileName,
              repositoryId:
                data.repositoryId ||
                value.repositoryId ||
                String(source.repositoryId),
            }
          }
        }

        // Also stage any files attached inside table / dynamic_table rows
        for (const panel of source.panels) {
          for (const field of panel.fields || []) {
            const fieldType = String(field.type || '').toUpperCase()
            if (fieldType !== 'TABLE' && fieldType !== 'DYNAMIC_TABLE') continue
            const fieldId = String(field.id || '')
            const rows = formModel[fieldId]
            if (!Array.isArray(rows) || rows.length === 0) continue

            let rowsUpdated = false
            const updatedRows = []

            for (const row of rows) {
              if (!row || typeof row !== 'object') {
                updatedRows.push(row)
                continue
              }
              const nextRow = { ...row }
              let rowUpdated = false

              for (const [colKey, cellVal] of Object.entries(nextRow)) {
                if (!cellVal || typeof cellVal !== 'object') continue

                const stageCellFile = async (fileObj: any) => {
                  if (!fileObj || typeof fileObj !== 'object') return fileObj
                  if (fileObj.fileId || !fileObj.rawFile) return fileObj

                  const { data, error } = await uploadAndIndexApi.uploadWithOcr(
                    {
                      fields: repoFieldHints,
                      file: fileObj.rawFile,
                      metadata: repoMetadataFor(
                        formModel,
                        fileObj.fileName || fileObj.name,
                      ),
                      ocrFieldList: fileObj.ocrFieldList,
                      ocrJson: fileObj.ocrJson,
                      ocrText: extractOcrText(fileObj.ocrJson),
                      repositoryId:
                        fileObj.repositoryId || String(source.repositoryId),
                    },
                  )
                  if (error || !data?.fileId) {
                    throw new Error(
                      error ||
                        t`Failed to upload ${fileObj.fileName || fileObj.name || 'file'}.`,
                    )
                  }
                  return {
                    fileId: data.fileId,
                    fileName: fileObj.fileName || fileObj.name,
                    fileSize: fileObj.fileSize ?? fileObj.size,
                    repositoryId:
                      data.repositoryId ||
                      fileObj.repositoryId ||
                      String(source.repositoryId),
                  }
                }

                if (Array.isArray(cellVal)) {
                  const hasUnstaged = cellVal.some(
                    (item) => item?.rawFile && !item?.fileId,
                  )
                  if (hasUnstaged) {
                    const stagedList = []
                    for (const item of cellVal) {
                      stagedList.push(await stageCellFile(item))
                    }
                    nextRow[colKey] = stagedList
                    rowUpdated = true
                  }
                } else if (
                  (cellVal as any).rawFile &&
                  !(cellVal as any).fileId
                ) {
                  nextRow[colKey] = await stageCellFile(cellVal)
                  rowUpdated = true
                }
              }

              if (rowUpdated) rowsUpdated = true
              updatedRows.push(nextRow)
            }

            if (rowsUpdated) {
              formModel[fieldId] = updatedRows
            }
          }
        }
        setStaging(false)
      }

      // With no file field to carry it, the document goes as an attachment
      if (needsDocumentSection && stagedPrimary?.fileId && !documentField) {
        extraAttachments.unshift({
          fileId: stagedPrimary.fileId,
          repositoryId: stagedPrimary.repositoryId,
        })
      }

      const pendingComments = comments
        .map((comment) => comment.text.trim())
        .filter(Boolean)
      const payload = buildStartWorkflowPayload(
        source.panels,
        formModel,
        extraAttachments,
        pendingComments.join('\n\n'),
      )
      const { data, error } = await workflowsApiV6.startWorkflowJson(
        source.workflowId,
        payload,
      )
      if (error) throw new Error(String(error))

      const startedInstanceId = readStartedInstanceId(data)
      const commentError = await postPendingComments(
        startedInstanceId,
        pendingComments,
      )
      notifyRequestCreated(readRequestNo(data))
      if (commentError) showToast({ message: commentError, variant: 'error' })
      await draftSave.markSubmitted(startedInstanceId)
      onSubmitted()
    } catch (error) {
      console.error(error)
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Unable to create this request.`,
        variant: 'error',
      })
    } finally {
      setStaging(false)
      setSubmitting(false)
    }
  }

  const handleSubmitRef = useRef(handleSubmit)
  handleSubmitRef.current = handleSubmit

  // A saved draft or typed values can be thrown away, until a request exists
  const canDiscard =
    Boolean(activeDraft && (activeDraft.version > 0 || userEdited)) &&
    !processing &&
    !submitting &&
    !staging &&
    !apInstanceId

  const handleDiscard = async () => {
    const error = await draftSave.discard()
    if (error) {
      showToast({
        message: t`Couldn't discard the draft. Please try again.`,
        variant: 'error',
      })
      return
    }
    showToast({ message: t`Draft discarded.`, variant: 'success' })
    onDiscarded?.()
  }
  const handleDiscardRef = useRef(handleDiscard)
  handleDiscardRef.current = handleDiscard

  const initiateNodeLabel = useMemo(() => {
    if (!source?.workflow) return ''
    return getInitiateNodeLabel(source.workflow)
  }, [source?.workflow])
  const isFormInitiated =
    Boolean(source) &&
    (startedWithForm || getWorkflowInitiateType(source?.workflow) === 'FORM')

  useEffect(() => {
    // While the form loads there is no top bar yet (no title, Draft badge or
    // disabled Submit flashing in before the real ones)
    if (loading) {
      onChromeChange?.(null)
      return
    }
    onChromeChange?.({
      canDiscard,
      canSubmit,
      draftStatus: draftSave.status,
      isFormInitiated,
      stageLabel: initiateNodeLabel,
      submitLabel,
      submitting,
      title: wizardTitle,
      onDiscard: () => handleDiscardRef.current(),
      onOpenPanel: setOpenPanel,
      onSubmit: () => {
        void handleSubmitRef.current()
      },
    })
  }, [
    canDiscard,
    canSubmit,
    draftSave.status,
    initiateNodeLabel,
    isFormInitiated,
    loading,
    onChromeChange,
    submitLabel,
    submitting,
    wizardTitle,
  ])

  useEffect(
    () => () => {
      onChromeChange?.(null)
    },
    [onChromeChange],
  )

  // Header: where this new request will go, and the budget from its form.
  const headerStageTrail = useMemo(
    () =>
      source?.workflow
        ? getStageTrail(
            computeWorkflowStages({ history: [], workflow: source.workflow }),
            source.workflow,
          )
        : [],
    [source?.workflow],
  )
  const headerBudget = useHeaderBudget(panels, tableUploadModel)
  useEffect(() => {
    onHeaderInfoChange?.({
      budget: headerBudget,
      // No trail on the start screen, as in the in-app new request
      stageTrail: showStartScreen ? [] : headerStageTrail,
    })
  }, [headerBudget, headerStageTrail, onHeaderInfoChange, showStartScreen])
  useEffect(
    () => () => {
      onHeaderInfoChange?.(null)
    },
    [onHeaderInfoChange],
  )

  // Files added at the request level (the document upload and Attachments)
  const attachmentCount =
    extraFiles.length + (needsDocumentSection ? files.length : 0)
  useEffect(() => {
    onCountsChange?.({
      attachments: attachmentCount,
      comments: comments.length,
    })
  }, [attachmentCount, comments.length, onCountsChange])

  const renderFileList = (list: File[], onRemove: (index: number) => void) =>
    list.length > 0 ? (
      <div className='mt-3 flex flex-col gap-2'>
        {list.map((file, fileIndex) => {
          const ext = getFileExtension(file.name)
          const styles = getFileIconClasses(ext)
          return (
            <div
              className='flex items-center gap-2.5 rounded-lg border border-gray-4 bg-surface p-2.5'
              key={`${file.name}-${fileIndex}`}
            >
              <div
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-lg',
                  styles.wrap,
                )}
              >
                <Icon className='size-4' name={getFileIcon(file.name)} />
              </div>
              <div className='min-w-0 flex-1 overflow-hidden'>
                <Tooltip content={file.name} position='top' width={280}>
                  <span className='block max-w-full truncate text-12 font-semibold text-gray-9'>
                    {file.name}
                  </span>
                </Tooltip>
              </div>
              <button
                className='flex size-6 items-center justify-center rounded-md text-gray-8 transition hover:bg-red-2 hover:text-red-9'
                type='button'
                onClick={() => onRemove(fileIndex)}
              >
                <Icon className='size-3.5' name='lucide:x' />
              </button>
            </div>
          )
        })}
      </div>
    ) : null

  if (loading) {
    return (
      <div className='h-full min-h-0'>
        <PortalDetailSkeleton />
      </div>
    )
  }

  if (loadError || !source) {
    return (
      <div className='rounded-xl border border-gray-4 bg-surface p-8 text-center text-13 text-gray-10'>
        {loadError || t`This workflow has no form configured.`}
      </div>
    )
  }

  return (
    <WorkflowRepositoryIdContext.Provider value={source.repositoryId || ''}>
      <WorkflowTableUploadContext.Provider value={requestTableUpload}>
        {activeTableUpload ? (
          <div className='flex h-full min-h-0 flex-col overflow-hidden'>
            <div className='flex shrink-0 items-center gap-2 border-b border-gray-3 bg-surface px-4 py-2.5'>
              <button
                className='group flex cursor-pointer items-center gap-1 text-xs font-semibold text-gray-11 transition-all hover:text-gray-13 active:scale-95'
                type='button'
                onClick={handleCancelTableUpload}
              >
                <Icon
                  className='size-4 transition-transform group-hover:-translate-x-0.5'
                  name='tabler:arrow-left'
                />
                <span>{t`Back`}</span>
              </button>
            </div>
            <div className='flex min-h-0 min-w-0 flex-1 gap-4 overflow-hidden p-4'>
              <div className='min-w-0 flex-1'>
                <UploadedFilePreview
                  activeHighlightTerm={highlightTerm}
                  activeKey={null}
                  focusRequestId={highlightRequestId}
                  files={[
                    {
                      fileName: activeTableUpload.file.name,
                      key: 'table-file',
                      rawFile: activeTableUpload.file,
                    },
                  ]}
                  onSelectKey={() => {}}
                />
              </div>
              <div className='flex min-w-0 flex-1 flex-col overflow-hidden'>
                <div className='min-h-0 flex-1 overflow-y-auto pr-1'>
                  <RepoFieldsPanel
                    descriptors={tableUploadDescriptors}
                    formModel={tableUploadModel}
                    missingMandatoryFieldIds={missingTableUploadIds}
                    repoFieldHints={repoFieldHints}
                    repositoryId={source.repositoryId}
                    hasAttemptedSubmit
                    onFieldChange={(fieldId, value) =>
                      setTableUploadValues((prev) => ({
                        ...prev,
                        [fieldId]: value,
                      }))
                    }
                    onFieldFocus={(value) => {
                      const text = value == null ? '' : String(value).trim()
                      if (!text) return
                      setHighlightTerm(text)
                      setHighlightRequestId((id) => id + 1)
                    }}
                  />
                </div>
                <div className='mt-3 flex items-center justify-end gap-2 border-t border-gray-3 pt-3'>
                  <Button
                    label={t`Cancel`}
                    variant='outline'
                    onClick={handleCancelTableUpload}
                  />
                  <Button
                    disabled={missingTableUploadIds.size > 0}
                    label={t`Upload`}
                    loading={confirmingTableUpload}
                    variant='solid'
                    onClick={handleConfirmTableUpload}
                  />
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {showStartScreen ? (
          // Outside the form wrapper, so choosing doesn't save a draft
          <div className='flex h-full min-h-0'>
            <DocumentFormUpload
              formName={source.formName}
              isUploading={false}
              maxSize={MAX_FILE_SIZE}
              hideSteps
              // The component reads only the description and agent blocks
              workflow={
                source.workflow as ComponentProps<
                  typeof DocumentFormUpload
                >['workflow']
              }
              onFilesSelected={handleSelectPrimaryFiles}
              onUseForm={canOpenForm ? () => setUsingForm(true) : undefined}
            />
          </div>
        ) : null}
        {/* Kept mounted (just hidden) while a table file is being indexed, so the
        form and its table keep their state. */}
        <div
          ref={setScrollEl}
          className={cn(
            'h-full min-h-0 overflow-y-auto',
            showStartScreen && 'hidden',
            activeTableUpload && 'hidden',
          )}
          onKeyDownCapture={() => setUserEdited(true)}
          onPointerDownCapture={() => setUserEdited(true)}
        >
          <div className='mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 py-5 sm:px-6 lg:px-8'>
            {needsDocumentSection ? (
              <div className='scroll-mt-3' id={PORTAL_SECTION_DOCUMENT}>
                <PortalDocumentUpload
                  analyzed={Boolean(primaryPending?.ocrChecked || apInstanceId)}
                  analyzing={processing && preparingFieldId === null}
                  analyzingText={processingText}
                  file={files[0] || null}
                  isInvoice={source.isAccountsPayable}
                  label={documentTitle}
                  stepCount={wizardStepCount}
                  onAnalyze={() => void handleAnalyzeDocument()}
                  onCancel={() => onCancel?.()}
                  onFiles={handleSelectPrimaryFiles}
                  onRemoveFile={() => removeFile(0)}
                />
                {fieldError ? (
                  <p className='mt-3 text-12 font-medium text-red-9'>
                    {fieldError}
                  </p>
                ) : null}
              </div>
            ) : null}

            {showFormSections && formPanels.length > 0 ? (
              // Same workflow-name context as the in-app new request, so table
              // file columns pick workflow-specific OCR (e.g. expense reimbursement)
              <WorkflowNameContext.Provider
                value={String(
                  source.workflow?.name || source.workflowName || '',
                )}
              >
                <div className={PORTAL_FORM_WRAPPER_CLASS}>
                  <WorkflowFormRenderer
                    formModel={portalFormModel}
                    hasAttemptedSubmit={attemptedSubmit}
                    hiddenFieldIds={hiddenFileFieldIds}
                    layout={source.layout}
                    missingMandatoryFieldIds={missingMandatoryFieldIds}
                    panels={formPanels}
                    preparingFieldId={preparingFieldId}
                    repoFieldHints={repoFieldHints}
                    repositoryId={source.repositoryId}
                    disableOwnScroll
                    preparePhase={
                      processing ? 'extracting' : staging ? 'uploading' : null
                    }
                    getPanelValue={(panel, index) =>
                      formPanelSectionId(panel, index)
                    }
                    onFieldChange={handleFieldChange}
                    onOcrFieldList={applyOcrToAnswers}
                  />
                </div>
              </WorkflowNameContext.Provider>
            ) : showFormSections ? (
              <div className='rounded-xl border border-gray-4 bg-surface p-5 text-13 text-gray-10'>
                {t`No form panels found for this request.`}
              </div>
            ) : null}
          </div>
        </div>
        {/* Attachments and Comments open from the top bar's icons */}
        <Drawer
          opened={openPanel !== null}
          width={420}
          onClose={() => setOpenPanel(null)}
        >
          <div className='flex h-full flex-col'>
            <div className='flex items-center justify-between gap-3 border-b border-gray-3 px-5 py-4'>
              <span className='text-15 font-semibold text-gray-13'>
                {openPanel === 'comments' ? t`Comments` : t`Attachments`}
              </span>
              <IconButton
                ariaLabel={t`Close`}
                color='gray'
                icon='tabler:x'
                size='sm'
                variant='ghost'
                onClick={() => setOpenPanel(null)}
              />
            </div>
            <div className='min-h-0 flex-1 overflow-y-auto p-5'>
              {openPanel === 'comments' ? (
                <CommentsPanel
                  comments={comments}
                  draft={commentDraft}
                  onDraftChange={setCommentDraft}
                  onSend={addComment}
                />
              ) : (
                <>
                  {processing &&
                  extraFiles.length > 0 &&
                  preparingFieldId === null ? (
                    <div className='flex min-h-44 flex-col items-center justify-center gap-3 rounded-xl border border-gray-4 bg-gray-1'>
                      <Icon
                        className='size-8 animate-spin text-primary-9'
                        name='tabler:loader-2'
                      />
                      <p className='text-13 font-medium text-gray-11'>
                        {processingText ||
                          t`Extracting data from the document…`}
                      </p>
                    </div>
                  ) : (
                    <CompactDropzone
                      accept={DOCUMENT_ACCEPT}
                      helperText={t`Supports PDF, Word, Excel, PowerPoint, Images & Documents · Max 10 MB`}
                      loadingText={t`Extracting data from the document…`}
                      multiple
                      onFiles={handleExtraFiles}
                    />
                  )}
                  {renderFileList(extraFiles, removeExtraFile)}
                </>
              )}
            </div>
          </div>
        </Drawer>
      </WorkflowTableUploadContext.Provider>
    </WorkflowRepositoryIdContext.Provider>
  )
}

PortalWizard.displayName = 'PortalWizard'
export default PortalWizard

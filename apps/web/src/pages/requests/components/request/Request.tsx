import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import formApi from '@/api/form/form'
import { shareErrorMessage } from '@/api/v6/shareAccess'
import { getGroups, getUsers } from '@/api/v6/user'
import { getWorkflowSignStatus } from '@/api/v6/workflowAttachmentEdit'
import workflowsApiV6 from '@/api/v6/workflows'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
// Import your custom animation components
import { AnimateFadeIn } from '@/components/common/animations'
import {
  type ApiPlaygroundContext,
  PLAYGROUND_URL,
} from '@/components/playground/ApiPlayground'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import {
  hasSubWorkflowSetup,
  useLinkSubProcess,
  useMainProcess,
  useSubProcesses,
} from '@/features/sub-workflow'
import useLatestWorkflow from '@/features/sub-workflow/hooks/useLatestWorkflow'
import useSubWorkflowInitiator from '@/features/sub-workflow/hooks/useSubWorkflowInitiator'
import { queryClient } from '@/lib/tanstack-query/queryClient'
import apSetupPayloads from '@/pages/dashboard/workflows/accounts-payable/constants/apSetupPayloads.json'
import { applyCalculatedFields } from '@/pages/form-builder/helpers/formula'
import { evaluateFormRules } from '@/pages/form-builder/helpers/ruleEngine'
import {
  ensureNormalizedRuntimeFormJson,
  getEffectiveFieldLabel,
} from '@/pages/form-builder/helpers/runtimeFieldAdapter'
import { getTableFieldErrors } from '@/pages/form-builder/helpers/runtimeValidation'
import {
  extractGenericRequestNumber,
  getFieldKeyByLabel,
} from '@/pages/requests/components/columns/useDynamicColumns'
import { invalidateRequestLists } from '@/pages/requests/hooks/useAllWorkflowsInbox'
import {
  composeRequestTitle,
  requestTitleFieldsOf,
  requestTitleModeOf,
} from '@/pages/workflows/utils/multiForm'
import { canReinitiateFromBlock } from '@/pages/workflows/utils/reprocess'
import {
  getHiddenButtonLabels,
  readRouteButtonRules,
  type RouteHistoryRow,
  withoutHiddenButtons,
} from '@/pages/workflows/utils/routeButtons'
import authUserStore from '@/stores/authUserStore'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import workflowApi from '../../../../api/workflow/workflow'
import useAgentRuns from '../../hooks/useAgentRuns'
import { useAttachments } from '../../hooks/useAttachments'
import { useComments } from '../../hooks/useComments'
import { useHeaderBudget } from '../../hooks/useMasterFormValue'
import { useRequestDetail } from '../../hooks/useRequestDetails'
import requestStore from '../../stores/useRequestStore'
import { loadAppliedValues } from '../../utils/appliedSuggestions'
import { showApPoRecordToast } from '../../utils/apPoRecordToasts'
import {
  isDecorativeFieldType,
  isMatrixFieldType,
  isTableType,
} from '../../utils/dynamicTable.utils'
import { isRaisedByEmail } from '../../utils/emailRequest'
import { setFieldForAttachment } from '../../utils/fieldAttachmentMap'
import {
  finalizeApAgentJobIfSucceeded,
  markApAgentJobHandled,
  wasApAgentJobFinalized,
} from '../../utils/finalizeApAgentJobIfSucceeded'
import { isActionableListTab } from '../../utils/inboxList.utils'
import { getCanonicalFieldLabel } from '../../utils/localizeRequestUi'
import { isForwardAction, isMismatchDecision } from '../../utils/mismatch'
import {
  extractApAgentJobId,
  registerApAgentJobProcessing,
} from '../../utils/registerApAgentJobProcessing'
import { REQUEST_ATTACHMENTS_CHANGED_EVENT } from '../../utils/requestEvents'
import {
  isJobStatusFailed,
  stopFailedApAgentJob,
} from '../../utils/resolveApAgentJobMessage'
import {
  getStageEditableFieldIds,
  getStageHiddenFieldIds,
  getStageReadOnlyFieldIds,
} from '../../utils/stageFormAccess'
import {
  extractBlocks,
  extractWorkflowGeneral,
  extractWorkflowGraph,
  getActionsForActivity,
  getGenericStageInfo,
  getStageNameFromWorkflow,
  getStageTrail,
  isAccountsPayableWorkflow,
  isApResultAgentBlock,
  type WorkflowStageStep,
} from '../../utils/workflow.utils'
import InitiateSubWorkflowButton from '../sub-workflow/InitiateSubWorkflowButton'
import ParentRequestLink from '../sub-workflow/ParentRequestLink'
import SubWorkflowRequest from '../sub-workflow/SubWorkflowRequest'
import {
  getMissingMandatoryFieldsList,
  getTimeRangeFromFields,
  isFieldFilled,
  isFieldRequired,
  isTimeInRange,
} from '../workflow-request/utils/fieldRendering'
import {
  attachmentToFormFileValue,
  getFirstFileUploadField,
  getFirstReceivedAttachment,
  getFormPanels,
  getWorkflowRepositoryId,
  hasStoredFileValue,
  isFileUploadField,
  seedGmailFirstFileUpload,
  seedWorkflowFileFieldsFromAttachments,
  shouldSeedFirstFileUploadFromAttachment,
} from '../workflow-request/utils/gmailFormAttachment'
import { isRejectLikeAction } from './components/actionButtonStyle'
import ActionPrompts, {
  type ActionPromptNeeds,
  type ActionPromptResult,
  getActionPromptNeeds,
  hasActionPrompts,
} from './components/ActionPrompts'
import {
  apResultAgentData,
  genericHeaderFacts,
} from './components/agent-result/agentResultModel'
import {
  collectFormFields,
  collectFormTableFields,
} from './components/generic-overview/AgentEditableTables'
import { isDocumentGenerateBlock } from './components/generic-overview/documentGenerateTemplate'
import GenericRequestOverview from './components/generic-overview/GenericRequestOverview'
import { summarizeQuoteResult } from './components/generic-overview/quoteResultUtils'
import Header from './components/Header'
import ReinitiateRequestButton from './components/ReinitiateRequestButton'
import RequestConnectedForms from './components/RequestConnectedForms'
import Overview from './components/sections/overview/Overview'
import { useRequestConnectedForms } from './components/useRequestConnectedForms'
import ForwardPopover from './ForwardPopover'

const cleanKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace('number', 'no')
    .replace('num', 'no')
    .replace('amt', 'amount')
    .replace('val', 'value')

const matchKeysLoosely = (key1: string, key2: string): boolean => {
  return cleanKey(key1) === cleanKey(key2)
}

const findPONumberInObject = (obj: any): string | null => {
  if (!obj || typeof obj !== 'object') return null

  const extractStringValue = (val: any): string | null => {
    if (val == null) return null
    if (typeof val === 'object') {
      const innerVal =
        val['Invoice Value'] ||
        val['InvoiceValue'] ||
        val['PO Value'] ||
        val['POValue'] ||
        val['value'] ||
        val['val']
      if (innerVal !== undefined) return extractStringValue(innerVal)
      return null
    }
    const str = String(val).trim()
    return str !== '' && str !== '-' && str.toUpperCase() !== 'N/A' ? str : null
  }

  for (const key of Object.keys(obj)) {
    const lowerKey = key.toLowerCase()
    const isStrictPOKey =
      lowerKey === 'po' ||
      lowerKey === 'po_number' ||
      lowerKey === 'ponumber' ||
      lowerKey === 'po number' ||
      lowerKey === 'po_no' ||
      lowerKey === 'pono' ||
      lowerKey === 'po no' ||
      lowerKey === 'purchase_order' ||
      lowerKey === 'purchaseorder' ||
      lowerKey === 'purchase_order_number' ||
      lowerKey === 'purchaseorder_number' ||
      lowerKey === 'purchase order number' ||
      lowerKey === 'purchase_order_no' ||
      lowerKey === 'purchaseorder_no' ||
      lowerKey === 'purchase order no' ||
      lowerKey === 'rxwlghillrremmrqlk9mj' ||
      lowerKey.includes('purchase order') ||
      lowerKey.includes('purchase_order') ||
      lowerKey.includes('purchaseorder')

    if (isStrictPOKey) {
      if (
        !lowerKey.includes('value') &&
        !lowerKey.includes('amount') &&
        !lowerKey.includes('total') &&
        !lowerKey.includes('date') &&
        !lowerKey.includes('price')
      ) {
        const extracted = extractStringValue(obj[key])
        if (extracted && extracted !== '-' && extracted !== '') {
          return extracted
        }
      }
    }
  }

  return null
}

const extractPONumber = (
  row: any,
  formModel: any,
  invoiceHeader: any,
  currentAgentData: any,
): string => {
  if (!row) return ''

  const fromForm =
    findPONumberInObject(formModel) ||
    findPONumberInObject(row.formData?.fields) ||
    findPONumberInObject(row.formData)
  if (fromForm) return fromForm

  const fromAgentHeader = findPONumberInObject(invoiceHeader)
  if (fromAgentHeader) return fromAgentHeader

  const fromPOMatching = findPONumberInObject(currentAgentData?.po_matching)
  if (fromPOMatching) return fromPOMatching

  const fromAgent = findPONumberInObject(currentAgentData)
  if (fromAgent) return fromAgent

  const fromSelected = findPONumberInObject(row)
  if (fromSelected) return fromSelected

  return ''
}

const safeJsonParse = (val: any, fallback: any = null) => {
  if (typeof val === 'string' && val !== '') {
    try {
      return JSON.parse(val)
    } catch {
      return fallback
    }
  }
  return val
}

const parseFormJson = (formJson: any): any => {
  if (!formJson) return null

  let form = safeJsonParse(formJson, null)
  if (!form) return null

  if (typeof form === 'object' && 'formJson' in form) {
    const inner = safeJsonParse(form.formJson, form.formJson)
    if (inner && typeof inner === 'object') {
      form = inner
    }
  }

  return form
}

export const buildFieldMetaMap = (
  workflow: any,
  fallbackFormJson?: any,
): Map<string, { label: string; originalId?: string; type: string }> => {
  const metaMap = new Map<
    string,
    { label: string; originalId?: string; type: string }
  >()
  const rawWf = requestStore.getState().rawWorkflowData
  const formJson =
    workflow?.formJson ||
    workflow?.workflowJson?.formJson ||
    workflow?.workflowJson ||
    workflow?.formDefinition ||
    workflow?.forms?.[0]?.formJson ||
    fallbackFormJson ||
    rawWf?.formJson ||
    rawWf?.workflowJson?.formJson ||
    rawWf?.workflowJson ||
    rawWf?.formDefinition
  const form = parseFormJson(formJson)

  const addControl = (c: any) => {
    if (!c) return
    if (c.matrixTypeSettings) return

    const id = c.id
    const jsonId = c.jsonId
    const name = c.name
    const label = c.label || c.name || jsonId || id || ''
    const type = c.type || c.control || c.controlType || ''

    if (isDecorativeFieldType(type) || isMatrixFieldType(type)) return

    const originalId = jsonId || id || name || ''

    if (!jsonId && !id && !name) return

    const entry = { label, originalId, type }
    const registerKey = (key: string) => {
      if (!key) return
      metaMap.set(String(key).toLowerCase(), entry)
      metaMap.set(normalizeFieldKey(key), entry)
    }

    registerKey(jsonId)
    registerKey(id)
    registerKey(name)
    registerKey(label)
  }

  const collectFormControls = (formObj: any): any[] => {
    if (!formObj || typeof formObj !== 'object') return []

    const controls: any[] = []
    const append = (list: unknown) => {
      if (Array.isArray(list)) controls.push(...list)
    }

    append(formObj.controllist)
    append(formObj.controlList)

    const panels = [
      ...(Array.isArray(formObj.panels) ? formObj.panels : []),
      ...(Array.isArray(formObj.secondaryPanels)
        ? formObj.secondaryPanels
        : []),
    ]

    panels.forEach((panel) => {
      append(panel?.controlList)
      append(panel?.controllist)
      append(panel?.fields)
    })

    return controls
  }

  if (form) {
    collectFormControls(form).forEach(addControl)
  }

  // Fallback: seed standard AP form controls so field labels (PO Number, Invoice No, etc.)
  // are ALWAYS resolved cleanly even if the workflow form is still loading asynchronously.
  if (apSetupPayloads?.formPayload) {
    collectFormControls(apSetupPayloads.formPayload).forEach((c) => {
      const id = c.id || c.jsonId || c.name
      if (id && !metaMap.has(String(id).toLowerCase())) {
        addControl(c)
      }
    })
  }

  return metaMap
}

export const normalizeFieldKey = (key: string): string =>
  String(key)
    .toLowerCase()
    .replace(/[\s-_]+/g, '')

export const resolveFieldMeta = (
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
  key: string,
) => {
  if (!key) return undefined

  return (
    metaMap.get(String(key).toLowerCase()) ||
    metaMap.get(normalizeFieldKey(key))
  )
}

export const getFieldValueFromSource = (
  fieldsSource: Record<string, unknown>,
  key: string,
): unknown => {
  if (!key || !fieldsSource) return undefined

  if (fieldsSource[key] !== undefined) return fieldsSource[key]

  const normalizedKey = normalizeFieldKey(key)
  for (const sourceKey of Object.keys(fieldsSource)) {
    if (normalizeFieldKey(sourceKey) === normalizedKey) {
      return fieldsSource[sourceKey]
    }
  }

  return undefined
}

const isFormScalarField = (
  meta: { label: string; originalId?: string; type: string },
  val: unknown,
) => {
  const fieldType = String(meta.type || '').toUpperCase()
  if (isDecorativeFieldType(fieldType) || isMatrixFieldType(fieldType))
    return false

  const isFileUpload = fieldType === 'FILE_UPLOAD' || fieldType === 'FILEUPLOAD'

  if (isFileUpload) return false
  return !isTableFieldValue(fieldType, val)
}

const appendMissingFormScalarFields = (
  target: Record<string, unknown>,
  fieldsSource: Record<string, unknown>,
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
) => {
  const seenOriginalIds = new Set<string>()

  metaMap.forEach((meta) => {
    const originalId = meta.originalId
    if (!originalId || seenOriginalIds.has(originalId)) return
    seenOriginalIds.add(originalId)

    const val = getFieldValueFromSource(fieldsSource, originalId)
    if (!isFormScalarField(meta, val)) return
    if (target[meta.label] !== undefined) return

    target[meta.label] = val ?? ''
  })
}

export const hasMeaningfulScalarValue = (val: unknown): boolean => {
  if (typeof val === 'string') {
    const str = val.trim()
    return str !== '' && str !== '-'
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    const str = String(val).trim()
    return str !== '' && str !== '-'
  }
  return false
}

const isTableFieldValue = (fieldType: string, val: unknown): boolean => {
  const normalizedType = fieldType.toUpperCase()
  const isTableType =
    normalizedType === 'TABLE' ||
    normalizedType === 'DYNAMIC_TABLE' ||
    normalizedType === 'DYNAMIC TABLE' ||
    normalizedType.includes('TABLE')

  if (isTableType) return true
  if (Array.isArray(val)) return true
  if (typeof val === 'string') {
    const trimmed = val.trim()
    return trimmed.startsWith('[') && trimmed.endsWith(']')
  }
  return false
}

export const shouldIncludeExtractedField = (
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
  key: string,
  val: unknown,
): boolean => {
  const meta = resolveFieldMeta(metaMap, key)
  const fieldType = String(meta?.type || '').toUpperCase()

  if (isDecorativeFieldType(fieldType) || isMatrixFieldType(fieldType))
    return false

  const isFileUpload = fieldType === 'FILE_UPLOAD' || fieldType === 'FILEUPLOAD'

  if (isFileUpload || isTableFieldValue(fieldType, val)) return false
  if (meta) return true
  if (metaMap.size === 0) return hasMeaningfulScalarValue(val)
  return hasMeaningfulScalarValue(val)
}

export const getExtractedFieldLabel = (
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
  key: string,
): string =>
  resolveFieldMeta(metaMap, key)?.label || getCanonicalFieldLabel(key) || key

export const parseTableFieldValue = (val: unknown): any[] => {
  if (Array.isArray(val)) return val
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }
  }
  return []
}

const getLineItemsTablePriority = (meta: {
  label: string
  originalId?: string
  type: string
}) => {
  const label = meta.label.toLowerCase()
  let priority = 0

  if (String(meta.type || '').toUpperCase() === 'DYNAMIC_TABLE') priority += 10
  if (label.includes('invoice') && label.includes('line')) priority += 30
  if (label.includes('extracted')) priority += 10
  if (label.includes('line item')) priority += 5

  return priority
}

export const appendTableFieldsToFormModel = (
  target: Record<string, unknown>,
  fieldsSource: Record<string, unknown>,
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
) => {
  const seenOriginalIds = new Set<string>()

  metaMap.forEach((meta) => {
    const originalId = meta.originalId
    if (!originalId || seenOriginalIds.has(originalId)) return
    if (!isTableType(meta.type)) return

    seenOriginalIds.add(originalId)

    const label = meta.label
    if (target[label] !== undefined) return

    const raw = getFieldValueFromSource(fieldsSource, originalId)
    const rows = parseTableFieldValue(raw)
    if (rows.length > 0) {
      target[label] = rows
    }
  })
}

export const findPreferredLineItemsTable = (
  metaMap: Map<string, { label: string; originalId?: string; type: string }>,
  formModel: Record<string, unknown>,
) => {
  const candidates: Array<{
    label: string
    priority: number
    rows: any[]
  }> = []

  const seenOriginalIds = new Set<string>()

  metaMap.forEach((meta) => {
    const originalId = meta.originalId
    if (!originalId || seenOriginalIds.has(originalId)) return
    if (!isTableType(meta.type)) return

    seenOriginalIds.add(originalId)

    const rows = parseTableFieldValue(formModel[meta.label])
    if (rows.length === 0) return

    candidates.push({
      label: meta.label,
      priority: getLineItemsTablePriority(meta),
      rows,
    })
  })

  candidates.sort((a, b) => b.priority - a.priority)
  return candidates[0] ?? null
}

export const buildFieldLabelMap = (
  workflow: any,
  fallbackFormJson?: any,
): Map<string, string> => {
  const labelMap = new Map<string, string>()
  const metaMap = buildFieldMetaMap(workflow, fallbackFormJson)
  metaMap.forEach((val, key) => {
    labelMap.set(key, val.label)
  })
  return labelMap
}

export const buildLabelToIdMap = (
  workflow: any,
  fallbackFormJson?: any,
): Map<string, string> => {
  const labelToIdMap = new Map<string, string>()
  const metaMap = buildFieldMetaMap(workflow, fallbackFormJson)
  metaMap.forEach((val) => {
    const label = val.label
    const originalId = val.originalId
    if (label && originalId) {
      labelToIdMap.set(label, originalId)
    }
  })
  return labelToIdMap
}

const mapFormModelToPayloadFields = (
  formModel: any,
  workflow: any,
  fallbackFormJson?: any,
) => {
  const fieldsPayload: any = {}
  const labelToIdMap = buildLabelToIdMap(workflow, fallbackFormJson)

  Object.keys(formModel).forEach((key) => {
    const val = formModel[key]
    const originalId = labelToIdMap.get(key) || key
    fieldsPayload[originalId] = val
  })

  return fieldsPayload
}

const parseFormDataObject = (formData: unknown): any => {
  if (!formData) return null
  if (typeof formData === 'object') return formData
  if (typeof formData === 'string') {
    try {
      return JSON.parse(formData)
    } catch {
      return null
    }
  }
  return null
}

export const resolveWorkflowFormContext = (
  selectedItem: any,
  request: any,
  rawWorkflowData: any,
  workflowFormId?: any,
) => {
  const itemFormDataObj = parseFormDataObject(selectedItem?.formData)
  const reqFormDataObj = parseFormDataObject(request?.formData)

  const resolvedFormId =
    selectedItem?.formId ||
    request?.formId ||
    itemFormDataObj?.formId ||
    reqFormDataObj?.formId ||
    rawWorkflowData?.formId ||
    rawWorkflowData?.wFormId ||
    rawWorkflowData?.settings?.general?.initiateUsing?.formId ||
    workflowFormId ||
    null

  const rawEntryId =
    selectedItem?.formEntryId ??
    request?.formEntryId ??
    itemFormDataObj?.formEntryId ??
    reqFormDataObj?.formEntryId ??
    selectedItem?.entryId ??
    request?.entryId ??
    0

  const resolvedFormEntryId =
    Number(rawEntryId) || (rawEntryId ? String(rawEntryId) : 0)

  const resolvedTransactionId =
    selectedItem?.transactionId || request?.transactionId || null

  const resolvedWorkflowId =
    rawWorkflowData?.id ||
    selectedItem?.workflowId ||
    request?.workflowId ||
    null

  return {
    itemFormDataObj,
    reqFormDataObj,
    resolvedFormEntryId,
    resolvedFormId,
    resolvedTransactionId,
    resolvedWorkflowId,
  }
}

const updateProcessInStore = (apAgentJobId: string | number, jobData: any) => {
  requestStore.setState((state) => {
    if (
      state.selectedItem &&
      String(state.selectedItem.apAgentJobId) === String(apAgentJobId)
    ) {
      const jobKey = `job-${apAgentJobId}`
      const hasJobProcess = state.processingProcesses.some(
        (p) => String(p.processId || p.id) === jobKey,
      )
      const updatedProcesses = hasJobProcess
        ? state.processingProcesses.map((p) =>
            String(p.processId || p.id) === jobKey
              ? {
                  ...p,
                  apAgentJobId: null,
                  id: jobData.instanceId,
                  processId: jobData.instanceId,
                }
              : p,
          )
        : state.processingProcesses

      return {
        processingProcesses: updatedProcesses,
        selectedItem: {
          ...state.selectedItem,
          apAgentJobId: null,
          id: jobData.instanceId,
          processId: jobData.instanceId,
        },
      }
    }
    return {}
  })
}

const handleJobData = (
  apAgentJobId: string | number,
  jobData: any,
  setJobStatus: (status: any) => void,
  stopPolling: () => void,
) => {
  const percentRaw =
    jobData.percent === undefined ? jobData.Percent : jobData.percent
  const percentNum =
    percentRaw !== undefined && percentRaw !== null
      ? Number(percentRaw)
      : Number.NaN
  const percent = Number.isNaN(percentNum) ? undefined : percentNum

  const stage = jobData.stage || 'OCR Extraction'
  const message = jobData.message || jobData.hangfireStatus || ''
  // Sandbox: the AP agent added a missing PO to the purchase order records.
  showApPoRecordToast(apAgentJobId, jobData.message)
  const isFailed = isJobStatusFailed(jobData)
  const isCompleted =
    isFailed ||
    jobData.isTerminal ||
    jobData.stage === 'COMPLETED' ||
    jobData.hangfireStatus === 'Succeeded'

  setJobStatus({
    errorMessage: jobData.errorMessage || '',
    hangfireStatus: jobData.hangfireStatus || '',
    isCompleted,
    message: jobData.message || '',
    percent,
    stage,
  })

  // Sync to global store
  const jobKey = `job-${apAgentJobId}`
  requestStore.getState().setJobStatus(jobKey, {
    apAgentJobId,
    errorMessage: jobData.errorMessage || '',
    hangfireStatus: jobData.hangfireStatus || '',
    isCompleted,
    message,
    percent,
    stage,
  })

  if (jobData.instanceId) {
    requestStore.getState().setJobMapping(apAgentJobId, jobData.instanceId)
    requestStore.getState().setJobStatus(String(jobData.instanceId), {
      apAgentJobId,
      errorMessage: jobData.errorMessage || '',
      hangfireStatus: jobData.hangfireStatus || '',
      isCompleted,
      message,
      percent,
      stage,
    })
  }

  requestStore
    .getState()
    .updateProcessingProcess(String(`job-${apAgentJobId}`), {
      percent,
      stage: jobData.stage || 'Initializing....',
    })

  if (isFailed) {
    stopPolling()
    markApAgentJobHandled(apAgentJobId)
    stopFailedApAgentJob(apAgentJobId, jobData)
    return
  }

  if (isCompleted) {
    stopPolling()
    if (jobData.instanceId) {
      updateProcessInStore(apAgentJobId, jobData)
    }
  }
}

const isFormDataEmpty = (formData: any): boolean => {
  if (!formData) return true
  if (typeof formData === 'string') {
    try {
      const parsed = JSON.parse(formData)
      const fields = parsed?.fields || parsed || {}
      return Object.keys(fields).length === 0
    } catch {
      return true
    }
  }
  if (typeof formData === 'object') {
    const fields = formData.fields || formData || {}
    return Object.keys(fields).length === 0
  }
  return true
}

const useJobPolling = (
  apAgentJobId: string | number | undefined,
  onJobData?: (jobData: any) => void,
) => {
  const { jobStatuses, processingProcesses } = requestStore()
  const [localStatus, setLocalStatus] = useState<{
    hangfireStatus: string
    isCompleted?: boolean
    message: string
    percent?: number
    stage: string
  } | null>(null)

  const onJobDataRef = useRef(onJobData)
  useEffect(() => {
    onJobDataRef.current = onJobData
  }, [onJobData])

  const isPollingExternally = useMemo(() => {
    return processingProcesses.some(
      (p) => String(p.apAgentJobId) === String(apAgentJobId),
    )
  }, [processingProcesses, apAgentJobId])

  const jobKey = apAgentJobId ? `job-${apAgentJobId}` : ''
  const globalJobStatus = jobStatuses[jobKey]
  const prevJobStatusPercentRef = useRef<number | undefined>(undefined)
  const prevJobStatusStageRef = useRef<string | undefined>(undefined)

  // Listen to external global store updates to trigger callbacks
  useEffect(() => {
    if (isPollingExternally && globalJobStatus) {
      const hasChanged =
        globalJobStatus.percent !== prevJobStatusPercentRef.current ||
        globalJobStatus.stage !== prevJobStatusStageRef.current

      if (hasChanged) {
        if (onJobDataRef.current) {
          onJobDataRef.current(globalJobStatus)
        }
        prevJobStatusPercentRef.current = globalJobStatus.percent
        prevJobStatusStageRef.current = globalJobStatus.stage
      }
    }
  }, [globalJobStatus, isPollingExternally])

  // Fallback to local polling if not handled by ProcessingBackgroundManager
  useEffect(() => {
    if (!apAgentJobId || isPollingExternally) return

    let intervalId: any = null

    const pollJob = async () => {
      try {
        if (wasApAgentJobFinalized(apAgentJobId)) {
          if (intervalId) clearInterval(intervalId)
          return
        }
        const res = await workflowsApiV6.getApAgentJobStatus(
          String(apAgentJobId),
        )
        if (res.data) {
          handleJobData(apAgentJobId, res.data, setLocalStatus, () => {
            if (intervalId) clearInterval(intervalId)
          })
          if (onJobDataRef.current) {
            onJobDataRef.current(res.data)
          }
        }
      } catch (err) {
        console.error('Error polling AP Agent job:', err)
      }
    }

    pollJob()
    intervalId = setInterval(pollJob, 5000)

    return () => {
      if (intervalId) clearInterval(intervalId)
    }
  }, [apAgentJobId, isPollingExternally])

  if (isPollingExternally && globalJobStatus) {
    return {
      hangfireStatus: globalJobStatus.hangfireStatus || '',
      isCompleted: globalJobStatus.isCompleted,
      message: globalJobStatus.message || '',
      percent: globalJobStatus.percent,
      stage: globalJobStatus.stage || '',
    }
  }

  return localStatus
}

const parseFieldsSource = (formData: any): any => {
  if (!formData) return {}
  if (typeof formData === 'string') {
    try {
      const parsed = JSON.parse(formData)
      return parsed?.fields || parsed || {}
    } catch {
      return {}
    }
  }
  if (typeof formData === 'object') {
    return formData.fields || formData || {}
  }
  return {}
}

const mergeFormData = (base: any, override: any): any => {
  const baseParsed = parseFieldsSource(base)
  const overrideParsed = parseFieldsSource(override)

  const merged = { ...baseParsed }
  Object.keys(overrideParsed).forEach((key) => {
    const val = overrideParsed[key]
    if (val !== undefined && val !== null && val !== '' && val !== '-') {
      merged[key] = val
    } else if (
      merged[key] === undefined ||
      merged[key] === null ||
      merged[key] === '' ||
      merged[key] === '-'
    ) {
      merged[key] = val
    }
  })
  return merged
}

const mergeInvoiceHeader = (cleanFields: any, invoiceHeader: any) => {
  if (!invoiceHeader) return
  for (const key of Object.keys(invoiceHeader)) {
    const existingKey = Object.keys(cleanFields).find((k) =>
      matchKeysLoosely(k, key),
    )
    if (existingKey) {
      const val = cleanFields[existingKey]
      if (!val || val === '-' || val === '') {
        cleanFields[existingKey] = invoiceHeader[key]
      }
    }
  }
}

// Generic (non-Accounts-Payable) tickets keep their form data field-id-keyed
// (the shape WorkflowFormRenderer/FieldRenderer read and write, same as the
// New Request compose flow) rather than the AP flow's label-keyed formModel.
const safeParseFormData = (formData: unknown): Record<string, any> => {
  if (!formData) return {}
  if (typeof formData === 'object') {
    const fields = (formData as any).fields || formData || {}
    return fields && typeof fields === 'object' ? { ...fields } : {}
  }
  if (typeof formData === 'string') {
    try {
      const parsed = JSON.parse(formData)
      return parsed?.fields || parsed || {}
    } catch {
      return {}
    }
  }
  return {}
}

const parseCleanFields = (
  activeItem: any,
  selectedWorkflow: any,
  formDefinition: any,
  invoiceHeader: any,
): any => {
  if (!activeItem) return {}

  const metaMap = buildFieldMetaMap(selectedWorkflow, formDefinition)
  const cleanFields: any = {}
  const fieldsSource = parseFieldsSource(activeItem.formData)

  const parseIfJsonString = (val: any) => {
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (
        (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
        (trimmed.startsWith('{') && trimmed.endsWith('}'))
      ) {
        try {
          return JSON.parse(trimmed)
        } catch {
          // Keep original
        }
      }
    }
    return val
  }

  Object.keys(fieldsSource).forEach((key) => {
    let val = getFieldValueFromSource(fieldsSource, key) ?? fieldsSource[key]
    val = parseIfJsonString(val)

    if (!shouldIncludeExtractedField(metaMap, key, val)) return

    const label = getExtractedFieldLabel(metaMap, key)
    cleanFields[label] = val
  })

  appendMissingFormScalarFields(cleanFields, fieldsSource, metaMap)
  appendTableFieldsToFormModel(cleanFields, fieldsSource, metaMap)
  mergeInvoiceHeader(cleanFields, invoiceHeader)

  return cleanFields
}

const CONTROL_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const ROW_ALIAS_KEYS = new Set([
  '#',
  'Description',
  'Discount',
  'Price',
  'Product',
  'Qty',
  'Subtotal',
])

const columnTitle = (column: any) =>
  String(column?.label || column?.name || '')
    .trim()
    .toLowerCase()

/** "quote_2 Total", "quote_3 Subtotal", "ALT Freight", "OPT HST" ... */
const QUOTE_VARIANT_TOTAL_LABEL =
  /^(quote[\s_-]*[23]|alt|opt)\b[\s_:-]*(sub[\s_-]?total|total|freight|discount|hst|gst|tax)$/i

const isBlankStoredValue = (value: unknown) =>
  value == null || (typeof value === 'string' && value.trim() === '')

/** "Freight", "Discount", "quote_2 Freight", "ALT Discount" ... (any quote tab). */
const isQuoteAdjustmentLabel = (label: string) => {
  const compact = label
    .trim()
    .replace(/^(quote[\s_-]*\d|alt|opt)\b[\s_:-]*/i, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
  return compact.endsWith('freight') || compact.endsWith('discount')
}

/**
 * Blank Freight / Discount values are saved as 0 (the quote view already
 * shows them as 0). Applied to the API payload only, so a blank value can
 * still fall back to the agent's figure on screen.
 */
const fillBlankQuoteAdjustments = (
  panels: any[] | undefined,
  values: Record<string, any>,
) => {
  const next = { ...values }
  for (const panel of panels || []) {
    for (const field of panel?.fields || []) {
      const id = field?.id
      if (!id || field?.settings?.specific?.tableColumns) continue
      if (!isQuoteAdjustmentLabel(String(field?.label || ''))) continue
      if (isBlankStoredValue(next[id])) next[id] = 0
    }
  }
  return next
}

/** Drop label copies. Line values stay on the column control id. */
const storeFormValues = (
  panels: any[] | undefined,
  values: Record<string, unknown>,
  calc?: { panels: any[]; rules: any[] },
) => {
  // Calculate like the create screen: normalized panels (V6 formula tokens)
  // plus the form's rules. Without them a calculated field falls back to its
  // base formula and shows the wrong total.
  const calculated = applyCalculatedFields(
    calc?.panels.length ? calc.panels : panels,
    values,
    calc?.rules,
  ) as Record<string, any>
  const fields = (panels || []).flatMap((panel) => panel?.fields || [])
  const headings = new Set<string>()
  const columnsByFieldId = new Map<string, any[]>()
  for (const field of fields) {
    const label = String(field?.label || '').trim()
    if (label) headings.add(label)
    const columns = field?.settings?.specific?.tableColumns
    if (field?.id && Array.isArray(columns))
      columnsByFieldId.set(field.id, columns)
  }

  // Quote 2 / Quote 3 totals are Calculated fields whose formula often cannot
  // be evaluated (a blank operand makes it fail), which would wipe the total
  // the quote view just saved from the line items. Keep the saved value; it
  // is what move-next and the document preview send.
  for (const field of fields) {
    const id = field?.id
    if (
      !id ||
      !QUOTE_VARIANT_TOTAL_LABEL.test(String(field?.label || '').trim())
    ) {
      continue
    }
    if (isBlankStoredValue(calculated[id]) && !isBlankStoredValue(values[id])) {
      calculated[id] = values[id]
    }
  }

  const next: Record<string, any> = {}
  for (const [key, value] of Object.entries(calculated)) {
    if (
      !CONTROL_ID.test(key) &&
      (headings.has(key) || /^(quote_[23]|ALT|OPT)\b/i.test(key))
    ) {
      continue
    }
    if (Array.isArray(value) && columnsByFieldId.has(key)) {
      const columns = columnsByFieldId.get(key) || []
      const qtyCol = columns.find((col) => columnTitle(col) === 'qty')
      const priceCol = columns.find((col) => columnTitle(col) === 'price')
      const discountCol = columns.find((col) => columnTitle(col) === 'discount')
      const subtotalCol = columns.find((col) => columnTitle(col) === 'subtotal')
      next[key] = value.map((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return row
        const hasControlId = Object.keys(row).some((cell) =>
          CONTROL_ID.test(cell),
        )
        if (!hasControlId) return row
        const stored: Record<string, any> = {}
        for (const [cell, cellValue] of Object.entries(row)) {
          if (ROW_ALIAS_KEYS.has(cell)) continue
          stored[cell] = cellValue
        }
        if (qtyCol?.id && priceCol?.id && subtotalCol?.id) {
          const asNumber = (value: unknown) => {
            if (value == null || String(value).trim() === '') return 0
            const parsed = Number(String(value).replace(/[$,%\s]/g, ''))
            return Number.isFinite(parsed) ? parsed : 0
          }
          const qty = asNumber(row[qtyCol.id] ?? row.Qty)
          const price = asNumber(row[priceCol.id] ?? row.Price)
          const discount = discountCol?.id
            ? asNumber(row[discountCol.id] ?? row.Discount)
            : 0
          const base = qty * price
          const subtotal =
            String(row._discountMode || '').toLowerCase() === 'amount'
              ? Math.max(0, base - qty * discount) // $ discount is per unit
              : base * (1 - discount / 100)
          stored[subtotalCol.id] = Math.round(subtotal * 100) / 100
        }
        return stored
      })
      continue
    }
    next[key] = value
  }
  return next
}

const normalizeAssigneeEmail = (value: unknown) => {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
  const angled = raw.match(/<([^>]+)>/)
  return (angled?.[1] || raw).trim()
}

const REINITIATE_ACTION = 'Re-initiate'

const Request = ({
  hideActions: hideActionsProp,
  isFourthItem,
  isThirdItem,
  item,
  workflowId,
  onBack,
  onNext,
  onPrev,
}: {
  hideActions?: boolean
  isFourthItem?: boolean
  isThirdItem?: boolean
  item?: any
  workflowId?: number | string
  onBack?: () => void
  onNext?: () => void
  onPrev?: () => void
}) => {
  const { t } = useLingui()
  // Trial ended (view only): the request can be read; its actions show disabled, and fields and share are locked.
  const trialViewOnly = useIsViewOnly()
  const hideActions = Boolean(hideActionsProp)
  const {
    activeTabValue,
    closeRequest,
    jobMappings,
    jobStatuses,
    processingProcesses,
    quoteRegenerationPending,
    rawWorkflowData,
    requestListTab,
    selectedItem: storeSelectedItem,
    selectedWorkflow,
    selectedWorkflowId,
    workflowRefresh,
  } = requestStore((state) => state)

  const openedItem = item || storeSelectedItem
  // Set when the detail finds a newer Inbox step for this request (the agent
  // moved it on after it was opened). Actions, buttons and the submit then
  // use that step instead of the old agent transaction.
  const [nextStep, setNextStep] = useState<any>(null)
  const selectedItem = useMemo(() => {
    if (!nextStep || !openedItem) return openedItem
    const openedInstance =
      openedItem.workflowInstanceId || openedItem.processId || openedItem.id
    if (String(nextStep.workflowInstanceId) !== String(openedInstance)) {
      return openedItem
    }
    return {
      ...openedItem,
      activityId: nextStep.activityId,
      activityUserEmail: nextStep.activityUserEmail,
      lastActionStageName: nextStep.lastActionStageName,
      lastActionStageType: nextStep.lastActionStageType,
      review: nextStep.review,
      ruleId: nextStep.ruleId,
      stage: nextStep.stage,
      stageType: nextStep.stageType,
      transactionCreatedAt: nextStep.transactionCreatedAt,
      transactionId: nextStep.transactionId,
    }
  }, [openedItem, nextStep])
  const resolvedWorkflowId =
    selectedWorkflow?.id || workflowId || selectedWorkflowId
  const isGenericWorkflow = !isAccountsPayableWorkflow(rawWorkflowData)

  const workflowFormId =
    rawWorkflowData?.formId ||
    rawWorkflowData?.wFormId ||
    rawWorkflowData?.settings?.general?.initiateUsing?.formId ||
    selectedItem?.formId ||
    null

  const hasWorkflowFormPanels = getFormPanels(rawWorkflowData).length > 0

  // Fetched once here (rather than separately inside the header badge and
  // the overview's own Attachments panel) so the header's attachment count,
  // the overview's file-field display, and the Attachments panel list all
  // agree on the same data.
  const genericInstanceId =
    selectedItem?.workflowInstanceId || selectedItem?.processId

  const {
    data: genericAttachments,
    hasFetched: genericAttachmentsFetched,
    refetch: refetchGenericAttachments,
  } = useAttachments(
    resolvedWorkflowId,
    genericInstanceId,
    isGenericWorkflow && !!resolvedWorkflowId && !!genericInstanceId,
  )

  // Same idea as genericAttachments above - keep the header's comment
  // count and the Comments panel reading from the same live list instead
  // of the stale selectedItem.commentsCount from the list row.
  const { data: genericComments, refetch: refetchGenericComments } =
    useComments(
      resolvedWorkflowId,
      genericInstanceId,
      isGenericWorkflow && !!resolvedWorkflowId && !!genericInstanceId,
    )

  const [activeTab, setActiveTab] = useState<string>(
    activeTabValue || 'Overview',
  )
  const rowId = selectedItem?.processId || selectedItem?.id
  let apAgentJobId = selectedItem?.apAgentJobId
  if (!apAgentJobId && rowId) {
    const mappedJobId = Object.keys(jobMappings || {}).find(
      (key) => String(jobMappings[key]) === String(rowId),
    )
    if (mappedJobId) {
      apAgentJobId = mappedJobId
    } else {
      const statusObj = Object.values(jobStatuses || {}).find(
        (status: any) =>
          String(status?.apAgentJobId) === String(rowId) ||
          String(status?.instanceId) === String(rowId),
      ) as any
      if (statusObj?.apAgentJobId) {
        apAgentJobId = statusObj.apAgentJobId
      }
    }
  }
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState<boolean>(false)
  const [activeAction, setActiveAction] = useState<string | null>(null)
  const [rightView, setRightView] = useState<
    'overview' | 'history' | 'attachments' | 'comments' | 'subProcess'
  >('overview')
  const [isEditing, setIsEditing] = useState<boolean>(false)

  // Ensure Hangfire job polling is registered when the open request already
  // carries an apAgentJobId (create/move/list), matching AP FileUpload.
  useEffect(() => {
    if (!apAgentJobId) return
    registerApAgentJobProcessing({
      apAgentJobId,
      processId: selectedItem?.processId || selectedItem?.id || rowId,
      requestNo: selectedItem?.requestNo || selectedItem?.reqNo,
      stage: selectedItem?.stage || selectedItem?.currentStage || 'Processing',
      transactionId: selectedItem?.transactionId,
      workflowId:
        selectedItem?.workflowId || resolvedWorkflowId || rawWorkflowData?.id,
    })
  }, [
    apAgentJobId,
    rawWorkflowData?.id,
    resolvedWorkflowId,
    rowId,
    selectedItem?.currentStage,
    selectedItem?.id,
    selectedItem?.processId,
    selectedItem?.reqNo,
    selectedItem?.requestNo,
    selectedItem?.stage,
    selectedItem?.transactionId,
    selectedItem?.workflowId,
  ])
  const openPlayground = usePlaygroundStore((state) => state.open)
  const setPlaygroundContext = usePlaygroundStore((state) => state.setContext)

  const initialProcessing = useMemo(() => {
    const stage = selectedItem?.stage || selectedItem?.currentStage
    const blocks = rawWorkflowData?.workflowJson?.blocks || []
    const activityBlock = blocks.find(
      (b: any) => String(b.id) === String(selectedItem?.activityId || ''),
    )
    // The live transaction stage wins. A manual "Qualify" step is
    // INTERNAL_ACTOR even when an earlier agent block is also named Qualify.
    const blockType = String(
      selectedItem?.stageType || activityBlock?.type || '',
    ).toUpperCase()
    const stageName = String(stage || '').toLowerCase()
    const currentIsAgent =
      blockType.includes('AGENT') ||
      (!selectedItem?.stageType &&
        !activityBlock &&
        stageName.includes('agent'))

    // Checker / maker steps still need Verify, Approve, or Submit.
    // Only the agent node itself waits on a response.
    if (!currentIsAgent) return false

    const fromStore =
      processingProcesses.some(
        (p) =>
          String(p.processId || p.id) ===
          String(selectedItem?.processId || selectedItem?.id),
      ) || selectedItem?.isProcessing

    if (fromStore) return true

    const isAgentStage = blocks.some(
      (b: any) => b.type?.includes('AGENT') && b.settings?.label === stage,
    )
    const hasDecision = !!(
      selectedItem?.qualifyAgentResponse?.qualifier_result ||
      selectedItem?.agentResponse ||
      selectedItem?._agentData?.length
    )

    return isAgentStage && !hasDecision
  }, [processingProcesses, selectedItem, rawWorkflowData])

  const {
    data: request,
    dataUpdatedAt: requestUpdatedAt,
    isLoading,
  } = useRequestDetail(
    resolvedWorkflowId,
    selectedItem?.processId,
    selectedItem?.transactionId,
    initialProcessing,
    workflowFormId,
    // While Hangfire is running, only poll ap-agent/jobs — not inbox/sent/completed.
    Boolean(apAgentJobId) && !jobStatuses?.[`job-${apAgentJobId}`]?.isCompleted,
  )

  // Multi-form workflows: the request's other forms, as this stage may see them.
  const connectedForms = useRequestConnectedForms({
    firstFormId: workflowFormId,
    instanceId: isGenericWorkflow
      ? selectedItem?.workflowInstanceId || request?.workflowInstanceId
      : null,
    workflowId: isGenericWorkflow ? resolvedWorkflowId : null,
  })

  useEffect(() => {
    if (request?._supersedesOpened) setNextStep(request)
  }, [request])

  // Fetch workflow (+ form schema) when missing, mismatched, or panels empty.
  // Opening another ticket on the same workflow used to skip the form GET,
  // leaving Qualify/Extracted Data without field labels.
  useEffect(() => {
    if (!resolvedWorkflowId) return
    const idMismatch =
      !rawWorkflowData ||
      String(rawWorkflowData.id) !== String(resolvedWorkflowId)
    if (!idMismatch && hasWorkflowFormPanels) return

    let cancelled = false
    const fetchWorkflow = async () => {
      try {
        const res = await workflowsApiV6.getWorkflowById(
          String(resolvedWorkflowId),
        )
        if (cancelled || !res?.data) return
        const wf = res.data
        const parseJsonSafe = (val: any) => {
          if (!val) return null
          if (typeof val === 'object') return val
          if (typeof val === 'string') {
            try {
              return JSON.parse(val)
            } catch {
              return null
            }
          }
          return null
        }
        const wfJson = parseJsonSafe(wf.workflowJson)
        const flowJsonParsed = parseJsonSafe(wf.flowJson)

        const wFormId =
          wf.formId ??
          wf.wFormId ??
          wf.settings?.general?.initiateUsing?.formId ??
          wfJson?.settings?.general?.initiateUsing?.formId ??
          flowJsonParsed?.settings?.general?.initiateUsing?.formId ??
          wf.form ??
          workflowFormId ??
          ''
        let formJson = wf.formJson
        if (wFormId) {
          const formRes = await formApi.getFormDataById(String(wFormId))
          if (formRes?.data) {
            formJson =
              formRes.data._json ?? formRes.data.formJson ?? formRes.data
          }
        }
        if (cancelled) return
        requestStore
          .getState()
          .setRawWorkflowData({ ...wf, formJson, id: resolvedWorkflowId })
      } catch (e) {
        console.error(
          'Error loading raw workflow data in Request detail view:',
          e,
        )
      }
    }
    fetchWorkflow()
    return () => {
      cancelled = true
    }
  }, [
    resolvedWorkflowId,
    rawWorkflowData?.id,
    hasWorkflowFormPanels,
    workflowFormId,
  ])

  // When ticket detail returns a form definition and the store has no panels,
  // merge it so generic overview / agent views get field labels.
  useEffect(() => {
    const def = request?._formDefinition
    if (!def || !rawWorkflowData || hasWorkflowFormPanels) return
    const formJson = def.formJson ?? def
    if (!formJson || getFormPanels({ formJson }).length === 0) return
    requestStore.getState().setRawWorkflowData({
      ...rawWorkflowData,
      formId: request?.formId || rawWorkflowData.formId,
      formJson,
    })
  }, [
    request?._formDefinition,
    request?.formId,
    rawWorkflowData,
    hasWorkflowFormPanels,
  ])

  // Prefer ticket form definition immediately even before store merge settles.
  const overviewWorkflowData = useMemo(() => {
    if (hasWorkflowFormPanels || !rawWorkflowData) return rawWorkflowData
    const def = request?._formDefinition
    if (!def) return rawWorkflowData
    const formJson = def.formJson ?? def
    if (!formJson || getFormPanels({ formJson }).length === 0) {
      return rawWorkflowData
    }
    return { ...rawWorkflowData, formJson }
  }, [rawWorkflowData, request?._formDefinition, hasWorkflowFormPanels])

  // Stages reported by the generic overview → compact trail in the header.
  const [workflowStages, setWorkflowStages] = useState<WorkflowStageStep[]>([])
  const stageTrail = useMemo(
    () => getStageTrail(workflowStages, overviewWorkflowData),
    [overviewWorkflowData, workflowStages],
  )
  // Synchronize store's selectedItem with the loaded request data
  useEffect(() => {
    if (request && selectedItem) {
      const keysToSync = [
        'stageType',
        'stage',
        'status',
        'decision',
        'activityId',
        'attachmentCount',
        'commentsCount',
      ] as const

      const hasChanges = keysToSync.some(
        (key) => key in request && request[key] !== selectedItem[key],
      )

      if (hasChanges) {
        requestStore.setState({
          selectedItem: {
            ...selectedItem,
            ...request,
            // Keep Hangfire job id from the in-flight create/move — detail
            // list payloads usually omit it and would wipe live job messages.
            apAgentJobId:
              selectedItem.apAgentJobId || request.apAgentJobId || null,
            isProcessing:
              selectedItem.isProcessing || request.isProcessing || false,
          },
        })
      }
    }
  }, [request, selectedItem])

  const agentDataList = request?._agentData || selectedItem?._agentData || []
  const qualifyResponse =
    request?.qualifyAgentResponse || selectedItem?.qualifyAgentResponse
  const hasAgentData =
    agentDataList.length > 0 || !!qualifyResponse?.qualifier_result
  // Generic Agent nodes (type AGENT): header amount, score and insight come
  // from their stored run records (P2-G). Legacy tickets have none.
  const hasGenericAgentNodes = Boolean(
    rawWorkflowData?.workflowJson?.blocks?.some?.((b: any) =>
      ['AGENT', 'DOCUMENT_CLASSIFICATION', 'PROMPT_AGENT'].includes(b?.type),
    ),
  )
  const genericAgentRuns = useAgentRuns(
    resolvedWorkflowId,
    selectedItem?.workflowInstanceId || selectedItem?.processId,
    undefined,
    { enabled: hasGenericAgentNodes },
  )
  const genericHeader = useMemo(
    () => genericHeaderFacts(genericAgentRuns.runs),
    [genericAgentRuns.runs],
  )
  // A generic Agent node that writes the AP result (apResult on): the ticket
  // shows the saved AP result row like an old AP Agent ticket.
  const hasApResultAgentNode = useMemo(
    () => extractBlocks(rawWorkflowData).some(isApResultAgentBlock),
    [rawWorkflowData],
  )
  // Workflow AI insight (summary + next action) generated for the step this request is on.
  const workflowAiInsight = selectedItem?.aiInsight || request?.aiInsight
  const hasWorkflowAiInsight = Boolean(
    workflowAiInsight?.summary || workflowAiInsight?.nextAction,
  )
  // True while a form file upload is in progress: actions wait until it finishes.
  const [isFormUploading, setIsFormUploading] = useState(false)

  const currentAgentData = useMemo(() => {
    // Generic Agent node with apResult on: the saved AP result row (duplicate
    // card, field scores, line matching, back order), header facts fill gaps.
    if (hasApResultAgentNode && !qualifyResponse?.qualifier_result) {
      const apRow = apResultAgentData(
        agentDataList.find((a: { id?: unknown }) => a.id === selectedAgentId) ||
          agentDataList[0],
        genericHeader,
      )
      if (apRow) return apRow
    }
    // Generic Agent node run: insight text and 0..100 score for the header.
    if (!qualifyResponse?.qualifier_result && genericHeader.insight) {
      return {
        decision: genericHeader.decision || undefined,
        reason: genericHeader.insight,
        score: genericHeader.score,
      }
    }
    // For Generic Workflows where AI Insights comes from Qualify Agent Response
    if (qualifyResponse?.qualifier_result) {
      return {
        reason:
          qualifyResponse.qualifier_result['Ai Insight'] ||
          qualifyResponse.qualifier_result['AI Insight'] ||
          qualifyResponse.qualifier_result['aiInsight'] ||
          qualifyResponse.qualifier_result['Detailed Reasoning'] ||
          qualifyResponse.qualifier_result.Reasoning ||
          qualifyResponse.qualifier_result.Decision,
        score: qualifyResponse.qualifier_result.Confidence,
        ...qualifyResponse.qualifier_result,
      }
    }
    const fromList =
      agentDataList.find((a: any) => a.id === selectedAgentId) ||
      agentDataList[0]
    if (fromList && Object.keys(fromList).length > 0) return fromList

    // If request or selectedItem has agentResponse or _agentResponse directly (e.g. opened from inbox)
    const directAgentResponse =
      request?.agentResponse ||
      request?._agentResponse ||
      selectedItem?.agentResponse ||
      selectedItem?._agentResponse
    if (directAgentResponse) {
      if (typeof directAgentResponse === 'string') {
        try {
          return JSON.parse(directAgentResponse)
        } catch {}
      } else if (typeof directAgentResponse === 'object') {
        return directAgentResponse
      }
    }

    return fromList || {}
  }, [
    agentDataList,
    genericHeader,
    hasApResultAgentNode,
    selectedAgentId,
    request,
    selectedItem,
    qualifyResponse,
  ])

  const invoiceHeader =
    currentAgentData?.['Extracted Invoice JSON']?.invoice_header

  const jobStatus = useJobPolling(apAgentJobId, (jobData) => {
    const isCompleted =
      jobData.isTerminal ||
      jobData.stage === 'COMPLETED' ||
      jobData.hangfireStatus === 'Succeeded'

    if (!isCompleted && jobData && jobData.formData) {
      const isEmpty = isFormDataEmpty(jobData.formData)
      if (!isEmpty) {
        const cleanFields = parseCleanFields(
          { formData: jobData.formData },
          selectedWorkflow,
          request?._formDefinition,
          invoiceHeader,
        )
        if (cleanFields && Object.keys(cleanFields).length > 0) {
          setFormModel(cleanFields)
        }
      }
    }

    if (isCompleted && apAgentJobId) {
      void finalizeApAgentJobIfSucceeded({
        apAgentJobId,
        jobData,
        queryClient,
        workflowId: resolvedWorkflowId,
      })
    }
  })

  const hasAgentDecision = request
    ? !!(
        request.review ||
        request._agentData?.[0]?.decision ||
        request.completedAtUtc ||
        request.qualifyAgentResponse?.qualifier_result ||
        request.agentResponse
      )
    : false
  const isCurrentlyProcessing =
    !hasAgentDecision && initialProcessing && !jobStatus?.isCompleted

  const actions = useMemo(() => {
    const list =
      request?._actions ||
      selectedItem?._actions ||
      storeSelectedItem?._actions ||
      []
    if (list.length === 0 && selectedItem?._actions) {
      return selectedItem._actions
    }
    if (list.length === 0 && storeSelectedItem?._actions) {
      return storeSelectedItem._actions
    }
    return list
  }, [request?._actions, selectedItem?._actions, storeSelectedItem?._actions])

  // Detail lookup also reads Sent/Completed. A different transaction must
  // not replace the person step the user opened from a stage tab.
  const stageRow = useMemo(() => {
    if (!request) return selectedItem
    if (!selectedItem) return request
    const openedTx = selectedItem.transactionId
    const loadedTx = request.transactionId
    if (
      openedTx &&
      loadedTx &&
      String(openedTx) !== String(loadedTx) &&
      !request._supersedesOpened
    ) {
      return selectedItem
    }
    return request
  }, [request, selectedItem])

  const isApAgentStage = stageRow?.stageType === 'AP_AGENT'

  const currentActivityId = stageRow?.activityId || selectedItem?.activityId

  const workflowGraph = useMemo(() => {
    const fromRaw = extractWorkflowGraph(rawWorkflowData)
    if (fromRaw.blocks.length || fromRaw.rules.length) return fromRaw
    return extractWorkflowGraph(selectedWorkflow)
  }, [rawWorkflowData, selectedWorkflow])

  const dynamicRules = useMemo(() => {
    const rules = workflowGraph.rules || []
    if (!currentActivityId) return []
    return rules.filter((rule: any) => {
      const fromId = rule.fromBlockId || rule.from || rule.source
      return String(fromId) === String(currentActivityId)
    })
  }, [workflowGraph, currentActivityId])

  const currentBlock = useMemo(() => {
    const blocks = workflowGraph.blocks || []
    if (!currentActivityId) {
      return blocks.find((b: any) => b.type === 'START') || null
    }
    return (
      blocks.find((b: any) => String(b.id) === String(currentActivityId)) ||
      null
    )
  }, [workflowGraph, currentActivityId])

  const hasDocumentGenerateAgent = useMemo(
    () =>
      (workflowGraph.blocks || []).some((block: any) =>
        isDocumentGenerateBlock(block),
      ),
    [workflowGraph],
  )
  const documentGenerated = Boolean(
    (request || selectedItem)?.documentGenerateResponse,
  )
  const onDocumentGenerateNode = useMemo(() => {
    if (!hasDocumentGenerateAgent) return false
    if (isDocumentGenerateBlock(currentBlock)) return true
    const stageType = String(
      stageRow?.stageType || selectedItem?.stageType || '',
    ).toUpperCase()
    if (stageType.includes('DOCUMENT_GENERATE')) return true
    const stage = String(
      stageRow?.stage ||
        stageRow?.currentStage ||
        selectedItem?.stage ||
        selectedItem?.currentStage ||
        '',
    ).toLowerCase()
    return (
      stage.includes('document generate') ||
      stage.includes('document generator')
    )
  }, [
    currentBlock,
    hasDocumentGenerateAgent,
    selectedItem?.currentStage,
    selectedItem?.stage,
    selectedItem?.stageType,
    stageRow,
  ])
  // The generated file is written after the agent finishes. Refresh the
  // shared attachment list so the header count, the attachments panel, and
  // the viewer strip (shown once more than one file exists) pick it up.
  useEffect(() => {
    if (!isGenericWorkflow || !hasDocumentGenerateAgent) return
    if (!resolvedWorkflowId || !genericInstanceId) return
    if (!onDocumentGenerateNode && !documentGenerated) return

    let cancelled = false
    // Agents post their comments alongside the generated file.
    const refresh = () => {
      if (cancelled) return
      void refetchGenericAttachments()
      void refetchGenericComments()
    }
    refresh()

    if (onDocumentGenerateNode) {
      const intervalId = window.setInterval(refresh, 4000)
      return () => {
        cancelled = true
        window.clearInterval(intervalId)
      }
    }

    const timers = [4000, 8000, 12000].map((ms) =>
      window.setTimeout(refresh, ms),
    )
    return () => {
      cancelled = true
      timers.forEach((id) => window.clearTimeout(id))
    }
  }, [
    documentGenerated,
    genericInstanceId,
    hasDocumentGenerateAgent,
    isGenericWorkflow,
    onDocumentGenerateNode,
    refetchGenericAttachments,
    refetchGenericComments,
    resolvedWorkflowId,
  ])

  // Generate PDF moves the request to the next stage at once, but the file is
  // written by the backend a little later, when this screen is no longer on
  // the Document Generate step (so the polling above has not started or has
  // stopped). Keep
  // refreshing the attachment list for a short while after the action, until
  // the list changes or the wait runs out.
  const [awaitingGeneratedDoc, setAwaitingGeneratedDoc] = useState<{
    baseline: string
    until: number
  } | null>(null)
  const genericAttachmentSignature = genericAttachments
    .map((file: any) => String(file?.itemId ?? file?.id ?? ''))
    .join(',')
  useEffect(() => {
    if (!awaitingGeneratedDoc) return
    if (
      genericAttachmentSignature !== awaitingGeneratedDoc.baseline ||
      Date.now() >= awaitingGeneratedDoc.until
    ) {
      setAwaitingGeneratedDoc(null)
      return
    }
    const intervalId = window.setInterval(() => {
      if (Date.now() >= awaitingGeneratedDoc.until) {
        setAwaitingGeneratedDoc(null)
        return
      }
      void refetchGenericAttachments()
    }, 3000)
    void refetchGenericAttachments()
    return () => window.clearInterval(intervalId)
  }, [
    awaitingGeneratedDoc,
    genericAttachmentSignature,
    refetchGenericAttachments,
  ])

  // Regenerated quote PDFs replace the old ones: reload the attachments.
  useEffect(() => {
    const refresh = () => {
      void refetchGenericAttachments()
      void refetchGenericComments()
    }
    window.addEventListener(REQUEST_ATTACHMENTS_CHANGED_EVENT, refresh)
    return () =>
      window.removeEventListener(REQUEST_ATTACHMENTS_CHANGED_EVENT, refresh)
  }, [refetchGenericAttachments, refetchGenericComments])

  // Agents post their comments with (or just after) their result, which
  // reaches this page through the detail poll, the Hangfire job poll or a
  // store update. Whenever any of that changes, reload the comments 3s later
  // so they show without closing and reopening the request.
  const agentDataSignature = [
    requestUpdatedAt,
    request?.stage,
    request?.transactionId,
    selectedItem?.stage || selectedItem?.currentStage,
    selectedItem?.transactionId,
    agentDataList.length,
    currentAgentData ? Object.keys(currentAgentData).length : 0,
    jobStatuses?.[`job-${apAgentJobId}`]?.isCompleted ? 1 : 0,
  ].join('|')
  useEffect(() => {
    if (!isGenericWorkflow || !resolvedWorkflowId || !genericInstanceId) return
    const timerId = window.setTimeout(() => {
      void refetchGenericComments()
    }, 3000)
    return () => window.clearTimeout(timerId)
  }, [
    agentDataSignature,
    genericInstanceId,
    isGenericWorkflow,
    refetchGenericComments,
    resolvedWorkflowId,
  ])

  // Agent nodes auto-route from their decision — do not surface their
  // QUALIFY / DISQUALIFY / MATCHED edges as clickable header buttons.
  // A request on a Workflow Connector waits for its sub-process; nobody acts
  // on it (it shows in Sent for the people who moved it there).
  const isConnectorStage =
    String(
      stageRow?.stageType ||
        selectedItem?.stageType ||
        currentBlock?.type ||
        '',
    ).toUpperCase() === 'WORKFLOW_CONNECTOR'

  const isAutoRoutedAgentStage = useMemo(() => {
    const liveType = String(
      stageRow?.stageType || selectedItem?.stageType || '',
    ).toUpperCase()
    // Person steps keep Approve / Submit / Reject. Only the agent node
    // itself auto-routes and must not show those edges as buttons.
    if (
      liveType === 'INTERNAL_ACTOR' ||
      liveType === 'USER' ||
      liveType.includes('MANUAL')
    ) {
      return false
    }
    const blockType = String(currentBlock?.type || '').toUpperCase()
    const type = liveType || blockType
    return type.includes('AGENT')
  }, [currentBlock?.type, stageRow?.stageType, selectedItem?.stageType])

  const currentBlockSettings: Record<string, any> = currentBlock?.settings || {}

  // Document e-Sign (stage setting): whether this user must still sign an
  // attachment before acting. Checked in validateBeforeAction.
  const signWorkflowId = String(rawWorkflowData?.id ?? '')
  const signInstanceId = String(
    selectedItem?.workflowInstanceId || request?.workflowInstanceId || '',
  )
  const { data: signStatus } = useQuery({
    enabled: Boolean(
      currentBlockSettings.documentSign && signWorkflowId && signInstanceId,
    ),
    queryKey: ['workflow-sign-status', signWorkflowId, signInstanceId],
    staleTime: 15_000,
    queryFn: () => getWorkflowSignStatus(signWorkflowId, signInstanceId),
  })

  // Outgoing workflow rules for the current activity are the source of truth
  // for which action buttons belong on this stage. Preferring
  // settings.actions instead pulls in stale prior-stage labels (e.g.
  // QUALIFY from the Qualify Agent) that are not edges from this block.
  const ruleActions = useMemo(() => {
    const configuredActions = currentBlockSettings?.actions || []
    const allRules = workflowGraph.rules || []
    let derivedActions: any[] = []

    if (dynamicRules.length > 0) {
      derivedActions = dynamicRules.map((rule: any) => {
        const actionName = rule.proceedAction || rule.action || 'Submit'
        return {
          // Button color chosen on the connection in the workflow builder.
          ...(rule.buttonColor ? { color: rule.buttonColor } : {}),
          label: actionName,
          value: actionName,
        }
      })
    } else if (configuredActions.length > 0) {
      // Fallback: block settings may list every historical action name.
      // Drop labels that only appear on *incoming* edges (the prior
      // stage's proceed action), so e.g. QUALIFY does not resurface on
      // the Manual User stage after the Qualify Agent.
      const incomingActionKeys = new Set(
        allRules
          .filter(
            (rule: any) =>
              String(rule.toBlockId || rule.to || '') ===
              String(currentActivityId || ''),
          )
          .map((rule: any) =>
            String(rule.proceedAction || rule.action || '')
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean),
      )

      const mapped = configuredActions.map((a: any) => ({
        label: a.actionName || 'Submit',
        value: a.actionName || 'Submit',
      }))
      const withoutIncoming = mapped.filter(
        (a: any) =>
          !incomingActionKeys.has(String(a.value || '').toLowerCase()),
      )
      derivedActions = withoutIncoming.length > 0 ? withoutIncoming : mapped
    }

    // De-dupe by action value while preserving rule order.
    const seen = new Set<string>()
    derivedActions = derivedActions.filter((a: any) => {
      const key = String(a.value || a.label || '').toLowerCase()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })

    if (
      currentBlockSettings?.isForwardEnabled ||
      currentBlockSettings?.isForwardUserEnabled ||
      currentBlockSettings?.forwardEnabled ||
      currentBlockSettings?.isForward ||
      currentBlockSettings?.internalForward
    ) {
      derivedActions.push({
        color: 'gray',
        label: 'Forward',
        value: 'Forward',
        variant: 'outline',
      })
    }

    return derivedActions
  }, [currentActivityId, currentBlockSettings, dynamicRules, workflowGraph])

  // Steps carry per-activity assignment (assignedToUserId); block
  // settings.users is the same data as authored in the workflow builder.
  // Only the user the current stage is actually assigned to should see the
  // action buttons for it.
  const assignedUserIds = useMemo(() => {
    if (!currentActivityId) return []

    const step = (rawWorkflowData?.steps || []).find(
      (s: any) => String(s.activityId) === String(currentActivityId),
    )
    if (step?.assignedToUserId) return [String(step.assignedToUserId)]

    const block = (workflowGraph.blocks || []).find(
      (b: any) => String(b.id) === String(currentActivityId),
    )
    return (block?.settings?.users || []).map(String)
  }, [rawWorkflowData, workflowGraph, currentActivityId])

  const isAssignedToCurrentUser = useMemo(() => {
    if (assignedUserIds.length === 0) return true
    const currentUserId = authUserStore.getState().session?.id
    return !!currentUserId && assignedUserIds.includes(String(currentUserId))
  }, [assignedUserIds])

  // The current activity's block carries the Manual User (INTERNAL_ACTOR)
  // settings authored in the workflow builder - assignment mode, checklist
  // items, document/signature requirements, mandatory fields.

  const assignedGroupIds = useMemo(
    () => (currentBlockSettings.groups || []).map(String),
    [currentBlockSettings],
  )

  const { data: usersResponse } = useQuery({
    queryFn: getUsers,
    queryKey: ['v6-users'],
  })
  const allUsersForAssignee = (usersResponse as any)?.data

  const { data: groupsResponse } = useQuery({
    queryFn: getGroups,
    queryKey: ['v6-groups'],
  })
  const allGroupsForAssignee = (groupsResponse as any)?.data

  const assigneeLabel = useMemo(() => {
    if (!currentBlock) return undefined
    const names: string[] = []
    if (assignedUserIds.length && Array.isArray(allUsersForAssignee)) {
      assignedUserIds.forEach((id: string) => {
        const u = (allUsersForAssignee as any[]).find(
          (candidate) => String(candidate.id ?? candidate.value) === id,
        )
        if (u) {
          names.push(
            u.name || u.value || u.loginName || u.email || `User ${id}`,
          )
        }
      })
    }
    if (assignedGroupIds.length && Array.isArray(allGroupsForAssignee)) {
      assignedGroupIds.forEach((id: string) => {
        const g = (allGroupsForAssignee as any[]).find(
          (candidate) => String(candidate.groupId ?? candidate.id) === id,
        )
        if (g) names.push(g.groupName || g.name || `Group ${id}`)
      })
    }
    if (currentBlockSettings.isManagerEnabled) names.push('Manager')
    if (currentBlockSettings.isToRequesterEnabled) names.push('Requester')
    if (currentBlockSettings.isCoordinatorEnabled) names.push('Coordinator')
    if (currentBlockSettings.isMasterUserEnabled)
      names.push('Master table lookup')
    if (!names.length) return undefined
    return `Pending with ${names.join(', ')}`
  }, [
    currentBlock,
    currentBlockSettings,
    assignedUserIds,
    assignedGroupIds,
    allUsersForAssignee,
    allGroupsForAssignee,
  ])

  // Task-requirement gating state (Checklist / Signature), from the Manual
  // User node's Phase-1 settings - reset whenever the active stage changes.
  const [checklistChecked, setChecklistChecked] = useState<
    Record<string, boolean>
  >({})
  const [signatureConfirmed, setSignatureConfirmed] = useState(false)
  useEffect(() => {
    setChecklistChecked({})
    setSignatureConfirmed(false)
  }, [currentActivityId, selectedItem?.transactionId])

  // Workflow Settings → tab names. An empty list means the request list
  // stays Inbox / Sent / Completed. A saved list replaces those buckets.
  const hasCustomTabConfig = useMemo(() => {
    const general =
      extractWorkflowGeneral(rawWorkflowData) ||
      extractWorkflowGeneral(selectedWorkflow)
    const configuredTabs = Array.isArray(general?.requestTabs)
      ? general.requestTabs
      : []
    return configuredTabs.length > 0
  }, [rawWorkflowData, selectedWorkflow])

  const sessionEmail = authUserStore((state) => {
    const session = state.session as any
    const identity = state.identity as any
    const candidates = [
      session?.email,
      session?.Email,
      session?.userEmail,
      session?.mail,
      session?.user?.email,
      session?.loginName,
      identity?.email,
      identity?.Email,
      identity?.userEmail,
      identity?.userName,
    ]
    for (const candidate of candidates) {
      const value = String(candidate || '').trim()
      if (value.includes('@')) return value
    }
    return ''
  })

  const isUserEmailMatched = useMemo(() => {
    const activityEmail = normalizeAssigneeEmail(
      stageRow?.activityUserEmail ||
        selectedItem?.activityUserEmail ||
        request?.activityUserEmail,
    )
    const currentUserEmail = normalizeAssigneeEmail(sessionEmail)

    if (activityEmail && currentUserEmail) {
      return activityEmail === currentUserEmail
    }
    return false
  }, [
    stageRow?.activityUserEmail,
    selectedItem?.activityUserEmail,
    request?.activityUserEmail,
    sessionEmail,
  ])

  const isInboxTab = useMemo(() => {
    const labels = [t`Inbox`, t`Invoices`, t`Exceptions`].map(String)
    return (
      isActionableListTab(requestListTab, labels) ||
      isActionableListTab(selectedItem?._listTab)
    )
  }, [requestListTab, selectedItem?._listTab, t])

  // Whether the signed-in user can act on this request at its current stage.
  // Drives both the header actions and whether the form is editable, so a
  // request with no action for this user (completed, someone else's stage,
  // an agent stage) is fully read-only.
  // Shared with "View" access: the inbox row carries action 0. The sharer's
  // own copy carries it too, so only the person it was shared with is
  // limited to viewing.
  const isViewOnlyShare = useMemo(() => {
    const rowAction = selectedItem?.action ?? request?.action
    if (rowAction === undefined || rowAction === null) return false
    if (Number(rowAction) !== 0) return false
    const sharedBy = String(
      selectedItem?.transactionModifiedBy ||
        request?.transactionModifiedBy ||
        '',
    ).toLowerCase()
    const me = String(authUserStore.getState().session?.id || '').toLowerCase()
    return !sharedBy || sharedBy !== me
  }, [
    selectedItem?.action,
    selectedItem?.transactionModifiedBy,
    request?.action,
    request?.transactionModifiedBy,
  ])

  const canActOnRequest = useMemo(() => {
    if (isViewOnlyShare) return false
    if (isApAgentStage || isAutoRoutedAgentStage || isConnectorStage)
      return false
    // A row can be labelled with the next stage while its activity is still
    // the AP Agent block. The block decides: agents never get user buttons.
    if (currentBlock?.type === 'AP_AGENT') return false

    const completedAt = stageRow?.completedAtUtc || selectedItem?.completedAtUtc
    if (completedAt) return false

    if (hasCustomTabConfig) {
      // Configured tabs replace Inbox / Sent / Completed. A request opened
      // from any of those tabs shows actions when the signed-in email is
      // the activity assignee.
      return isUserEmailMatched || isAssignedToCurrentUser
    }
    // No tab configuration: actions only from Inbox and Exceptions.
    return isInboxTab && (isAssignedToCurrentUser || isUserEmailMatched)
  }, [
    currentBlock?.type,
    isViewOnlyShare,
    isApAgentStage,
    isAutoRoutedAgentStage,
    isConnectorStage,
    hasCustomTabConfig,
    isInboxTab,
    isUserEmailMatched,
    isAssignedToCurrentUser,
    stageRow?.completedAtUtc,
    selectedItem?.completedAtUtc,
  ])

  // Re-run / Retry of an agent step: allowed on the agent step the request sits on (where `canActOnRequest` is always false) but not on a
  // shared view or a finished request. The server checks the agent `edit` action and the ticket access.
  const canRunAgents = useMemo(
    () =>
      !isViewOnlyShare &&
      !(stageRow?.completedAtUtc || selectedItem?.completedAtUtc) &&
      (isAutoRoutedAgentStage || isConnectorStage || canActOnRequest),
    [
      canActOnRequest,
      isAutoRoutedAgentStage,
      isConnectorStage,
      isViewOnlyShare,
      stageRow?.completedAtUtc,
      selectedItem?.completedAtUtc,
    ],
  )

  // "Review by how the request arrived": the step can hide some buttons for
  // the route that brought the request here. History is read only for steps
  // that have this set.
  const routeButtonRules = useMemo(
    () => readRouteButtonRules(currentBlockSettings.routeButtonRules),
    [currentBlockSettings.routeButtonRules],
  )
  const routeHistory = useQuery({
    enabled: Boolean(
      routeButtonRules.length && signWorkflowId && signInstanceId,
    ),
    queryKey: [
      'workflow-arrival-history',
      signWorkflowId,
      signInstanceId,
      currentActivityId,
      selectedItem?.transactionId,
    ],
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await workflowsApiV6.getInstanceHistory(
        signWorkflowId,
        signInstanceId,
        { skipCancellation: true },
      )
      // A failed read must not be kept as "no history".
      if (error) throw new Error(String(error))
      const flows = Array.isArray(data?.flows) ? data.flows : data
      return (Array.isArray(flows) ? flows : []) as RouteHistoryRow[]
    },
  })
  const hiddenButtons = useMemo(
    () =>
      getHiddenButtonLabels({
        activityId: String(currentActivityId || ''),
        rows: routeHistory.data ?? [],
        rules: workflowGraph.rules,
        saved: routeButtonRules,
      }),
    [currentActivityId, routeHistory.data, workflowGraph, routeButtonRules],
  )

  const allStageActions = useMemo(() => {
    if (!canActOnRequest) return []

    if (ruleActions.length > 0) return ruleActions
    if (actions.length > 0) return actions

    // List payloads omit flowJson. Outgoing buttons live on the loaded
    // workflow, matched to this activity.
    const graphSource =
      (workflowGraph.blocks.length || workflowGraph.rules.length
        ? { blocks: workflowGraph.blocks, rules: workflowGraph.rules }
        : null) ||
      rawWorkflowData?.workflowJson ||
      rawWorkflowData?.flowJson ||
      selectedWorkflow?.flowJson
    return getActionsForActivity(String(currentActivityId || ''), graphSource)
  }, [
    canActOnRequest,
    ruleActions,
    actions,
    currentActivityId,
    workflowGraph,
    rawWorkflowData,
    selectedWorkflow?.flowJson,
  ])
  // No buttons until the arrival route is known, so none flashes up and goes.
  const stageActions = useMemo(
    () =>
      routeHistory.isLoading
        ? []
        : withoutHiddenButtons(allStageActions, hiddenButtons),
    [allStageActions, hiddenButtons, routeHistory.isLoading],
  )
  const headerActions = useMemo(
    () =>
      trialViewOnly
        ? stageActions.map((a: any) => ({
            ...a,
            disabled: true,
            // Hovering says why (the app-wide View only note).
            renderWrapper: (btn: React.ReactNode) => (
              <span className='inline-flex' data-view-only>
                {btn}
              </span>
            ),
          }))
        : stageActions,
    [stageActions, trialViewOnly],
  )

  const [formModel, setFormModel] = useState<any>({})
  const [genericFormModel, setGenericFormModel] = useState<Record<string, any>>(
    {},
  )

  // Normalized panels + rules for calculated fields, as the create screen
  // uses them.
  const genericFormCalc = useMemo(() => {
    const { panels, rules } = ensureNormalizedRuntimeFormJson(
      rawWorkflowData?.formJson,
    )
    return { panels, rules }
  }, [rawWorkflowData])

  // Header budget: the request's "Available Budget" field when the form has
  // one, else "Budget" from the master form behind the workflow's lookup
  // fields (0 when the cell is blank).
  const genericFormPanels = useMemo(
    () => (isGenericWorkflow ? getFormPanels(overviewWorkflowData) : []),
    [isGenericWorkflow, overviewWorkflowData],
  )
  const headerBudget = useHeaderBudget(genericFormPanels, genericFormModel)
  // No Budget once the request sits on an END block (workflow finished).
  const isAtEndBlock = useMemo(() => {
    if (!currentActivityId) return false
    const block = (workflowGraph.blocks || []).find(
      (b: any) => String(b?.id) === String(currentActivityId),
    )
    return String(block?.type || '').toUpperCase() === 'END'
  }, [currentActivityId, workflowGraph])
  // Only on the End block the request finished on, when its setting is on,
  // and only for users who actioned the request at the stages it allows.
  const isReinitiateEnabled = useMemo(() => {
    if (hideActions || trialViewOnly || !currentActivityId) return false
    return canReinitiateFromBlock(
      (workflowGraph.blocks || []).find(
        (b: any) => String(b?.id) === String(currentActivityId),
      ),
    )
  }, [currentActivityId, hideActions, trialViewOnly, workflowGraph])
  const reinitiateInstanceId =
    selectedItem?.workflowInstanceId || request?.workflowInstanceId
  const { data: isReinitiateAllowed = false } = useQuery({
    enabled: isReinitiateEnabled && !!reinitiateInstanceId,
    queryKey: [
      'reinitiate-eligibility',
      reinitiateInstanceId,
      String(currentActivityId),
    ],
    queryFn: () =>
      workflowsApiV6.getReinitiateEligibility(
        String(reinitiateInstanceId),
        String(currentActivityId),
      ),
  })
  const canReinitiate = isReinitiateEnabled && isReinitiateAllowed

  // Workflow Initiator on the current step: "Initiate - <child>" opens the
  // child's new-request form in place of this request and links the result.
  const { data: latestWorkflow } = useLatestWorkflow(resolvedWorkflowId, true)
  const subWorkflow = useSubWorkflowInitiator(
    latestWorkflow,
    currentActivityId,
    {
      enabled: !hideActions && canActOnRequest && !!currentActivityId,
    },
  )
  const linkSubProcess = useLinkSubProcess()
  const [isInitiatingSubWorkflow, setIsInitiatingSubWorkflow] = useState(false)
  // Sub Process tab count, and the parent link when this request is a child.
  const showSubProcesses = isGenericWorkflow
  const linkedProcessId = showSubProcesses ? genericInstanceId : undefined
  const { data: subProcesses } = useSubProcesses(
    resolvedWorkflowId,
    linkedProcessId,
  )
  const { data: parentProcess } = useMainProcess(
    resolvedWorkflowId,
    linkedProcessId,
  )
  // The tab shows only when the workflow is set up for sub-workflows, even
  // while this request has no children yet.
  const showSubProcessTab =
    showSubProcesses && hasSubWorkflowSetup(latestWorkflow)

  useEffect(() => {
    if (rightView === 'subProcess' && latestWorkflow && !showSubProcessTab) {
      setRightView('overview')
    }
  }, [latestWorkflow, rightView, showSubProcessTab])

  const resolvedRequestNo = useMemo(() => {
    let raw = ''
    const titleFields = requestTitleFieldsOf(
      requestTitleFieldsOf(rawWorkflowData?.settings?.general).length > 0
        ? rawWorkflowData?.settings?.general
        : rawWorkflowData?.workflowJson?.settings?.general,
    )
    const isDocumentApproval = selectedWorkflow?.name === 'Document Approval'

    let parsedData = selectedItem?.formData
    if (typeof parsedData === 'string') {
      try {
        parsedData = JSON.parse(parsedData)
      } catch {}
    }
    const formDataFields = parsedData?.fields || parsedData

    // Multi-form workflows can list several title fields (from any form): the first with a value,
    // or all of them joined, as the workflow says.
    const titleValues = titleFields.map((titleField) => {
      if (isDocumentApproval) {
        const value = selectedItem?.repositoryItem?.fields?.[titleField]
        if (value) return value
      }
      const actualFieldKey =
        getFieldKeyByLabel(rawWorkflowData || selectedWorkflow, titleField) ||
        titleField
      return (
        (isGenericWorkflow
          ? genericFormModel?.[actualFieldKey]
          : formModel?.[actualFieldKey]) ||
        connectedForms.forms.find((f) => f.filled && f.model?.[titleField])
          ?.model?.[titleField] ||
        formDataFields?.[actualFieldKey] ||
        formDataFields?.[titleField]
      )
    })
    const titleGeneral =
      requestTitleFieldsOf(rawWorkflowData?.settings?.general).length > 0
        ? rawWorkflowData?.settings?.general
        : rawWorkflowData?.workflowJson?.settings?.general
    const configuredTitle = composeRequestTitle(
      titleValues.map((v) => (typeof v === 'object' ? '' : v)),
      titleFields.length > 1 ? requestTitleModeOf(titleGeneral) : 'FIRST',
    )

    if (configuredTitle) {
      raw = configuredTitle
    } else if (isGenericWorkflow) {
      if (isDocumentApproval) {
        raw =
          selectedItem?.repositoryItem?.fileName ||
          extractGenericRequestNumber(selectedItem)
      } else {
        const genericNo = extractGenericRequestNumber(selectedItem)
        raw = genericNo === '-' ? 'REQ - ...' : genericNo
      }
    } else {
      raw =
        formModel?.['Invoice Number'] ||
        formModel?.['Invoice No'] ||
        formModel?.['invoice_number'] ||
        formModel?.['invoice_no'] ||
        currentAgentData?.['Extracted Invoice JSON']?.invoice_header?.[
          'Invoice No'
        ] ||
        currentAgentData?.['Extracted Invoice JSON']?.invoice_header?.[
          'invoice_no'
        ] ||
        currentAgentData?.['Extracted Invoice JSON']?.invoice_header?.[
          'Invoice Number'
        ] ||
        currentAgentData?.['Extracted Invoice JSON']?.invoice_header?.[
          'invoice_number'
        ] ||
        currentAgentData?.['Extracted Invoice JSON']?.invoice_header?.[
          'invoice_num'
        ] ||
        currentAgentData?.['kvcYuknkDumkTenjvrVLj'] ||
        selectedItem?.reqNo ||
        selectedItem?.['kvcYuknkDumkTenjvrVLj'] ||
        selectedItem?.invoiceNumber ||
        selectedItem?.requestNo ||
        'REQ - ...'
    }
    if (typeof raw === 'string' && raw.includes('PO Number:')) {
      return raw.replace(/\s*PO\s*(Number|No|num|#)?:?\s*\d+/gi, '').trim()
    }
    return raw
  }, [
    isGenericWorkflow,
    selectedItem,
    formModel,
    currentAgentData,
    connectedForms.forms,
  ])

  useEffect(() => {
    if (!isGenericWorkflow) return
    const activeItem = request || selectedItem
    const parsed = safeParseFormData(activeItem?.formData)
    setGenericFormModel((prev) => {
      const next = { ...parsed }
      for (const [key, value] of Object.entries(prev)) {
        if (hasStoredFileValue(value) && !hasStoredFileValue(next[key])) {
          next[key] = value
        }
      }
      return storeFormValues(
        getFormPanels(rawWorkflowData),
        seedWorkflowFileFieldsFromAttachments(
          next,
          rawWorkflowData,
          genericAttachments,
          activeItem?.activityId,
          rawWorkflowData?.repositoryId || activeItem?.repositoryId,
        ),
        genericFormCalc,
      )
    })
  }, [
    genericAttachments,
    genericFormCalc,
    isGenericWorkflow,
    rawWorkflowData,
    request,
    selectedItem?.activityId,
    selectedItem?.formData,
    selectedItem?.repositoryId,
    selectedItem?.transactionId,
  ])

  useEffect(() => {
    if (!isGenericWorkflow) return
    if (
      !shouldSeedFirstFileUploadFromAttachment(
        rawWorkflowData,
        (request || selectedItem)?.activityId,
      )
    ) {
      return
    }
    const firstField = getFirstFileUploadField(getFormPanels(rawWorkflowData))
    if (!isFileUploadField(firstField)) return
    const firstReceived = getFirstReceivedAttachment(genericAttachments)
    const stored = attachmentToFormFileValue(
      firstReceived,
      getWorkflowRepositoryId(
        rawWorkflowData,
        rawWorkflowData?.repositoryId ||
          selectedItem?.repositoryId ||
          request?.repositoryId,
      ),
    )
    if (!stored) return

    setGenericFormModel((prev) =>
      storeFormValues(
        getFormPanels(rawWorkflowData),
        seedGmailFirstFileUpload(
          prev,
          rawWorkflowData,
          genericAttachments,
          (request || selectedItem)?.activityId,
          stored.repositoryId,
        ),
        genericFormCalc,
      ),
    )

    const instanceKey = String(genericInstanceId || '')
    if (instanceKey) {
      setFieldForAttachment(instanceKey, stored.itemId, firstField.id)
    }
  }, [
    genericAttachments,
    genericFormCalc,
    genericInstanceId,
    isGenericWorkflow,
    rawWorkflowData,
    request,
    selectedItem,
  ])

  const handleGenericFieldChange = (fieldId: string, value: any) =>
    setGenericFormModel((prev) =>
      storeFormValues(
        getFormPanels(rawWorkflowData),
        { ...prev, [fieldId]: value },
        genericFormCalc,
      ),
    )

  // Quote 2/3 totals are calculated fields. A batch write restores the tab
  // values after formulas run so Quote 1's operands cannot replace them.
  const handleGenericFieldsChange = (patch: Record<string, any>) =>
    setGenericFormModel((prev) => {
      const next = storeFormValues(
        getFormPanels(rawWorkflowData),
        { ...prev, ...patch },
        genericFormCalc,
      )
      for (const [key, value] of Object.entries(patch)) {
        if (Array.isArray(value) || !CONTROL_ID.test(key)) continue
        next[key] = value
      }
      return next
    })

  const allowedLabels = useMemo(() => {
    const activeItem = request || selectedItem
    if (!activeItem) return new Set<string>()
    const metaMap = buildFieldMetaMap(
      selectedWorkflow,
      request?._formDefinition,
    )

    const fieldsSource = mergeFormData(
      request?.formData,
      selectedItem?.formData,
    )
    const labels = new Set<string>()
    const labelRecord: Record<string, unknown> = {}

    Object.keys(fieldsSource).forEach((key) => {
      const val =
        getFieldValueFromSource(fieldsSource, key) ?? fieldsSource[key]
      if (!shouldIncludeExtractedField(metaMap, key, val)) return

      const label = getExtractedFieldLabel(metaMap, key)
      labels.add(label)
      labelRecord[label] = val
    })

    appendMissingFormScalarFields(labelRecord, fieldsSource, metaMap)
    Object.keys(labelRecord).forEach((label) => labels.add(label))

    return labels
  }, [
    selectedItem,
    selectedItem?.formData,
    selectedWorkflow,
    request?._formDefinition,
    request?.formData,
    request,
  ])

  useEffect(() => {
    if (agentDataList.length > 0) {
      const exists = agentDataList.some((a: any) => a.id === selectedAgentId)
      if (!exists) {
        setSelectedAgentId(agentDataList[0].id)
      }
    } else {
      setSelectedAgentId(null)
    }
  }, [agentDataList, selectedAgentId])

  useEffect(() => {
    const activeItem = request || selectedItem
    if (activeItem) {
      const cleanFields = parseCleanFields(
        {
          ...activeItem,
          formData: mergeFormData(request?.formData, selectedItem?.formData),
        },
        selectedWorkflow,
        request?._formDefinition,
        invoiceHeader,
      )
      const appliedValues = loadAppliedValues(activeItem, genericInstanceId)
      const mergedFields = { ...cleanFields }
      if (appliedValues && Object.keys(appliedValues).length > 0) {
        Object.entries(appliedValues).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== '') {
            const matchingKey = Object.keys(cleanFields).find(
              (ck) => ck.toLowerCase().trim() === k.toLowerCase().trim(),
            )
            if (matchingKey) {
              mergedFields[matchingKey] = v
            } else {
              mergedFields[k] = v
            }
          }
        })
      }
      setFormModel(mergedFields)
    } else {
      setFormModel({})
    }
  }, [
    selectedItem?.transactionId,
    selectedItem?.formData,
    selectedWorkflow,
    request?._formDefinition,
    request?.formData,
    invoiceHeader,
    request,
    genericInstanceId,
  ])

  useEffect(() => {
    if (hasAgentData && activeTab === 'Form') {
      setActiveTab('Overview')
      if (!selectedAgentId) setSelectedAgentId(agentDataList[0].id)
    }
    if (activeTabValue) {
      setActiveTab(activeTabValue)
    }
  }, [hasAgentData, activeTabValue])

  // Action validation order (see CLAUDE.md "Request action validation"):
  // 1. Form settings — the form's own required fields (field settings +
  //    form rules), skipping fields the form or this stage hides/locks.
  // 2. Workflow (stage) settings — checklist, document, signature, then the
  //    stage's mandatory fields.
  // Returns false (and toasts) on the first failure.
  const validateBeforeAction = (action?: string): boolean => {
    if (isFormUploading) {
      showToast({
        message: t`A file is still uploading. Please wait for it to finish.`,
        variant: 'error',
      })
      return false
    }

    // A request raised by email never had the e-form (no Form Data tab), so the
    // form's own checks are skipped. The stage settings below still apply.
    const raisedByEmail =
      genericAttachmentsFetched &&
      isRaisedByEmail(overviewWorkflowData, genericAttachments)

    if (
      isGenericWorkflow &&
      genericFormPanels.length > 0 &&
      !raisedByEmail &&
      connectedForms.checksFirstForm()
    ) {
      const allFieldIds: string[] = []
      genericFormPanels.forEach((panel: any) =>
        (panel.fields || []).forEach((f: any) =>
          allFieldIds.push(String(f.id)),
        ),
      )
      const userId = String(authUserStore.getState().session?.id || '')
      const stageHidden = getStageHiddenFieldIds(
        currentBlockSettings,
        allFieldIds,
        userId,
      )
      const stageReadOnly = getStageReadOnlyFieldIds(
        currentBlockSettings,
        allFieldIds,
        userId,
      )
      const missingFormFields = getMissingMandatoryFieldsList(
        [],
        genericFormPanels,
        genericFormModel,
      )
      // Required fields the form locks but this stage opens for editing are
      // skipped above (form-locked) — check those too.
      const stageEditable = getStageEditableFieldIds(
        currentBlockSettings,
        userId,
      )
      if (stageEditable) {
        const states = evaluateFormRules(genericFormPanels, genericFormModel)
        genericFormPanels.forEach((panel: any) => {
          if (panel?.id && states[panel.id]?.visible === false) return
          ;(panel.fields || []).forEach((field: any) => {
            const id = String(field.id)
            const state = states[field.id]
            if (!stageEditable.has(id) || state?.visible === false) return
            const required = state ? state.required : isFieldRequired(field)
            if (required && !isFieldFilled(field, genericFormModel[field.id])) {
              missingFormFields.push({
                id,
                label: getEffectiveFieldLabel(field, 'Required Field'),
              })
            }
          })
        })
      }
      const missingFormField = missingFormFields.find(
        (field) => !stageHidden?.has(field.id) && !stageReadOnly?.has(field.id),
      )
      if (missingFormField) {
        const fieldLabel = missingFormField.label
        showToast({
          message: t`Please complete "${fieldLabel}" before continuing.`,
          variant: 'info',
        })
        return false
      }

      // Time fields limited to "Between two other Time fields" (a shift).
      for (const panel of genericFormPanels as any[]) {
        for (const field of panel.fields || []) {
          if (stageHidden?.has(String(field.id))) continue
          const range = getTimeRangeFromFields(field, genericFormModel)
          const val = genericFormModel[field.id]
          if (range && val && !isTimeInRange(val, range.start, range.end)) {
            const fieldLabel = getEffectiveFieldLabel(field, 'Time')
            showToast({
              message: t`"${fieldLabel}" must be between ${range.start} and ${range.end}.`,
              variant: 'info',
            })
            return false
          }
        }
      }

      // Table columns carry their own rules (required column, content rules,
      // ranges, conditional mandatory): they must stop the action too.
      const tableErrors = getTableFieldErrors(
        genericFormPanels.map((panel: any) => ({
          ...panel,
          fields: (panel.fields || []).filter(
            (f: any) =>
              !stageHidden?.has(String(f.id)) &&
              !stageReadOnly?.has(String(f.id)),
          ),
        })),
        genericFormModel,
      )
      if (tableErrors.length > 0) {
        const tableMessage = tableErrors[0]
        showToast({
          message: t`Please correct ${tableMessage}`,
          variant: 'info',
        })
        return false
      }
    }

    // The request's other forms (multi-form workflows): still form settings, so before the stage's.
    const otherFormMissing = connectedForms.firstMissing(currentBlockSettings)
    if (otherFormMissing) {
      const fieldLabel = otherFormMissing.field.label
      const formName = otherFormMissing.form.name || t`another form`
      connectedForms.setActiveFormId(otherFormMissing.form.formId)
      connectedForms.setAttempted(true)
      showToast({
        message: t`Please complete "${fieldLabel}" in ${formName} before continuing.`,
        variant: 'info',
      })
      return false
    }

    const checklistItems: { id: string; label: string; required: boolean }[] =
      Array.isArray(currentBlockSettings.checklistItems)
        ? currentBlockSettings.checklistItems
        : []
    const missingChecklistItem = checklistItems.find(
      (item) => item.required && !checklistChecked[item.id],
    )
    if (missingChecklistItem) {
      showToast({
        message: t`Please complete "${missingChecklistItem.label}" before continuing.`,
        variant: 'info',
      })
      return false
    }
    if (
      currentBlockSettings.documentRequired &&
      genericAttachments.length === 0
    ) {
      showToast({
        message: t`Please attach at least one file before continuing.`,
        variant: 'info',
      })
      return false
    }
    if (currentBlockSettings.userSignature && !signatureConfirmed) {
      showToast({
        message: t`Please confirm your signature before continuing.`,
        variant: 'info',
      })
      return false
    }
    // Document e-Sign: a chosen signer signs an attachment first. Reject,
    // Forward, Return and Cancel never need it (same rule as the API).
    if (
      currentBlockSettings.documentSign &&
      signStatus?.required &&
      !signStatus.signed &&
      !/reject|forward|return|send\s*back|cancel/i.test(action || '')
    ) {
      showToast({
        message: t`Please sign the document before continuing. Open the PDF attachment and click Sign.`,
        variant: 'info',
      })
      return false
    }
    const mandatoryFields: string[] = Array.isArray(
      currentBlockSettings.mandatoryFields,
    )
      ? currentBlockSettings.mandatoryFields
      : []
    if (mandatoryFields.length) {
      const activeModel = isGenericWorkflow ? genericFormModel : formModel
      const missingField = mandatoryFields.find((fieldId) => {
        const val = activeModel?.[fieldId]
        return val === undefined || val === null || val === ''
      })
      if (missingField) {
        showToast({
          message: t`Please complete all required fields before continuing.`,
          variant: 'info',
        })
        return false
      }
    }
    return true
  }

  // Connection prompts (Password / Remarks / Confirm / Signature) for the
  // action being taken; set while the prompt dialog is open.
  const [pendingPrompt, setPendingPrompt] = useState<{
    action: string
    needs: ActionPromptNeeds
  } | null>(null)

  const isMismatch = isMismatchDecision(
    currentAgentData?.decision || selectedItem?.decision,
  )

  // The agent's own words on why, when it gave any.
  const mismatchReason = String(
    currentAgentData?.reason ||
      currentAgentData?.decision_reason ||
      currentAgentData?.po_matching?.reason ||
      '',
  ).trim()

  const handleMoveNext = async (
    action: string,
    prompted?: ActionPromptResult,
  ) => {
    setActiveAction(action)
    // Form settings, then stage settings (validateBeforeAction), then the
    // connection's own prompts.
    if (!validateBeforeAction(action)) {
      setActiveAction(null)
      return
    }
    if (!prompted) {
      const rule = dynamicRules.find(
        (r: any) => (r.proceedAction || r.action || 'Submit') === action,
      )
      const needs = getActionPromptNeeds(rule)
      // A mismatched invoice is never passed on without a second look.
      if (isMismatch && isForwardAction(action)) needs.confirm = true
      // Rejecting ends the request's path, so one stray click must not do it.
      if (isRejectLikeAction(action.toLowerCase())) needs.confirm = true
      if (hasActionPrompts(needs)) {
        setPendingPrompt({ action, needs })
        setActiveAction(null)
        return
      }
    }

    try {
      setSubmitting(true)

      let fields: any = {}
      if (isGenericWorkflow) {
        fields = fillBlankQuoteAdjustments(
          getFormPanels(rawWorkflowData),
          genericFormModel,
        )
      } else if (Object.keys(formModel).length > 0) {
        fields = mapFormModelToPayloadFields(
          formModel,
          selectedWorkflow,
          request?._formDefinition,
        )
      } else if (typeof selectedItem?.formData === 'string') {
        try {
          fields = JSON.parse(selectedItem.formData || '{}')
        } catch {
          fields = {}
        }
      } else {
        fields = selectedItem?.formData?.fields || selectedItem?.formData || {}
      }

      const formDataStr = JSON.stringify(fields)

      let targetUserId =
        selectedItem?.userId ||
        request?.userId ||
        authUserStore.getState().session?.id ||
        null
      if (action === 'Forward' && (window as any)._selectedForwardUserId) {
        targetUserId = (window as any)._selectedForwardUserId
      }

      const payload = {
        activityid: selectedItem?.activityId || request?.activityId || '',
        activityUserId: targetUserId,
        AIAGENTHtml: selectedItem?.agentHtml || request?.agentHtml || '',
        AIAGENTResponse:
          typeof selectedItem?.agentResponse === 'string'
            ? selectedItem.agentResponse
            : JSON.stringify(
                selectedItem?.agentResponse || request?.agentResponse || {},
              ),
        comments:
          action === 'Forward' && (window as any)._forwardComments
            ? (window as any)._forwardComments
            : '',
        formData: formDataStr,
        formEntryId: Number(
          selectedItem?.formEntryId || request?.formEntryId || 0,
        ),
        formId:
          selectedItem?.formId ||
          request?.formId ||
          rawWorkflowData?.formId ||
          rawWorkflowData?.wFormId ||
          null,
        instanceId:
          selectedItem?.workflowInstanceId ||
          request?.workflowInstanceId ||
          null,
        isItemTable: true,
        itemId: selectedItem?.itemId || request?.itemId || null,
        processId:
          selectedItem?.processId ||
          selectedItem?.id ||
          request?.processId ||
          request?.id ||
          null,
        repositoryId:
          selectedItem?.repositoryId ||
          request?.repositoryId ||
          rawWorkflowData?.repositoryId ||
          null,
        review: action,
        transactionId:
          selectedItem?.transactionId || request?.transactionId || null,
        workflowId:
          selectedItem?.workflowId ||
          request?.workflowId ||
          rawWorkflowData?.id ||
          null,
      }

      if (action === 'Forward') {
        Object.assign(payload, {
          assignToUserId: (window as any)._selectedForwardUserId,
          internalForwardUserId: [(window as any)._selectedForwardUserId],
        })
      }

      console.log('MoveNext Payload:', payload)

      const instanceId =
        selectedItem?.workflowInstanceId || request?.workflowInstanceId
      if (!instanceId) {
        throw new Error('Instance ID is missing')
      }

      // Save what the connection asked for before the request moves on.
      if (prompted?.remarks && resolvedWorkflowId) {
        const { error } = await workflowsApiV6.addInstanceComment(
          resolvedWorkflowId,
          instanceId,
          { comments: `${action}: ${prompted.remarks}`, showTo: 2 },
        )
        if (error) throw new Error(String(error))
      }
      if (prompted?.signatureDataUrl && resolvedWorkflowId) {
        const { error } = await workflowsApiV6.addActionSignature(
          resolvedWorkflowId,
          instanceId,
          {
            action,
            imageDataUrl: prompted.signatureDataUrl,
            stage: String(currentBlockSettings.label || ''),
          },
        )
        if (error) throw new Error(String(error))
      }

      const formsError = await connectedForms.save(
        isGenericWorkflow ? fields : undefined,
      )
      if (formsError) throw new Error(formsError)

      const response = await workflowsApiV6.moveNext(instanceId, payload)
      console.log('MoveNext Response:', response)

      if (response?.error) {
        showToast({
          message: t`Failed to proceed request: ${response.error}`,
          variant: 'error',
        })
        return
      }

      // Invalidate notifications query so new ticket notifications load immediately
      void queryClient.invalidateQueries({ queryKey: ['notifications'] })
      void queryClient.invalidateQueries({ queryKey: ['action-signatures'] })

      // The action may sit on the step before the Document Generate agent
      // (e.g. a "Generate PDF" button), so match the action name as well.
      if (
        isGenericWorkflow &&
        hasDocumentGenerateAgent &&
        (onDocumentGenerateNode || /generate|pdf/i.test(action))
      ) {
        setAwaitingGeneratedDoc({
          baseline: genericAttachmentSignature,
          until: Date.now() + 120_000,
        })
      }

      const responseData = response?.data
      const nextApAgentJobId = extractApAgentJobId(responseData)
      const nextInstanceId =
        responseData?.instanceId ||
        responseData?.workflowInstanceId ||
        responseData?.processId ||
        instanceId

      if (nextApAgentJobId) {
        registerApAgentJobProcessing({
          apAgentJobId: nextApAgentJobId,
          processId: nextInstanceId,
          requestNo:
            selectedItem?.requestNo || selectedItem?.reqNo || resolvedRequestNo,
          stage:
            responseData?.stage ||
            selectedItem?.stage ||
            selectedItem?.currentStage ||
            'Processing',
          transactionId:
            responseData?.transactionId || selectedItem?.transactionId,
          workflowId:
            selectedItem?.workflowId ||
            request?.workflowId ||
            rawWorkflowData?.id,
        })

        showToast({
          message: t`Request ${resolvedRequestNo} is being processed.`,
          variant: 'success',
        })

        if (isGenericWorkflow) {
          // Stay quick on this page: only this request is refreshed now. The
          // lists are marked stale (reloaded when next shown) and the workflow
          // definition is not reloaded; the job-finished step does both once.
          void queryClient.invalidateQueries({
            queryKey: ['inbox'],
            refetchType: 'none',
          })
        } else {
          invalidateRequestLists(queryClient)
        }
        queryClient.invalidateQueries({
          queryKey: [
            'request-detail',
            resolvedWorkflowId,
            selectedItem?.processId,
            selectedItem?.transactionId,
          ],
        })
        if (!isGenericWorkflow) workflowRefresh()
        // Stay on the detail view so job polling can show live status messages.
        return
      }

      showToast({
        message:
          action.toLowerCase() === 'submit'
            ? t`Request ${resolvedRequestNo} submitted successfully`
            : t`Request ${resolvedRequestNo} action "${action}" completed successfully`,
        variant: 'success',
      })

      queryClient.invalidateQueries({
        queryKey: [
          'request-detail',
          resolvedWorkflowId,
          selectedItem?.processId,
          selectedItem?.transactionId,
        ],
      })
      invalidateRequestLists(queryClient)
      workflowRefresh()
      closeRequest()
    } catch (e) {
      console.error(e)
    } finally {
      setSubmitting(false)
      setActiveAction(null)
      delete (window as any)._selectedForwardUserId
      delete (window as any)._forwardComments
    }
  }

  // No form data moves here, and the form is read-only on a finished request,
  // so there is nothing for validateBeforeAction to check or the user to fix.
  const handleReinitiate = async () => {
    const instanceId =
      selectedItem?.workflowInstanceId || request?.workflowInstanceId
    if (!instanceId || !currentActivityId) return

    setActiveAction(REINITIATE_ACTION)
    setSubmitting(true)
    try {
      const response = await workflowsApiV6.reinitiate(
        instanceId,
        String(currentActivityId),
      )
      if (response.error) {
        showToast({
          message: t`Failed to re-initiate request: ${response.error}`,
          variant: 'error',
        })
        return
      }

      showToast({
        message: t`Request ${resolvedRequestNo} re-initiated successfully`,
        variant: 'success',
      })
      void queryClient.invalidateQueries({ queryKey: ['notifications'] })
      queryClient.invalidateQueries({
        queryKey: [
          'request-detail',
          resolvedWorkflowId,
          selectedItem?.processId,
          selectedItem?.transactionId,
        ],
      })
      invalidateRequestLists(queryClient)
      workflowRefresh()
      closeRequest()
    } finally {
      setSubmitting(false)
      setActiveAction(null)
    }
  }

  const handleVerifier = async (action: string) => {
    setActiveAction(action)
    if (action === 'Forward' && !(window as any)._selectedForwardUserId) {
      setActiveAction(null)
      return
    }

    if (action !== 'Save' && ruleActions.length > 0) {
      await handleMoveNext(action)
      return
    }

    if (action !== 'Save' && !validateBeforeAction(action)) {
      setActiveAction(null)
      return
    }

    try {
      setSubmitting(true)
      const {
        itemFormDataObj,
        resolvedFormEntryId,
        resolvedFormId,
        resolvedTransactionId,
        resolvedWorkflowId,
      } = resolveWorkflowFormContext(
        selectedItem,
        request,
        rawWorkflowData,
        workflowFormId,
      )

      let fields: any = {}
      if (isGenericWorkflow) {
        fields = fillBlankQuoteAdjustments(
          getFormPanels(rawWorkflowData),
          genericFormModel,
        )
      } else if (Object.keys(formModel).length > 0) {
        fields = mapFormModelToPayloadFields(
          formModel,
          selectedWorkflow,
          request?._formDefinition,
        )
      } else {
        fields = itemFormDataObj?.fields || selectedItem?.formData?.fields || {}
      }

      const payload = {
        formData: {
          fields,
          formEntryId: resolvedFormEntryId,
          formId: resolvedFormId,
        },
        formEntryId: resolvedFormEntryId,
        formId: resolvedFormId,
        review: action === 'Save' ? '' : action,
        transactionId: resolvedTransactionId,
        workflowId: resolvedWorkflowId,
      }
      console.log('Submit/Save Payload:', payload, 'formModel:', formModel)

      const formsError = await connectedForms.save(
        isGenericWorkflow ? fields : undefined,
      )
      if (formsError) throw new Error(formsError)

      const response = await workflowApi?.createProcessTransaction(payload)
      console.log(response)

      if (response?.error) {
        showToast({
          message:
            action === 'Save'
              ? t`Failed to save request: ${response.error}`
              : t`Failed to submit request: ${response.error}`,
          variant: 'error',
        })
        return
      }

      const responseData = response?.data ?? response
      const nextApAgentJobId = extractApAgentJobId(responseData)
      if (nextApAgentJobId) {
        registerApAgentJobProcessing({
          apAgentJobId: nextApAgentJobId,
          processId:
            responseData?.instanceId ||
            responseData?.processId ||
            selectedItem?.processId ||
            selectedItem?.id,
          requestNo:
            selectedItem?.requestNo || selectedItem?.reqNo || resolvedRequestNo,
          stage: responseData?.stage || 'Processing',
          transactionId:
            responseData?.transactionId || selectedItem?.transactionId,
          workflowId: rawWorkflowData?.id,
        })
        showToast({
          message: t`Request is being processed.`,
          variant: 'success',
        })
        invalidateRequestLists(queryClient)
        queryClient.invalidateQueries({
          queryKey: [
            'request-detail',
            resolvedWorkflowId,
            selectedItem?.processId,
            selectedItem?.transactionId,
          ],
        })
        workflowRefresh()
        return
      }

      showToast({
        message:
          action === 'Save'
            ? t`Request saved successfully`
            : t`Request submitted successfully`,
        variant: 'success',
      })

      queryClient.invalidateQueries({
        queryKey: [
          'request-detail',
          resolvedWorkflowId,
          selectedItem?.processId,
          selectedItem?.transactionId,
        ],
      })
      invalidateRequestLists(queryClient)
      workflowRefresh()
      closeRequest()
    } catch (e: any) {
      console.error(e)
      showToast({
        message: t`An error occurred: ${e.message || e}`,
        variant: 'error',
      })
    } finally {
      setSubmitting(false)
      setActiveAction(null)
    }
  }

  const parsedFormData = useMemo(
    () => safeParseFormData(selectedItem?.formData),
    [selectedItem],
  )

  const quoteAgentTotal = useMemo(() => {
    if (!isGenericWorkflow) return null
    const result = selectedItem?.quoteAgentResponse?.quote_result
    if (!result || typeof result !== 'object') return null

    const fields = collectFormFields(rawWorkflowData)
    const tables = collectFormTableFields(rawWorkflowData)
    const summary = summarizeQuoteResult(result, fields, tables)

    // Prefer live form values written by Quote Agent edits.
    for (const field of fields) {
      const heading = String(
        field?.settings?.general?.heading ||
          field?.settings?.general?.label ||
          field?.label ||
          '',
      )
        .trim()
        .toLowerCase()
      if (heading !== 'total' && heading !== 'grand total') continue
      const id = String(field?.id || '')
      const fromGeneric = genericFormModel?.[id]
      const fromForm = formModel?.[id]
      const raw =
        fromGeneric !== undefined && fromGeneric !== null && fromGeneric !== ''
          ? fromGeneric
          : fromForm
      if (raw === undefined || raw === null || raw === '') continue
      const num = Number(raw)
      if (Number.isFinite(num)) return num
    }

    const fromSummary = summary.total
    if (fromSummary !== null && fromSummary !== undefined) {
      const num = Number(fromSummary)
      if (Number.isFinite(num)) return num
    }
    return null
  }, [
    formModel,
    genericFormModel,
    isGenericWorkflow,
    rawWorkflowData,
    selectedItem?.quoteAgentResponse?.quote_result,
  ])

  const invoiceTotalAmount =
    formModel?.['Invoice Amount'] ||
    formModel?.['Total Due'] ||
    formModel?.['Total'] ||
    formModel?.['invoice_amount'] ||
    formModel?.['total_amount'] ||
    parsedFormData?.['Invoice Amount'] ||
    parsedFormData?.['Total Due'] ||
    parsedFormData?.['Total'] ||
    parsedFormData?.['invoice_amount'] ||
    parsedFormData?.['total_amount'] ||
    invoiceHeader?.['Invoice Amount'] ||
    invoiceHeader?.['Total Due'] ||
    invoiceHeader?.['Total'] ||
    invoiceHeader?.['invoice_amount'] ||
    invoiceHeader?.['total_amount'] ||
    selectedItem?.totalAmount

  const totalAmount =
    isGenericWorkflow && quoteAgentTotal != null
      ? quoteAgentTotal
      : genericHeader.amount != null
        ? genericHeader.amount
        : invoiceTotalAmount
  // Robust check for PO Value
  const poValueFromMatching = (() => {
    const fieldMatching =
      currentAgentData?.debug?.['Side-by-side Field Matching'] || []
    const totalField = fieldMatching.find(
      (f: any) =>
        f?.Field &&
        (f.Field.toLowerCase().includes('total') ||
          f.Field.toLowerCase().includes('amount')),
    )
    return totalField ? totalField['PO Value'] : undefined
  })()

  const poValue =
    currentAgentData?.po_matching?.total ||
    currentAgentData?.po_matching?.amount ||
    currentAgentData?.po_matching?.po_amount ||
    currentAgentData?.po_matching?.total_amount ||
    poValueFromMatching ||
    invoiceHeader?.['PO Value'] ||
    invoiceHeader?.['PO Amount'] ||
    invoiceHeader?.['po_value'] ||
    invoiceHeader?.['po_amount'] ||
    invoiceHeader?.['PO Total'] ||
    invoiceHeader?.['po_total'] ||
    formModel?.['PO Value'] ||
    formModel?.['PO Amount'] ||
    formModel?.['po_value'] ||
    formModel?.['po_amount'] ||
    formModel?.['PO Total'] ||
    formModel?.['po_total'] ||
    selectedItem?.poAmount ||
    selectedItem?.poValue ||
    '0.00'
  const poVal = extractPONumber(
    selectedItem,
    formModel,
    invoiceHeader,
    currentAgentData,
  )

  const currency =
    (genericHeader.amount != null ? genericHeader.currency : null) ||
    invoiceHeader?.['Currency'] ||
    selectedItem?.currency

  // Auto-open API Playground if navigation request came from the plug icon in the inbox list
  useEffect(() => {
    if (sessionStorage.getItem('autoOpenPlayground') === 'true') {
      sessionStorage.removeItem('autoOpenPlayground')
      const actionStr = sessionStorage.getItem('autoOpenPlaygroundAction')
      sessionStorage.removeItem('autoOpenPlaygroundAction')

      try {
        const action = actionStr ? JSON.parse(actionStr) : null
        if (action) {
          const docInfo = {
            amount: selectedItem?.amount || formModel?.['Invoice Amount'] || 0,
            currency: currency || formModel?.['Currency'] || 'USD',
            invoiceNumber:
              formModel?.['Invoice Number'] ||
              formModel?.['Invoice No'] ||
              selectedItem?.invoiceNumber ||
              '',
            poNumber: poVal || selectedItem?.purchaseOrderNumber || '',
            requestNo: selectedItem?.requestNo || selectedItem?.reqNo || '',
            vendor:
              formModel?.['Supplier Name'] ||
              formModel?.['Vendor Name'] ||
              selectedItem?.vendor ||
              '',
          }
          const context: ApiPlaygroundContext = {
            actionName: action?.label || 'Paid',
            document: docInfo,
            endpoint: action?.endpoint || PLAYGROUND_URL,
            requestPayload: docInfo,
          }
          setPlaygroundContext(context)
          openPlayground()
        }
      } catch (err) {
        console.error('Error parsing autoOpenPlaygroundAction:', err)
      }
    }
  }, [
    selectedItem,
    formModel,
    currency,
    poVal,
    setPlaygroundContext,
    openPlayground,
  ])

  const agentDecision = currentAgentData?.decision || selectedItem?.decision

  let finalStatusBadge = ''
  // Ended on a Rejected step: that outcome matters more than the agent's verdict.
  if (
    getGenericStageInfo(rawWorkflowData || selectedWorkflow, stageRow)
      .isRejected
  ) {
    finalStatusBadge = 'Rejected'
  } else if (agentDecision) {
    const decUpper = String(agentDecision).toUpperCase()
    if (decUpper === 'APPROVED') {
      finalStatusBadge = 'Approved'
    } else if (decUpper === 'MATCHED') {
      finalStatusBadge = 'Matched'
    } else if (
      decUpper === 'PARTIALLY APPROVED' ||
      decUpper === 'PARTIALLY_APPROVED'
    ) {
      finalStatusBadge = 'Partially Approved'
    } else if (
      decUpper === 'PARTIALLY MATCHED' ||
      decUpper === 'PARTIAL MATCH'
    ) {
      finalStatusBadge = 'Partially Matched'
    } else if (decUpper === 'REJECTED') {
      finalStatusBadge = 'Rejected'
    } else if (decUpper === 'NOT MATCHED') {
      finalStatusBadge = 'Not Matched'
    } else {
      finalStatusBadge = String(agentDecision)
    }
  } else {
    if (isCurrentlyProcessing || isLoading) {
      finalStatusBadge = 'Setting up...'
    } else {
      const fallbackStage = selectedItem?.stage || selectedItem?.status
      finalStatusBadge =
        requestListTab ||
        activeTabValue ||
        fallbackStage ||
        'Finalizing Results...'
    }
  }

  let displayMessage = jobStatus?.message || jobStatus?.hangfireStatus || ''
  if (displayMessage === 'AP Agent finished') {
    displayMessage = 'AP Agent'
  } else if (displayMessage === 'Linking related records') {
    displayMessage = 'Linking PO Records'
  }

  let statusBadge = ''
  if (
    isCurrentlyProcessing &&
    apAgentJobId &&
    jobStatus &&
    !jobStatus.isCompleted
  ) {
    // statusBadge = jobStatus.stage
    if (displayMessage) {
      statusBadge += `${displayMessage}`
    }
  } else if (
    isCurrentlyProcessing &&
    apAgentJobId &&
    (!jobStatus || !jobStatus.isCompleted)
  ) {
    statusBadge = 'Preparing your request...'
  } else {
    // If job completed but we don't have agentDecision yet, show a loader status
    if (isCurrentlyProcessing && apAgentJobId && jobStatus && !agentDecision) {
      statusBadge = 'Finalizing Results...'
    } else {
      statusBadge = finalStatusBadge
    }
  }

  const handleShare = async (
    shares: {
      action: number
      addToUserList?: boolean
      email: string
      expiresAtUtc?: string
    }[],
    message: string,
  ) => {
    const instanceId =
      selectedItem?.workflowInstanceId || request?.workflowInstanceId
    const repositoryId =
      selectedItem?.repositoryId ||
      request?.repositoryId ||
      rawWorkflowData?.repositoryId
    const itemId =
      selectedItem?.itemId ||
      request?.itemId ||
      selectedItem?.fileId ||
      request?.fileId

    if (!instanceId) {
      showToast({
        message: t`No instance ID available to share`,
        variant: 'error',
      })
      return false
    }

    try {
      if (shares.length > 0) {
        await Promise.all(
          shares.map((share) =>
            workflowsApiV6.shareFile(String(instanceId), {
              action: share.action,
              addToUserList: share.addToUserList,
              email: share.email,
              expiresAtUtc: share.expiresAtUtc,
              itemId: String(itemId || ''),
              message,
              repositoryId: String(repositoryId || ''),
            }),
          ),
        )
      }
      showToast({ message: t`Request shared successfully`, variant: 'success' })
      return true
    } catch (error) {
      console.error('Failed to share:', error)
      showToast({
        message: shareErrorMessage(error, t`Failed to share request`),
        variant: 'error',
      })
      return false
    }
  }

  if (isInitiatingSubWorkflow && subWorkflow.childWorkflow) {
    const parentProcessId = genericInstanceId || selectedItem?.processId
    return (
      <SubWorkflowRequest
        childWorkflow={subWorkflow.childWorkflow}
        parent={{
          attachments: isGenericWorkflow ? genericAttachments : undefined,
          fields: isGenericWorkflow
            ? genericFormPanels
            : getFormPanels(overviewWorkflowData),
          model: isGenericWorkflow ? genericFormModel : formModel,
          requestNo: resolvedRequestNo,
          workflowName: String(rawWorkflowData?.name || ''),
        }}
        onClose={() => setIsInitiatingSubWorkflow(false)}
        onCreated={async ({ processId, requestNo }) => {
          if (!processId || !parentProcessId) return
          try {
            await linkSubProcess.mutateAsync([
              {
                mainProcessId: parentProcessId,
                mainWorkflowId: resolvedWorkflowId,
                subProcessId: processId,
                subWorkflowId: subWorkflow.subWorkflowId,
              },
            ])
            const childLabel = requestNo || subWorkflow.childName
            showToast({
              message: t`Linked ${childLabel} to ${resolvedRequestNo} as a sub-process.`,
              variant: 'success',
            })
          } catch {
            showToast({
              message: t`The request was created, but it could not be linked to ${resolvedRequestNo}.`,
              variant: 'error',
            })
          }
        }}
      />
    )
  }

  return (
    <div className='flex h-full min-h-0 w-full flex-col overflow-hidden p-0'>
      <div className='sticky top-0 z-50 bg-surface'>
        <Header
          activeAction={activeAction}
          agentData={currentAgentData}
          approveLoading={submitting}
          assigneeLabel={assigneeLabel}
          budget={isAtEndBlock ? null : headerBudget}
          currency={currency}
          hideActions={hideActions}
          hideShare={isViewOnlyShare || trialViewOnly}
          isEditing={isEditing}
          isFourthItem={isFourthItem}
          isLoading={isLoading}
          isProcessing={isCurrentlyProcessing && isAutoRoutedAgentStage}
          percent={jobStatus?.percent}
          poNumber={poVal}
          poValue={poValue}
          requestNo={resolvedRequestNo}
          rightView={rightView}
          selectedItem={selectedItem}
          showApprove={isInboxTab}
          simple={isGenericWorkflow}
          stageTrail={stageTrail}
          status={statusBadge}
          subProcesses={showSubProcessTab ? subProcesses : undefined}
          totalAmount={totalAmount}
          workflowInsight={workflowAiInsight}
          actions={headerActions.map((a: any) => {
            // Quote edited after its PDF was generated: moving the request
            // on would send the stale PDF. Reject / Disqualify stay open.
            const actionLabel = String(a.label || a.value || '').toLowerCase()
            if (isFormUploading) {
              return {
                ...a,
                disabled: true,
                renderWrapper: (btn: React.ReactNode) => (
                  <Tooltip
                    content={t`A file is still uploading. Please wait for it to finish.`}
                    position='bottom'
                    width={240}
                  >
                    {btn}
                  </Tooltip>
                ),
                onClick: undefined,
              }
            }
            if (
              quoteRegenerationPending &&
              !actionLabel.includes('reject') &&
              !actionLabel.includes('disqualif')
            ) {
              return {
                ...a,
                disabled: true,
                renderWrapper: (btn: React.ReactNode) => (
                  <Tooltip
                    content={t`Quote data has changed. Regenerate the PDF before you continue.`}
                    position='bottom'
                    width={240}
                  >
                    {btn}
                  </Tooltip>
                ),
                onClick: undefined,
              }
            }
            if (
              String(a.value).toLowerCase() === 'forward' ||
              String(a.label).toLowerCase() === 'forward'
            ) {
              return {
                ...a,
                renderWrapper: (btn: React.ReactNode) => (
                  <ForwardPopover
                    target={btn}
                    users={allUsersForAssignee || []}
                    onConfirm={(userId, comments) => {
                      ;(window as any)._selectedForwardUserId = userId
                      if (comments) (window as any)._forwardComments = comments
                      handleVerifier(a.value)
                    }}
                  />
                ),
                onClick: (e: any) => {
                  e?.preventDefault?.()
                },
              }
            }
            return {
              ...a,
              onClick: a.onClick || (() => handleVerifier(a.value)),
            }
          })}
          attachmentCount={
            isGenericWorkflow
              ? genericAttachments.length
              : selectedItem?.attachmentCount || 0
          }
          commentsCount={
            isGenericWorkflow
              ? genericComments.length
              : selectedItem?.commentsCount || 0
          }
          enableAIInsights={
            hasAgentData ||
            hasWorkflowAiInsight ||
            Boolean(genericHeader.insight)
          }
          extraActions={
            canReinitiate || subWorkflow.canInitiate ? (
              <>
                {canReinitiate && (
                  <ReinitiateRequestButton
                    disabled={submitting}
                    loading={submitting && activeAction === REINITIATE_ACTION}
                    onClick={handleReinitiate}
                  />
                )}
                {subWorkflow.canInitiate && (
                  <InitiateSubWorkflowButton
                    childName={subWorkflow.childName}
                    disabled={submitting}
                    onClick={() => setIsInitiatingSubWorkflow(true)}
                  />
                )}
              </>
            ) : null
          }
          lastActionAt={
            selectedItem?.lastActionDate ||
            selectedItem?.lastAction?.date ||
            selectedItem?.lastAction?.createdAt ||
            selectedItem?.lastActionAt ||
            selectedItem?.updatedAt ||
            selectedItem?.actionDate ||
            selectedItem?.transactionCreatedAt ||
            selectedItem?.createdAtUtc ||
            selectedItem?.createdAt ||
            request?.updatedAt ||
            request?.transactionCreatedAt ||
            request?.createdAtUtc ||
            request?.createdAt
          }
          parentLink={
            parentProcess ? <ParentRequestLink parent={parentProcess} /> : null
          }
          raisedAt={
            selectedItem?.transactionCreatedAt ||
            selectedItem?.createdAtUtc ||
            selectedItem?.createdAt ||
            selectedItem?.createdOn ||
            selectedItem?.raisedAt ||
            selectedItem?.date ||
            request?.transactionCreatedAt ||
            request?.createdAtUtc ||
            request?.createdAt
          }
          raisedBy={
            selectedItem?.transactionCreatedByEmail ||
            selectedItem?.createdByName ||
            selectedItem?.createdByEmail ||
            selectedItem?.createdBy ||
            selectedItem?.raisedBy ||
            selectedItem?.userName ||
            selectedItem?.creatorName ||
            request?.transactionCreatedByEmail ||
            request?.createdByName ||
            request?.createdBy ||
            request?.userName ||
            authUserStore.getState().session?.name
          }
          shareInstanceId={String(
            selectedItem?.workflowInstanceId ||
              request?.workflowInstanceId ||
              '',
          )}
          stage={
            getStageNameFromWorkflow(
              selectedItem?.activityId || request?.activityId,
              rawWorkflowData || selectedWorkflow,
            ) ||
            selectedItem?.currentStage ||
            selectedItem?.stageName ||
            selectedItem?.stage ||
            selectedItem?.stepName ||
            request?.currentStage ||
            request?.stageName ||
            request?.stage ||
            selectedItem?.lastActionStageName ||
            request?.lastActionStageName
          }
          stageSince={
            selectedItem?.transactionCreatedAt || request?.transactionCreatedAt
          }
          subProcessCount={
            showSubProcessTab ? (subProcesses?.length ?? 0) : undefined
          }
          ticketUserId={
            selectedItem?.userId ||
            request?.userId ||
            authUserStore.getState().session?.id ||
            undefined
          }
          setRightView={setRightView}
          onApprove={handleVerifier}
          onBack={onBack || closeRequest}
          onManualCorrection={() => setIsEditing(!isEditing)}
          onNext={onNext}
          onPrev={onPrev}
          onShare={handleShare}
        />
      </div>

      {/* Tab Content */}
      <div className='flex min-h-0 w-full flex-1 overflow-hidden'>
        <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
          <AnimateFadeIn className='mt-0 flex min-h-0 flex-1 flex-col overflow-hidden px-0 pb-0'>
            {isGenericWorkflow ? (
              <GenericRequestOverview
                agentViewOnly={hideActions || trialViewOnly || !canRunAgents}
                attachments={genericAttachments}
                checklistChecked={checklistChecked}
                comments={genericComments}
                documentRequired={!!currentBlockSettings.documentRequired}
                formModel={genericFormModel}
                rawWorkflowData={overviewWorkflowData}
                rightView={rightView}
                selectedItem={request || selectedItem}
                signatureConfirmed={signatureConfirmed}
                userSignatureRequired={!!currentBlockSettings.userSignature}
                viewOnly={hideActions || trialViewOnly || !canActOnRequest}
                attachmentsLoading={
                  isGenericWorkflow &&
                  !!genericInstanceId &&
                  !genericAttachmentsFetched
                }
                checklistItems={
                  Array.isArray(currentBlockSettings.checklistItems)
                    ? currentBlockSettings.checklistItems
                    : []
                }
                renderConnectedForms={
                  connectedForms.enabled
                    ? (firstForm) => (
                        <RequestConnectedForms
                          connected={connectedForms}
                          currentActivityId={currentActivityId}
                          firstForm={firstForm}
                          stageSettings={currentBlockSettings}
                          viewOnly={hideActions || !canActOnRequest}
                        />
                      )
                    : undefined
                }
                setRightView={setRightView}
                onAttachmentsChanged={refetchGenericAttachments}
                onChecklistToggle={(id, checked) =>
                  setChecklistChecked((prev) => ({ ...prev, [id]: checked }))
                }
                onCommentsChanged={refetchGenericComments}
                onFieldChange={handleGenericFieldChange}
                onFieldsChange={handleGenericFieldsChange}
                onSignatureToggle={setSignatureConfirmed}
                onStagesChange={setWorkflowStages}
                onUploadingChange={setIsFormUploading}
              />
            ) : (
              <Overview
                agentData={currentAgentData}
                allowedLabels={allowedLabels}
                formDefinition={request?._formDefinition}
                formModel={formModel}
                isFourthItem={isFourthItem}
                isProcessing={isCurrentlyProcessing || isLoading}
                isThirdItem={isThirdItem}
                processId={Number(selectedItem?.processId)}
                repositoryId={Number(rawWorkflowData?.repositoryId)}
                rightView={rightView}
                selectedItem={request || selectedItem}
                selectedWorkflow={selectedWorkflow}
                transactionId={selectedItem?.transactionId as any}
                viewOnly={isViewOnlyShare || trialViewOnly}
                workflowId={resolvedWorkflowId}
                actions={(hideActions ? [] : headerActions).map((a: any) => {
                  if (
                    String(a.value).toLowerCase() === 'forward' ||
                    String(a.label).toLowerCase() === 'forward'
                  ) {
                    return {
                      ...a,
                      renderWrapper: (btn: React.ReactNode) => (
                        <ForwardPopover
                          target={btn}
                          users={allUsersForAssignee || []}
                          onConfirm={(userId, comments) => {
                            ;(window as any)._selectedForwardUserId = userId
                            if (comments)
                              (window as any)._forwardComments = comments
                            handleVerifier(a.value)
                          }}
                        />
                      ),
                      onClick: (e: any) => {
                        e?.preventDefault?.()
                      },
                    }
                  }
                  return {
                    ...a,
                    onClick: a.onClick || (() => handleVerifier(a.value)),
                  }
                })}
                setFormModel={setFormModel}
                setRightView={setRightView}
              />
            )}
          </AnimateFadeIn>
        </div>
      </div>
      {pendingPrompt && (
        <ActionPrompts
          action={pendingPrompt.action}
          needs={pendingPrompt.needs}
          opened={!!pendingPrompt}
          warning={
            isMismatch && isForwardAction(pendingPrompt.action)
              ? [
                  t`This invoice does not match its purchase order.`,
                  mismatchReason,
                ]
                  .filter(Boolean)
                  .join(' ')
              : undefined
          }
          onCancel={() => setPendingPrompt(null)}
          onComplete={(result) => {
            const { action } = pendingPrompt
            setPendingPrompt(null)
            void handleMoveNext(action, result)
          }}
        />
      )}
    </div>
  )
}

Request.displayName = 'Request'
// Memoised: the page around it refetches its lists and counts several times
// after an action, and each of those updates must not re-render this whole
// screen when its own props did not change.
export default memo(Request)

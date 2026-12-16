import { useQuery } from '@tanstack/react-query'
import workflowsApiV6, { type V6FilterField } from '@/api/v6/workflows'
import authUserStore from '@/stores/authUserStore'
import type { InboxItem, TableGroup, WorkflowOption } from '../types'
import requestStore from '../stores/useRequestStore'
import { extractPONumber } from '../utils/inboxItemDisplay'
import {
  countInboxSplit,
  filterInboxItemsByTab,
  isDuplicatedInboxItem,
} from '../utils/inboxList.utils'
import {
  getActionsForActivity,
  getStageNameFromWorkflow,
} from '../utils/workflow.utils'

/**
 * Grouping is applied entirely client-side against whatever page of items
 * the normal (ungrouped) list endpoints already returned — the backend's
 * grouped inbox-list endpoint is not used (see useInboxData's queryFn).
 */
const getGroupableFieldValue = (item: any, columnId: string): string => {
  if (columnId === 'poNumber') {
    const po = extractPONumber(item)
    return !po || po === '-' || po.toLowerCase() === 'root' ? 'No Group' : po
  }
  const raw = item?.[columnId]
  if (
    raw == null ||
    raw === '' ||
    raw === '-' ||
    String(raw).trim().toLowerCase() === 'root'
  ) {
    return 'No Group'
  }
  return String(raw).trim()
}

const applyClientGrouping = (
  items: InboxItem[],
  columnId: string,
): TableGroup[] => {
  const order: string[] = []
  const byGroup = new Map<string, InboxItem[]>()

  for (const item of items) {
    const rawKey = getGroupableFieldValue(item, columnId)
    const key =
      !rawKey || rawKey.toLowerCase() === 'root' ? 'No Group' : rawKey
    if (!byGroup.has(key)) {
      byGroup.set(key, [])
      order.push(key)
    }
    byGroup.get(key)!.push(item)
  }

  return order.map((key) => {
    const groupItems = byGroup.get(key)!
    return {
      groupCount: groupItems.length,
      groupId: key === 'No Group' ? 'no-group' : key,
      groupKey: key,
      groupValue: key,
      items: groupItems,
    }
  })
}

const toFiniteCount = (value: unknown): number | null => {
  const count = Number(value)
  return Number.isFinite(count) && count >= 0 ? count : null
}

const unwrapListPayload = (raw: unknown): Record<string, unknown> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const record = raw as Record<string, unknown>
  if (Array.isArray(record.items) || record.totalCount != null) return record
  if (
    record.data &&
    typeof record.data === 'object' &&
    !Array.isArray(record.data)
  ) {
    return record.data as Record<string, unknown>
  }
  return record
}

const readListItems = (payload: Record<string, unknown>): any[] =>
  Array.isArray(payload.items) ? payload.items : []

const readListTotalCount = (
  payload: Record<string, unknown>,
  itemCount: number,
): number => {
  const meta =
    payload.meta && typeof payload.meta === 'object'
      ? (payload.meta as Record<string, unknown>)
      : null
  const fromApi =
    toFiniteCount(payload.totalCount) ??
    toFiniteCount(payload.TotalCount) ??
    toFiniteCount(payload.totalItems) ??
    toFiniteCount(payload.total) ??
    toFiniteCount(meta?.totalCount) ??
    toFiniteCount(meta?.totalItems)
  if (fromApi != null && (fromApi > 0 || itemCount === 0)) return fromApi
  return itemCount
}

export const transformProcess = (
  process: any,
  groupKey: string,
  originalIndex: number,
  activeTab: string,
  selectedWorkflow: WorkflowOption | null,
): InboxItem => {
  let fieldsSource: any = {}
  if (process.formData) {
    // Copy before parsing. The detail view holds the same row object the
    // list rendered, and writing into formData.fields used to clear the
    // cached preview values by the time Back returned to the list.
    const cloneFields = (raw: any) =>
      raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
    if (typeof process.formData === 'string') {
      try {
        const parsed = JSON.parse(process.formData)
        fieldsSource = cloneFields(parsed?.fields || parsed || {})
      } catch {
        fieldsSource = {}
      }
    } else if (typeof process.formData === 'object') {
      fieldsSource = cloneFields(
        process.formData?.fields || process.formData || {},
      )
    }
  }

  // Parse any nested stringified JSON objects/arrays in fieldsSource
  Object.keys(fieldsSource).forEach((key) => {
    let val = fieldsSource[key]
    if (
      typeof val === 'string' &&
      ((val.trim().startsWith('[') && val.trim().endsWith(']')) ||
        (val.trim().startsWith('{') && val.trim().endsWith('}')))
    ) {
      try {
        val = JSON.parse(val)
        fieldsSource[key] = val
      } catch {
        // Keep original
      }
    }
  })

  let parsedAgentResponse = null
  if (process.agentResponse) {
    if (typeof process.agentResponse === 'string') {
      try {
        parsedAgentResponse = JSON.parse(process.agentResponse)
      } catch {
        parsedAgentResponse = null
      }
    } else if (typeof process.agentResponse === 'object') {
      parsedAgentResponse = process.agentResponse
    }
  }

  const hasAgentResponse = !!(
    parsedAgentResponse && Object.keys(parsedAgentResponse).length > 0
  )

  const isStatusMatched =
    String(process.status || '').toUpperCase() === 'MATCHED'
  const isDecisionMatched =
    String(process.decision || '').toUpperCase() === 'MATCHED'
  const isReviewMatched =
    String(process.review || '').toUpperCase() === 'MATCHED'

  const status = isStatusMatched && !hasAgentResponse ? '' : process.status
  const decision =
    isDecisionMatched && !hasAgentResponse ? '' : process.decision
  const review = isReviewMatched && !hasAgentResponse ? '' : process.review

  // The designer label for the row's stage (picks up renamed stages). The
  // stage is the request's current step (currentActivityId); activityId is
  // the step this row was written on, e.g. a Sent row's Condition while the
  // request now waits on a Workflow Connector.
  const matchedStageName = getStageNameFromWorkflow(
    process.currentActivityId || process.activityId,
    selectedWorkflow,
    process.stageType,
  )

  const processCopy = {
    ...process,
    decision,
    formData: {
      ...(typeof process.formData === 'object' ? process.formData : {}),
      fields: fieldsSource,
    },
    review,
    stage: matchedStageName || process.stage,
    status,
  }

  const listTab = process._listTab || activeTab
  const activityUserEmail = String(process.activityUserEmail || '')
    .toLowerCase()
    .trim()

  const authState = authUserStore.getState() as any
  const currentUserEmail = String(
    authState.session?.email ||
      authState.identity?.email ||
      authState.user?.email ||
      authState.session?.loginName ||
      authState.identity?.userName ||
      '',
  )
    .toLowerCase()
    .trim()

  const isUserEmailMatched =
    activityUserEmail !== '' &&
    currentUserEmail !== '' &&
    activityUserEmail === currentUserEmail

  const parsedFlowJson =
    typeof selectedWorkflow?.flowJson === 'string'
      ? (() => {
          try {
            return JSON.parse(selectedWorkflow.flowJson)
          } catch {
            return null
          }
        })()
      : selectedWorkflow?.flowJson

  const isStageBased = Boolean(
    parsedFlowJson?.settings?.general?.isStageBased ||
    (parsedFlowJson?.settings?.general?.requestTabs || []).some(
      (t: any) => Array.isArray(t?.nodeIds) && t.nodeIds.length > 0,
    ),
  )

  const canMove =
    !process.completedAtUtc &&
    (listTab === 'Inbox' ||
      listTab === 'Exceptions' ||
      isUserEmailMatched ||
      (isStageBased && !activityUserEmail))

  const reservedFieldKeys = new Set([
    'activityId',
    'agentResponse',
    'decision',
    'documentGenerateResponse',
    'formData',
    'id',
    'processId',
    'qualifyAgentResponse',
    'quoteAgentResponse',
    'review',
    'stage',
    'stageType',
    'status',
    'workflowInstanceId',
  ])
  const dynamicFields: Record<string, any> = {}
  if (fieldsSource && typeof fieldsSource === 'object') {
    for (const [key, value] of Object.entries(fieldsSource)) {
      if (reservedFieldKeys.has(key)) continue
      const existing = (processCopy as any)[key]
      const incomingEmpty =
        value === undefined || value === null || value === ''
      const existingFilled =
        existing !== undefined && existing !== null && existing !== ''
      if (incomingEmpty && existingFilled) continue
      dynamicFields[key] = value
    }
  }
  let actions: any[] = []
  if (
    listTab === 'Inbox' ||
    listTab === 'Exceptions' ||
    listTab === 'Sent' ||
    isStageBased ||
    isUserEmailMatched
  ) {
    actions = getActionsForActivity(
      process.activityId,
      selectedWorkflow?.flowJson,
    )
  }
  const processId = process.workflowInstanceId || process.processId
  const referenceNumber =
    process.referenceNumber == null
      ? ''
      : String(process.referenceNumber).trim()
  const formEntryId = process.formEntryId
  const requestNo =
    referenceNumber ||
    (formEntryId !== undefined && formEntryId !== null && formEntryId !== ''
      ? `REQ-${formEntryId}`
      : '') ||
    (processId && typeof processId === 'string'
      ? `REQ-${processId.substring(0, 8).toUpperCase()}`
      : '') ||
    process.requestNo ||
    ''

  const hasAgentDecision = !!(
    processCopy.review ||
    parsedAgentResponse?.decision ||
    process.completedAtUtc
  )
  const stageTypeUpper = String(process.stageType || '').toUpperCase()
  const stageLower = String(process.stage || '').toLowerCase()
  // Manual user steps (INTERNAL_ACTOR) keep their action button. A later
  // Document Generate agent does not put the current human stage into processing.
  const isAgentStage =
    stageTypeUpper.includes('AGENT') || stageLower.includes('agent')
  const hasStageAgentPayload = (() => {
    if (stageLower.includes('document')) {
      return process.documentGenerateResponse != null
    }
    if (stageLower.includes('quote')) {
      return process.quoteAgentResponse != null
    }
    if (stageLower.includes('qualify')) {
      return process.qualifyAgentResponse != null
    }
    return (
      hasAgentResponse ||
      process.qualifyAgentResponse != null ||
      process.quoteAgentResponse != null ||
      process.documentGenerateResponse != null
    )
  })()
  const isAgentProcessing =
    Boolean(process.apAgentJobId || process.jobId) &&
    ((process.stageType === 'AP_AGENT' && !hasAgentDecision) ||
      (isAgentStage && !hasStageAgentPayload && !process.completedAtUtc))

  if (parsedAgentResponse) {
    parsedAgentResponse = {
      ...parsedAgentResponse,
      id:
        process.activityId ||
        parsedAgentResponse.id ||
        Math.random().toString(),
      reqNo: requestNo,
      stage: process.stageType === 'AP_AGENT' ? process.stage : 'AI Agent',
    }
  }

  const isDuplicateInvoice = isDuplicatedInboxItem({
    _agentData: parsedAgentResponse ? [parsedAgentResponse] : [],
    _agentResponse: parsedAgentResponse,
    decision: processCopy.decision,
    formData: processCopy.formData,
    review: processCopy.review,
    status: processCopy.status,
  })

  return {
    ...processCopy,
    ...dynamicFields,
    _actions: actions,
    _agentData: parsedAgentResponse ? [parsedAgentResponse] : [],
    _agentResponse: parsedAgentResponse,
    _canMove: canMove,
    _groupKey: groupKey
      ? groupKey.toLowerCase() === 'root'
        ? 'No Group'
        : groupKey
      : listTab,
    _listTab: listTab,
    _originalIndex: originalIndex,
    documentNumber: requestNo,
    id: processId || process.id,
    isDuplicateInvoice,
    processId: processId,
    raisedAt:
      process.createdAtUtc || process.transactionCreatedAt || process.raisedAt,
    raisedBy: process.transactionCreatedByEmail || process.raisedBy,
    requestNo: requestNo,
    ...(isAgentProcessing
      ? (() => {
          const rowId = processId || process.id
          const storeState = requestStore.getState()
          const jobStatuses = storeState.jobStatuses || {}
          const jobMappings = storeState.jobMappings || {}

          let matchedJobStatus = jobStatuses[String(rowId)]
          if (!matchedJobStatus && process.apAgentJobId) {
            const mappedJobId = jobMappings[String(process.apAgentJobId)]
            if (mappedJobId) {
              matchedJobStatus =
                jobStatuses[String(mappedJobId)] ||
                jobStatuses[`job-${mappedJobId}`]
            }
            if (!matchedJobStatus) {
              matchedJobStatus = jobStatuses[`job-${process.apAgentJobId}`]
            }
          }

          const isCompleted = matchedJobStatus?.isCompleted || false
          const stage = matchedJobStatus?.stage || process.stage || 'Start'
          const statusVal = isCompleted
            ? matchedJobStatus?.decision || (hasAgentResponse ? 'Matched' : '')
            : 'Progressing'

          return {
            isProcessing: !isCompleted,
            stage,
            status: statusVal,
          }
        })()
      : {}),
  }
}

const listItemKey = (item: any): string =>
  String(item?.workflowInstanceId || item?.processId || item?.id || '')

/** True when a list row is still waiting on an agent / job (should auto-refresh). */
export const isListTicketLoading = (item: any): boolean => {
  if (!item || typeof item !== 'object') return false
  if (item.isProcessing === true) return true
  if (item.apAgentJobId) return true

  const status = String(item.status || '').toLowerCase()
  if (status === 'progressing' || status === 'processing') return true

  const stageType = String(item.stageType || '').toUpperCase()
  const stage = String(item.stage || item.currentStage || '').toLowerCase()
  const isAgentStage = stageType.includes('AGENT') || stage.includes('agent')

  if (!isAgentStage) return false

  // Require the response that matches the current agent stage.
  if (stage.includes('document')) {
    return item.documentGenerateResponse == null
  }
  if (stage.includes('quote')) {
    return item.quoteAgentResponse == null
  }
  if (stage.includes('qualify')) {
    return item.qualifyAgentResponse == null
  }

  const hasAgentData =
    item.qualifyAgentResponse != null ||
    item.quoteAgentResponse != null ||
    item.documentGenerateResponse != null ||
    item.agentResponse != null ||
    item._agentResponse != null ||
    (Array.isArray(item._agentData) && item._agentData.length > 0)

  return !hasAgentData
}

/** A row raised in the last 90s with no AI insight yet: the insight is generated in the background. */
const AI_INSIGHT_WAIT_MS = 90_000
const isAwaitingAiInsight = (item: any, isInboxTab: boolean): boolean => {
  if (!item || typeof item !== 'object' || item.aiInsight) return false
  // Insights are shown on inbox items only (requests waiting for the user's action).
  if (!isInboxTab && item.mailbox !== 'inbox') return false
  const raw = item.transactionCreatedAt || item.createdAtUtc
  if (typeof raw !== 'string' || !raw) return false
  const at = Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(raw) ? raw : `${raw}Z`)
  return Number.isFinite(at) && Date.now() - at < AI_INSIGHT_WAIT_MS
}

const ticketListHasLoading = (
  rawData: unknown,
  isLoadingRow: (item: any) => boolean = isListTicketLoading,
): boolean => {
  if (!rawData) return false

  // Selected shape: { data: TableGroup[] } or TableGroup[]
  const maybeGroups = Array.isArray(rawData)
    ? rawData
    : Array.isArray((rawData as any)?.data)
      ? (rawData as any).data
      : null

  if (Array.isArray(maybeGroups)) {
    for (const group of maybeGroups) {
      const rows = Array.isArray(group?.items)
        ? group.items
        : Array.isArray(group?.value)
          ? group.value
          : null
      if (!rows) {
        // Flat API row nested as group itself
        if (isLoadingRow(group)) return true
        continue
      }
      for (const row of rows) {
        if (Array.isArray(row?.value)) {
          if (row.value.some(isLoadingRow)) return true
        } else if (isLoadingRow(row)) {
          return true
        }
      }
    }
  }

  return false
}

const mergeKanbanLists = (
  inboxItems: any[],
  sentItems: any[],
  completedItems: any[],
) => {
  const seen = new Set<string>()
  const merged: any[] = []
  const add = (items: any[], listTab: string) => {
    for (const item of items) {
      const key = listItemKey(item)
      if (key && seen.has(key)) continue
      if (key) seen.add(key)
      merged.push({ ...item, _listTab: listTab })
    }
  }
  add(inboxItems, 'Inbox')
  add(sentItems, 'Sent')
  add(completedItems, 'Closed')
  return merged
}

const fetchInboxDataFn = async (
  activeTab: string,
  workflowId: string,
  page: number,
  pageSize: number,
) => {
  switch (activeTab) {
    case 'Kanban': {
      const [inboxRes, sentRes, completedRes] = await Promise.all([
        workflowsApiV6.getInboxList(workflowId, page, pageSize),
        workflowsApiV6.getSentList(workflowId, page, pageSize),
        workflowsApiV6.getCompletedList(workflowId, page, pageSize),
      ])

      if (inboxRes.error && sentRes.error && completedRes.error) {
        throw new Error(inboxRes.error || sentRes.error || completedRes.error)
      }

      const inboxPayload = unwrapListPayload(
        inboxRes.error ? {} : inboxRes.data,
      )
      const sentPayload = unwrapListPayload(sentRes.error ? {} : sentRes.data)
      const completedPayload = unwrapListPayload(
        completedRes.error ? {} : completedRes.data,
      )
      const inboxItems = inboxRes.error ? [] : readListItems(inboxPayload)
      const sentItems = sentRes.error ? [] : readListItems(sentPayload)
      const completedItems = completedRes.error
        ? []
        : readListItems(completedPayload)
      const merged = mergeKanbanLists(inboxItems, sentItems, completedItems)
      const totalItems =
        (inboxRes.error
          ? 0
          : readListTotalCount(inboxPayload, inboxItems.length)) +
        (sentRes.error
          ? 0
          : readListTotalCount(sentPayload, sentItems.length)) +
        (completedRes.error
          ? 0
          : readListTotalCount(completedPayload, completedItems.length))

      return {
        data: [
          {
            key: 'root',
            value: merged,
          },
        ],
        meta: {
          totalItems: totalItems || merged.length,
        },
      }
    }
    case 'Sent': {
      const sentRes = await workflowsApiV6.getSentList(
        workflowId,
        page,
        pageSize,
      )
      if (sentRes.error) {
        throw new Error(sentRes.error)
      }
      const payload = unwrapListPayload(sentRes.data)
      const items = readListItems(payload)
      return {
        data: [
          {
            key: 'root',
            value: items,
          },
        ],
        meta: {
          totalItems: readListTotalCount(payload, items.length),
        },
      }
    }
    case 'Closed': {
      const completedRes = await workflowsApiV6.getCompletedList(
        workflowId,
        page,
        pageSize,
      )
      if (completedRes.error) {
        throw new Error(completedRes.error)
      }
      const payload = unwrapListPayload(completedRes.data)
      const items = readListItems(payload)
      return {
        data: [
          {
            key: 'root',
            value: items,
          },
        ],
        meta: {
          totalItems: readListTotalCount(payload, items.length),
        },
      }
    }
    case 'Processed': {
      const [sentRes, completedRes] = await Promise.all([
        workflowsApiV6.getSentList(workflowId, page, pageSize),
        workflowsApiV6.getCompletedList(workflowId, page, pageSize),
      ])

      if (sentRes.error) throw new Error(sentRes.error)
      if (completedRes.error) throw new Error(completedRes.error)

      const sentPayload = unwrapListPayload(sentRes.data)
      const completedPayload = unwrapListPayload(completedRes.data)
      const sentItems = readListItems(sentPayload)
      const completedItems = readListItems(completedPayload)
      const combinedData = [...sentItems, ...completedItems]
      const totalItems =
        readListTotalCount(sentPayload, sentItems.length) +
        readListTotalCount(completedPayload, completedItems.length)

      return {
        data: [
          {
            key: 'root',
            value: combinedData,
          },
        ],
        meta: {
          totalItems,
        },
      }
    }
    case 'Exceptions':
    case 'Inbox': {
      const v6Res = await workflowsApiV6.getInboxList(
        workflowId,
        page,
        pageSize,
      )
      if (v6Res.error) {
        throw new Error(v6Res.error)
      }
      const payload = unwrapListPayload(v6Res.data)
      const items = readListItems(payload)
      return {
        data: [
          {
            key: 'root',
            value: items,
          },
        ],
        meta: {
          totalItems: readListTotalCount(payload, items.length),
        },
      }
    }
    default:
      // Custom tabs beyond the first 3 (Inbox/Sent/Closed or
      // Inbox/Exceptions/Processed) have no data source yet.
      return {
        data: [{ key: 'root', value: [] }],
        meta: { totalItems: 0 },
      }
  }
}

interface IndexTracker {
  value: number
}

const handleGroupedInner = (
  inner: any,
  idx: number,
  activeTab: string,
  selectedWorkflow: WorkflowOption | null,
  tracker: IndexTracker,
  groupedData: TableGroup[],
) => {
  const validItems = []
  for (const p of inner.value) {
    if (p && (p.processId || p.id || p.workflowInstanceId)) {
      validItems.push(p)
    }
  }

  const rawKey = inner.key
  const isRootOrMissing =
    !rawKey ||
    rawKey === '-' ||
    String(rawKey).trim().toLowerCase() === 'root'
  const displayKey = isRootOrMissing ? 'No Group' : String(rawKey).trim()

  const groupItems = validItems.map((p) => {
    const item = transformProcess(
      p,
      displayKey,
      tracker.value,
      activeTab,
      selectedWorkflow,
    )
    tracker.value++
    return item
  })

  if (groupItems.length > 0) {
    groupedData.push({
      groupCount: groupItems.length,
      groupId: isRootOrMissing ? 'no-group' : (inner.key || `group-${idx}`),
      groupKey: displayKey,
      groupValue: displayKey,
      items: groupItems,
    })
  }
}

const handleFlatInner = (
  inner: any,
  activeTab: string,
  selectedWorkflow: WorkflowOption | null,
  tracker: IndexTracker,
  groupedData: TableGroup[],
) => {
  const transformed = transformProcess(
    inner,
    activeTab,
    tracker.value,
    activeTab,
    selectedWorkflow,
  )
  tracker.value++

  const rootGroup = groupedData.find((g) => g.groupId === 'root')
  if (rootGroup) {
    rootGroup.items.push(transformed)
    rootGroup.groupCount = rootGroup.items.length
  } else {
    groupedData.push({
      groupCount: 1,
      groupId: 'root',
      items: [transformed],
    })
  }
}

export type TabStageConfig = {
  isStageBased?: boolean
  nodeIds?: string[]
}

export const useInboxData = (
  selectedWorkflow: WorkflowOption | null,
  page: number,
  pageSize: number,
  groupBy: string[],
  activeTab: string = 'Inbox',
  filterClauses: any[] = [],
  // Unused: grouping is resolved client-side without the field schema.
  _filterFields: V6FilterField[] = [],
  tabStageConfig?: TabStageConfig,
) => {
  return useQuery({
    enabled: !!selectedWorkflow?.id && selectedWorkflow.id !== 'procurement',
    gcTime: 5 * 60 * 1000,
    // `groupBy`/`filterFields` deliberately excluded: grouping is applied
    // client-side in `select` below and never triggers a refetch.
    queryKey: [
      'inbox',
      selectedWorkflow?.id,
      page,
      pageSize,
      activeTab,
      filterClauses,
      tabStageConfig?.isStageBased,
      tabStageConfig?.nodeIds,
    ],
    retry: 1,
    staleTime: 10000,
    queryFn: async () => {
      const workflowId = selectedWorkflow?.id
      if (!workflowId || workflowId === 'procurement') {
        return { data: [], meta: { totalItems: 0 } }
      }

      try {
        // Grouping is applied client-side in `select` below (see
        // applyClientGrouping) — it is intentionally never sent to the
        // backend, so `groupBy` never changes which endpoint/payload we use.
        if (filterClauses && filterClauses.length > 0) {
          const searchRes = await workflowsApiV6.searchTickets(
            String(workflowId),
            {
              currentPage: page,
              filterBy: filterClauses,
              groupBy: '',
              itemsPerPage: pageSize,
              sortBy: { criteria: 'raisedAt', order: 'DESC' },
            },
          )
          if (searchRes.error) throw new Error(searchRes.error)
          return searchRes.data || { data: [], meta: { totalItems: 0 } }
        }

        if (tabStageConfig?.isStageBased) {
          const byActivityRes = await workflowsApiV6.getWorkflowsByActivity(
            String(workflowId),
            tabStageConfig.nodeIds || [],
            page,
            pageSize,
          )
          if (byActivityRes.error) {
            throw new Error(byActivityRes.error)
          }
          const payload = unwrapListPayload(byActivityRes.data)
          const items = readListItems(payload)
          return {
            data: [
              {
                key: 'root',
                value: items,
              },
            ],
            meta: {
              totalItems: readListTotalCount(payload, items.length),
            },
          }
        }

        return await fetchInboxDataFn(
          activeTab,
          String(workflowId),
          page,
          pageSize,
        )
      } catch (error) {
        // Rethrow: an empty result here would be cached as a success and show
        // "nothing assigned" for a list that merely failed to load.
        console.error(error)
        throw error
      }
    },

    refetchInterval: (query: any) => {
      // Kanban board keeps itself fresh while open.
      if (activeTab === 'Kanban') return 20_000

      // Prefer selected/observer data; fall back to raw cache payload.
      const selected = query.state?.data
      const raw = query.state?.data?.data ?? query.state?.data
      const hasLoading =
        ticketListHasLoading(selected) || ticketListHasLoading(raw)
      if (hasLoading) return 15_000

      // New rows get their AI insight a few seconds after the move: poll briefly
      // so it shows without a manual refresh.
      const isInboxTab = activeTab === 'Inbox'
      const awaitsRow = (item: any) => isAwaitingAiInsight(item, isInboxTab)
      const awaitsInsight =
        ticketListHasLoading(selected, awaitsRow) ||
        ticketListHasLoading(raw, awaitsRow)
      return awaitsInsight ? 4_000 : false
    },

    select: (payload: any) => {
      const apiData = payload?.data?.data || payload?.data || []
      const totalItems =
        payload?.meta?.totalItems || payload?.data?.meta?.totalItems || 0

      const groupedData: TableGroup[] = []
      const tracker = { value: 0 }

      if (Array.isArray(apiData)) {
        for (const outer of apiData) {
          if (!outer || !Array.isArray(outer.value)) continue

          for (let idx = 0; idx < outer.value.length; idx++) {
            const inner = outer.value[idx]
            if (!inner) continue

            if (Array.isArray(inner.value)) {
              handleGroupedInner(
                inner,
                idx,
                activeTab,
                selectedWorkflow,
                tracker,
                groupedData,
              )
            } else if (
              inner.processId ||
              inner.id ||
              inner.workflowInstanceId
            ) {
              handleFlatInner(
                inner,
                activeTab,
                selectedWorkflow,
                tracker,
                groupedData,
              )
            }
          }
        }
      }

      const allItems = groupedData.flatMap((group) => group.items)
      const { exceptionsCount, inboxTabCount } = countInboxSplit(allItems)

      const filteredGroupedData =
        activeTab === 'Inbox' || activeTab === 'Exceptions'
          ? groupedData
              .map((group) => {
                const items = filterInboxItemsByTab(group.items, activeTab)
                return {
                  ...group,
                  groupCount: items.length,
                  items,
                }
              })
              .filter((group) => group.items.length > 0)
          : groupedData

      let tabTotalItems = totalItems > 0 ? totalItems : inboxTabCount
      if (activeTab === 'Exceptions') tabTotalItems = exceptionsCount

      const finalGroupedData =
        groupBy && groupBy.length > 0
          ? applyClientGrouping(
              filteredGroupedData.flatMap((group) => group.items),
              groupBy[0],
            )
          : filteredGroupedData

      return {
        data: finalGroupedData,
        exceptionsCount,
        inboxTabCount,
        totalItems: tabTotalItems,
      }
    },
  })
}

import { useLingui } from '@lingui/react/macro'
import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { V6SearchFilterClause } from '@/api/v6/workflows'
import type { Option } from '@/types/option'
import {
  connectWatchFox,
  getMailboxes,
  WATCHFOX_CONFIG,
} from '@/api/emailIngest'
import workflowsApiV6, {
  mapPublishedWorkflowListToOptions,
  type V6FilterField,
  type WorkflowOptionItem,
} from '@/api/v6/workflows'
import Icon from '@/components/base/icon/Icon'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import showToast from '@/components/base/toast/showToast'
import PageEmptyState from '@/components/common/PageEmptyState'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import useIsViewOnly from '@/features/sandbox/useIsViewOnly'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import { queryClient } from '@/lib/tanstack-query/queryClient'
import setupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import { invalidateRequestLists } from '@/pages/requests/hooks/useAllWorkflowsInbox'
import useRefreshListsOnRequestClose from '@/pages/requests/hooks/useRefreshListsOnRequestClose'
import useAuthUserStore from '@/stores/authUserStore'
import type {
  InboxItem,
  IRequestMeta,
  RequestViewMode,
  WorkflowOption,
} from './types'
import { parseListReportButtons } from '../workflows/utils/listReportButtons'
import AllWorkflowsInbox from './components/AllWorkflowsInbox'
import Header from './components/Header'
import InboxList from './components/InboxList'
import MyMailboxes from './components/MyMailboxes'
import { ProcessingBackgroundManager } from './components/ProcessingBackgroundManager'
import Request from './components/request/Request'
import { transformProcess, useInboxData } from './hooks/useInboxData'
import useInlineRequestOverview from './hooks/useInlineRequestOverview'
import { useStableRequestKey } from './hooks/useStableRequestKey'
import requestStore from './stores/useRequestStore'
import {
  inboxInstanceId,
  type InboxQueueEntry,
  queueNeighbours,
} from './utils/inboxQueue'
import {
  canConnectMailbox,
  getNewRequestAccess,
  isStartedFromDocument,
} from './utils/newRequestAccess'
import {
  findRequestRow,
  loadOverviewWorkflow,
} from './utils/requestOverviewLoader'
import { requestTabLabel } from './utils/requestTabLabel'
import {
  extractBlocks,
  isAccountsPayableWorkflow,
} from './utils/workflow.utils'

type WorkflowLoadStatus = 'loading' | 'ready' | 'empty'

const MANUALLY_SELECTED_WORKFLOW_ID_KEY =
  'v6_requests_manually_selected_workflow_id'

const getManuallySelectedWorkflowId = (): string | null => {
  try {
    return sessionStorage.getItem(MANUALLY_SELECTED_WORKFLOW_ID_KEY)
  } catch {
    return null
  }
}

const setManuallySelectedWorkflowId = (id: string | number) => {
  try {
    sessionStorage.setItem(MANUALLY_SELECTED_WORKFLOW_ID_KEY, String(id))
  } catch {
    // ignore
  }
}

// The Procurement option (an outside agent page) is only for these accounts.
const PROCUREMENT_EMAILS = new Set([
  'admin@ezofis.com',
  'kenneth@quanticslt.com',
])

const canSeeProcurement = () => {
  const { session, user } = useAuthUserStore.getState()
  const email = String(
    session?.email ||
      user?.email ||
      (user as null | { Email?: string })?.Email ||
      '',
  )
    .trim()
    .toLowerCase()
  return PROCUREMENT_EMAILS.has(email)
}

const isAccountsPayableWorkflowName = (name: string) =>
  name.trim().toLowerCase().includes('accounts payable')

const findAccountsPayableOption = (options: WorkflowOptionItem[]) =>
  options.find((opt) => isAccountsPayableWorkflowName(String(opt.name || '')))

const wait = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

function flattenRows(groups: any[]): any[] {
  const out: any[] = []
  const walk = (node: any) => {
    if (!node) return
    if (Array.isArray(node.items)) out.push(...node.items)
    if (Array.isArray(node.value)) out.push(...node.value)
    if (Array.isArray(node.rows)) out.push(...node.rows)
    if (Array.isArray(node.children)) node.children.forEach(walk)
    if (Array.isArray(node.groups)) node.groups.forEach(walk)
  }
  ;(groups || []).forEach(walk)
  return out
}

const isValidWatchEmail = (
  val?: string | null,
  userEmail?: string | null,
): boolean => {
  if (!val) return false
  const trimmed = String(val).trim()
  if (!trimmed) return false

  // Connector ID (e.g. cn_1c66f60d787e) is a valid connection identifier
  if (trimmed.startsWith('cn_') || trimmed.startsWith('wt_')) return true
  // If email, must contain @ and must not be the EZOFIS app login email
  if (!trimmed.includes('@')) return false
  const uEmail = String(userEmail || '')
    .toLowerCase()
    .trim()
  if (uEmail && trimmed.toLowerCase() === uEmail) return false
  return true
}

const getStoredConnectionForUser = (
  userId?: string | null,
  userEmail?: string | null,
): string | null => {
  if (typeof window === 'undefined') return null
  const uId = String(userId || '')
    .toLowerCase()
    .trim()
  const uEmail = String(userEmail || '')
    .toLowerCase()
    .trim()
  if (!uId && !uEmail) return null

  try {
    // 1. User-scoped keys
    if (uId) {
      const stored = localStorage.getItem(`v6_watchfox_connected_email_${uId}`)
      if (isValidWatchEmail(stored, uEmail)) return stored!.trim()
    }
    if (uEmail) {
      const stored = localStorage.getItem(
        `v6_watchfox_connected_email_${uEmail}`,
      )
      if (isValidWatchEmail(stored, uEmail)) return stored!.trim()
    }

    // 2. Multi-user connection map
    const mapStr = localStorage.getItem('v6_watchfox_user_connections')
    if (mapStr) {
      const map = JSON.parse(mapStr)
      const entry = (uId && map[uId]) || (uEmail && map[uEmail])
      if (entry) {
        if (isValidWatchEmail(entry.email, uEmail)) {
          return String(entry.email).trim()
        }
        if (entry.connectionId) {
          return String(entry.connectionId).trim()
        }
      }
    }

    // 3. Shared connection info object with linked user identity
    const info = localStorage.getItem('v6_watchfox_connection_info')
    if (info) {
      const parsed = JSON.parse(info)
      const linkedUserId = String(parsed?.userId || '')
        .toLowerCase()
        .trim()
      const linkedUserEmail = String(parsed?.userEmail || '')
        .toLowerCase()
        .trim()
      const accountEmail = String(parsed?.email || '').trim()
      const connectionId = String(parsed?.connectionId || '').trim()

      if (
        (uId && linkedUserId && uId === linkedUserId) ||
        (uEmail && linkedUserEmail && uEmail === linkedUserEmail)
      ) {
        if (isValidWatchEmail(accountEmail, uEmail)) {
          return accountEmail
        }
        if (connectionId) {
          return connectionId
        }
      }
    }
    return null
  } catch {
    return null
  }
}

const getStoredConnectionInfoForUser = (
  userId?: string | null,
  userEmail?: string | null,
): { connectionId?: string; email?: string; watchId?: string } | null => {
  if (typeof window === 'undefined') return null
  const uId = String(userId || '')
    .toLowerCase()
    .trim()
  const uEmail = String(userEmail || '')
    .toLowerCase()
    .trim()
  if (!uId && !uEmail) return null

  try {
    const mapStr = localStorage.getItem('v6_watchfox_user_connections')
    if (mapStr) {
      const map = JSON.parse(mapStr)
      if (uId && map[uId]) return map[uId]
      if (uEmail && map[uEmail]) return map[uEmail]
    }

    const info = localStorage.getItem('v6_watchfox_connection_info')
    if (info) {
      const parsed = JSON.parse(info)
      const linkedUserId = String(parsed?.userId || '')
        .toLowerCase()
        .trim()
      const linkedUserEmail = String(parsed?.userEmail || '')
        .toLowerCase()
        .trim()
      if (
        (uId && linkedUserId && uId === linkedUserId) ||
        (uEmail && linkedUserEmail && uEmail === linkedUserEmail)
      ) {
        return parsed
      }
    }
    return null
  } catch {
    return null
  }
}

const saveStoredConnectionForUser = (
  accountEmail: string,
  userId?: string | null,
  userEmail?: string | null,
  connectionId?: string,
  watchId?: string,
) => {
  if (typeof window === 'undefined') return
  const uId = String(userId || '')
    .toLowerCase()
    .trim()
  const uEmail = String(userEmail || '')
    .toLowerCase()
    .trim()
  let aEmail = String(accountEmail || '').trim()

  if (uEmail && aEmail.toLowerCase() === uEmail) {
    aEmail = ''
  }
  if (!aEmail.includes('@') && !aEmail.startsWith('cn_')) {
    aEmail = ''
  }

  const storedIdentifier = aEmail || connectionId || ''
  if (!storedIdentifier) return

  try {
    if (uId) {
      localStorage.setItem(
        `v6_watchfox_connected_email_${uId}`,
        storedIdentifier,
      )
    }
    if (uEmail) {
      localStorage.setItem(
        `v6_watchfox_connected_email_${uEmail}`,
        storedIdentifier,
      )
    }

    const mapStr = localStorage.getItem('v6_watchfox_user_connections')
    const map = mapStr ? JSON.parse(mapStr) : {}
    const entry = {
      connectedAt: Date.now(),
      connectionId: connectionId || '',
      email: aEmail,
      userEmail: uEmail,
      userId: uId,
      watchId: watchId || '',
    }
    if (uId) map[uId] = entry
    if (uEmail) map[uEmail] = entry
    localStorage.setItem('v6_watchfox_user_connections', JSON.stringify(map))

    localStorage.setItem('v6_watchfox_connection_info', JSON.stringify(entry))
    localStorage.setItem('v6_watchfox_connected_time', String(Date.now()))
    // Remove global unlinked key so it cannot leak to other users
    localStorage.removeItem('v6_watchfox_connected_email')
  } catch {
    // ignore
  }
}

const SESSION_KEY = 'ezofis_requests_page_state'

function getStoredState() {
  try {
    const stored = sessionStorage.getItem(SESSION_KEY)
    return stored ? JSON.parse(stored) : null
  } catch {
    return null
  }
}

/** Session flag: '0' when the user last chose a single workflow. */
const ALL_WORKFLOWS_VIEW_KEY = 'ezofis_requests_all_workflows'

const RequestsPage = () => {
  const { t } = useLingui()
  const storedState = useMemo(() => getStoredState(), [])
  const [activeTab, setActiveTab] = useState<string>(
    storedState?.activeTab ?? 'Inbox',
  )
  const [viewMode, setViewMode] = useState<RequestViewMode>(
    storedState?.viewMode === 'table' ||
      storedState?.viewMode === 'grid' ||
      storedState?.viewMode === 'kanban'
      ? storedState.viewMode
      : 'grid',
  )

  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [workflowLoadStatus, setWorkflowLoadStatus] =
    useState<WorkflowLoadStatus>('loading')
  const [allWorkflow, setAllWorkflow] = useState<Option[] | null>(null)
  const [workflow, setWorkflow] = useState<Option | null>(null)
  const [metaData, setMetaData] = useState<IRequestMeta>()
  const [selectedWorkflow, setSelectedWorkflow] =
    useState<WorkflowOption | null>(requestStore.getState().selectedWorkflow)
  const [filterClauses, setFilterClauses] = useState<V6SearchFilterClause[]>(
    storedState?.filterClauses ?? [],
  )

  const {
    clearPendingDeepLink,
    closeRequest,
    isClosed,
    openNewRequest,
    openRequest,
    pendingDeepLink,
    pendingOpenNewRequest,
    rawWorkflowData,
    reloadMeta,
    selectedItem,
    stopRefresh,
    setPendingOpenNewRequest,
    setRawWorkflowData: setRawWorflow,
    setRequestListTab,
  } = requestStore()

  // Back from a request: its agent may have finished while it was open, so the
  // lists (kept mounted, polled only for rows still waiting on an agent) reload.
  useRefreshListsOnRequestClose(selectedItem)

  // Landing view: the inbox across every workflow ("All Workflows"), unless
  // the user last chose one workflow or a deep link / new request targets one.
  // True once the user picks All Workflows themselves: an empty inbox then
  // stays on the empty page instead of jumping to the first workflow.
  const [allWorkflowsChosen, setAllWorkflowsChosen] = useState(false)
  const [showAllWorkflows, setShowAllWorkflows] = useState<boolean>(() => {
    const state = requestStore.getState()
    if (state.pendingDeepLink || state.pendingOpenNewRequest) return false
    try {
      return sessionStorage.getItem(ALL_WORKFLOWS_VIEW_KEY) !== '0'
    } catch {
      return true
    }
  })
  useEffect(() => {
    try {
      sessionStorage.setItem(
        ALL_WORKFLOWS_VIEW_KEY,
        showAllWorkflows ? '1' : '0',
      )
    } catch {
      // ignore
    }
  }, [showAllWorkflows])
  useEffect(() => {
    if (pendingDeepLink || pendingOpenNewRequest) setShowAllWorkflows(false)
  }, [pendingDeepLink, pendingOpenNewRequest])
  // Sidebar Workflows icon: always land on the All Workflows inbox.
  const allWorkflowsSignal = requestStore((s) => s.allWorkflowsSignal)
  const lastAllWorkflowsSignal = useRef(allWorkflowsSignal)
  useEffect(() => {
    if (allWorkflowsSignal === lastAllWorkflowsSignal.current) return
    lastAllWorkflowsSignal.current = allWorkflowsSignal
    setShowAllWorkflows(true)
    setAllWorkflowsChosen(true)
  }, [allWorkflowsSignal])
  // The topbar title shows the workflow whose list is on screen.
  const listWorkflowName = showAllWorkflows
    ? null
    : String(workflow?.name || selectedWorkflow?.name || '') || null
  useEffect(() => {
    requestStore.getState().setListWorkflowName(listWorkflowName)
  }, [listWorkflowName])
  useEffect(() => () => requestStore.getState().setListWorkflowName(null), [])
  // "New" from All Workflows: open the new-request screen once that
  // workflow has loaded.
  const [pendingNewWorkflowId, setPendingNewWorkflowId] = useState<
    string | null
  >(null)

  const isAccountsPayable = useMemo(
    () => isAccountsPayableWorkflow(rawWorkflowData),
    [rawWorkflowData],
  )

  // The Requests-page tabs configured for this workflow (Workflow Settings
  // -> Request Views). Only the first 3 (by position) are wired to real
  // data - they map positionally to the Inbox/Sent/Completed (or
  // Invoices/Exceptions/Processed for AP) buckets regardless of their
  // custom label. Anything beyond that has no data source yet. An empty
  // config means "unconfigured" - fall back to the historical defaults.
  const requestTabs = useMemo(() => {
    const bucketKeys = isAccountsPayable
      ? ['Inbox', 'Exceptions', 'Processed']
      : ['Inbox', 'Sent', 'Closed']
    const defaultLabels = isAccountsPayable
      ? [t`Invoices`, t`Exceptions`, t`Processed`]
      : [t`Inbox`, t`Sent`, t`Completed`]

    const raw = rawWorkflowData?.workflowJson?.settings?.general?.requestTabs
    const configured = Array.isArray(raw) ? raw : []

    if (!configured.length) {
      return bucketKeys.map((value, index) => ({
        label: defaultLabels[index],
        value,
      }))
    }

    return configured.map((tabConfig: any, index: number) => ({
      label:
        String(tabConfig?.label || '').trim() ||
        defaultLabels[index] ||
        `Tab ${index + 1}`,
      value:
        index < bucketKeys.length
          ? bucketKeys[index]
          : `custom-${tabConfig?.id ?? index}`,
    }))
  }, [rawWorkflowData, isAccountsPayable, t])
  // Read by the deep-link effect, which must not restart when tabs change.
  const requestTabsRef = useRef(requestTabs)
  requestTabsRef.current = requestTabs

  const navigate = useNavigate()

  const [page, setPage] = useState(storedState?.page ?? 1)
  const [pageSize, setPageSize] = useState(
    storedState?.pageSize ?? DEFAULT_PAGE_SIZE,
  )
  const [groupBy, setGroupBy] = useState<string[]>(storedState?.groupBy ?? [])
  const listTotalsRef = useRef<{
    closed: number | null
    inbox: number | null
    sent: number | null
  }>({ closed: null, inbox: null, sent: null })
  // The Exceptions count is worked out from the rows of the Invoices/Exceptions
  // list. Remember it so the Exceptions tab keeps its count on other tabs.
  const exceptionsCountRef = useRef<number | null>(null)

  useEffect(() => {
    try {
      sessionStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          activeTab,
          filterClauses,
          groupBy,
          page,
          pageSize,
          viewMode,
        }),
      )
    } catch {
      // ignore
    }
  }, [activeTab, viewMode, filterClauses, page, pageSize, groupBy])

  const [filterFields, setFilterFields] = useState<V6FilterField[]>([])
  const [isFilterFieldsLoaded, setIsFilterFieldsLoaded] = useState(false)

  useEffect(() => {
    setIsFilterFieldsLoaded(false)
    if (selectedWorkflow?.id) {
      workflowsApiV6
        .getFilterFields(String(selectedWorkflow.id))
        .then((res) => {
          if (res.data?.fields) {
            setFilterFields(res.data.fields)
          }
        })
        .finally(() => {
          setIsFilterFieldsLoaded(true)
        })
    } else {
      setFilterFields([])
      setIsFilterFieldsLoaded(true)
    }
  }, [selectedWorkflow?.id])

  const tabStageConfig = useMemo(() => {
    const general = rawWorkflowData?.workflowJson?.settings?.general
    const configuredTabs = Array.isArray(general?.requestTabs)
      ? general.requestTabs
      : []

    const isStageBased =
      general?.isStageBased === 1 ||
      general?.isStageBased === true ||
      configuredTabs.some(
        (t: any) => Array.isArray(t?.nodeIds) && t.nodeIds.length > 0,
      )

    if (!isStageBased) {
      return { isStageBased: false, nodeIds: [] }
    }

    let matchedTab = configuredTabs.find(
      (t: any) =>
        t?.id === activeTab ||
        String(t?.label || '').toLowerCase() === activeTab.toLowerCase(),
    )

    if (!matchedTab && configuredTabs.length > 0) {
      const index =
        activeTab === 'Inbox' || activeTab === 'Invoices'
          ? 0
          : activeTab === 'Sent' || activeTab === 'Exceptions'
            ? 1
            : activeTab === 'Closed' ||
                activeTab === 'Completed' ||
                activeTab === 'Processed'
              ? 2
              : -1
      if (index >= 0 && configuredTabs[index]) {
        matchedTab = configuredTabs[index]
      }
    }

    const nodeIds = Array.isArray(matchedTab?.nodeIds)
      ? matchedTab.nodeIds.map(String).filter(Boolean)
      : []

    return {
      isStageBased: true,
      nodeIds,
    }
  }, [rawWorkflowData, activeTab])

  // --- 2. DATA FETCHING ---
  // Pass 'activeTab' and 'filterClauses' to the hook so it knows which API to call
  const {
    data: inboxResult,
    isFetching,
    isPending,
    refetch,
  } = useInboxData(
    selectedWorkflow,
    page,
    pageSize,
    groupBy,
    viewMode === 'kanban' ? 'Kanban' : activeTab,
    filterClauses,
    filterFields,
    tabStageConfig,
  )

  const activeTabLabel = useMemo(() => {
    const match = requestTabs.find(
      (t) => t.value === activeTab || t.label === activeTab,
    )
    return match?.label || activeTab
  }, [requestTabs, activeTab])

  useEffect(() => {
    if (activeTabLabel) {
      setRequestListTab(activeTabLabel)
    }
  }, [activeTabLabel, setRequestListTab])

  const syncListTabFromItem = (row: InboxItem) => {
    const rawTab = row._listTab || activeTab
    const match = requestTabs.find(
      (t) => t.value === rawTab || t.label === rawTab,
    )
    const label = match?.label || activeTabLabel || rawTab
    setRequestListTab(label)
  }

  const handleRowClick = (
    row: InboxItem,
    tab: string,
    missingFieldIds?: string[],
  ) => {
    syncListTabFromItem(row)
    if (selectedWorkflow?.id) {
      openRequest(row, selectedWorkflow, tab, missingFieldIds)
    }
  }

  // --- 3. HANDLERS ---
  const handleWorkflowSelect = useCallback(
    (opt: Option | null | ((prev: Option | null) => Option | null)) => {
      setWorkflow((prev) => {
        const next = typeof opt === 'function' ? opt(prev) : opt
        if (next?.id) {
          setManuallySelectedWorkflowId(next.id)
        }
        return next
      })
    },
    [],
  )

  const selectWorkflowFromSwitcher = useCallback(
    (opt: Option | null | ((prev: Option | null) => Option | null)) => {
      setShowAllWorkflows(false)
      handleWorkflowSelect(opt)
    },
    [handleWorkflowSelect],
  )

  const refreshRequestListsAfterAction = useCallback(
    () => invalidateRequestLists(queryClient),
    [],
  )

  // A request from All Inbox opens straight away (its own workflow is loaded
  // into the store for it); Back returns to All Inbox and the store's
  // previous workflow is put back.
  const inlineOverview = useInlineRequestOverview({
    // An action (approve, reject, submit…) closed the request: show the
    // All Workflows inbox's fresh data, not its cached list.
    onClosedByAction: refreshRequestListsAfterAction,
    onError: () =>
      showToast({
        message: t`Couldn't open this request. Try again.`,
        variant: 'error',
      }),
  })
  const { open: openInlineOverview } = inlineOverview
  // What My Inbox listed when a request was opened from it: previous and next
  // walk this.
  const [allInboxQueue, setAllInboxQueue] = useState<InboxQueueEntry[]>([])
  const openFromAllWorkflows = useCallback(
    (
      workflowId: string,
      row: Record<string, any>,
      queue: InboxQueueEntry[],
    ) => {
      const instanceId = inboxInstanceId(row)
      if (!workflowId || !instanceId) return
      setAllInboxQueue(queue)
      void openInlineOverview({ instanceId, workflowId: String(workflowId) })
    },
    [openInlineOverview],
  )

  const loadWorkflowList = useCallback(async () => {
    setWorkflowLoadStatus('loading')
    const procurementOption: WorkflowOptionItem = {
      disabled: false,
      id: 'procurement',
      name: 'Procurement',
    }
    const showProcurement = canSeeProcurement()
    // No workflows (or the list failed): Procurement for its users, else the empty state.
    const showFallback = () => {
      if (!showProcurement) {
        setAllWorkflow([])
        setWorkflow(null)
        setSelectedWorkflow(null)
        setWorkflowLoadStatus('empty')
        return
      }
      setAllWorkflow([procurementOption])
      setWorkflow(procurementOption)
      setSelectedWorkflow({
        flowJson: '',
        formJson: '',
        id: 'procurement',
        name: 'Procurement',
        wFormId: '',
      })
      setWorkflowLoadStatus('ready')
    }
    const preferAccountsPayable = requestStore.getState().pendingOpenNewRequest
    try {
      const { data, error } = await workflowsApiV6.getWorkflows()
      if (error) throw new Error(error)

      let publishedOptions = mapPublishedWorkflowListToOptions(data)
      let accountsPayableOption = findAccountsPayableOption(publishedOptions)

      // The workflow created during onboarding can lag the first list response.
      // Keep loading until Accounts Payable is present, then open the upload page.
      if (preferAccountsPayable && !accountsPayableOption) {
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await wait(1000)
          const retry = await workflowsApiV6.getWorkflows()
          if (retry.error || !retry.data) continue
          publishedOptions = mapPublishedWorkflowListToOptions(retry.data)
          accountsPayableOption = findAccountsPayableOption(publishedOptions)
          if (accountsPayableOption) break
        }
      }

      const options = [...publishedOptions]
      if (
        showProcurement &&
        !options.some((opt) => String(opt.id).toLowerCase() === 'procurement')
      ) {
        options.push(procurementOption)
      }

      if (options.length > 0) {
        setAllWorkflow(options)

        // First published workflow is the default for initial load / login,
        // skipping ones that only start from a document in a folder.
        // Procurement is an extra appended option and should never load by default on login.
        const defaultWorkflow =
          publishedOptions.find(
            (option) => !isStartedFromDocument(option.name),
          ) ??
          publishedOptions[0] ??
          options[0]
        const userSelectedId = getManuallySelectedWorkflowId()

        let selectedOpt: Option = defaultWorkflow
        if (preferAccountsPayable && accountsPayableOption) {
          selectedOpt = accountsPayableOption
          // Remembered, so closing a request comes back here.
          setManuallySelectedWorkflowId(accountsPayableOption.id)
        } else if (userSelectedId) {
          const match = options.find(
            (opt) => String(opt.id) === String(userSelectedId),
          )
          if (match) {
            selectedOpt = match
          }
        }

        setWorkflow(selectedOpt)
      } else {
        showFallback()
      }
      setIsLoading(false)
    } catch {
      showFallback()
      setIsLoading(false)
    }
  }, [])

  const [stageTabCounts, setStageTabCounts] = useState<Record<string, number>>(
    {},
  )
  const [totalStageCount, setTotalStageCount] = useState<number | null>(null)

  const applyInstanceCount = useCallback((raw?: any) => {
    const data =
      raw && typeof raw === 'object' && raw.inboxCount == null && raw.data
        ? raw.data
        : raw
    const listTotals = listTotalsRef.current
    setMetaData({
      completedCount: String(listTotals.closed ?? data?.completedCount ?? 0),
      inboxCount: String(listTotals.inbox ?? data?.inboxCount ?? 0),
      sentCount: String(listTotals.sent ?? data?.sentCount ?? 0),
    })
  }, [])

  const fetchStageCounts = useCallback(
    async (workflowId: string, wfDetailOverride?: any) => {
      const wfDetail = wfDetailOverride || rawWorkflowData
      const general = wfDetail?.workflowJson?.settings?.general
      const configuredTabs = Array.isArray(general?.requestTabs)
        ? general.requestTabs
        : []

      const isStageBased =
        general?.isStageBased === 1 ||
        general?.isStageBased === true ||
        configuredTabs.some(
          (t: any) => Array.isArray(t?.nodeIds) && t.nodeIds.length > 0,
        )

      if (!isStageBased || configuredTabs.length === 0) {
        setStageTabCounts({})
        setTotalStageCount(null)
        return
      }

      const allActivityIds: string[] = []
      configuredTabs.forEach((t: any) => {
        if (Array.isArray(t?.nodeIds)) {
          t.nodeIds.forEach((id: any) => {
            const strId = String(id).trim()
            if (strId && !allActivityIds.includes(strId)) {
              allActivityIds.push(strId)
            }
          })
        }
      })

      if (allActivityIds.length === 0) {
        setStageTabCounts({})
        setTotalStageCount(0)
        return
      }

      try {
        const countRes = await workflowsApiV6.getWorkflowsByActivityCounts(
          workflowId,
          allActivityIds,
        )
        if (countRes.data) {
          const itemsMap: Record<string, number> = {}
          ;(countRes.data.items || []).forEach((item) => {
            itemsMap[item.activityId] = item.count || 0
          })

          const bucketKeys = isAccountsPayable
            ? ['Inbox', 'Exceptions', 'Processed']
            : ['Inbox', 'Sent', 'Closed']

          const newCounts: Record<string, number> = {}
          configuredTabs.forEach((tabConfig: any, index: number) => {
            const nodeIds = Array.isArray(tabConfig?.nodeIds)
              ? tabConfig.nodeIds.map(String).filter(Boolean)
              : []
            const sum = nodeIds.reduce(
              (acc: number, id: string) => acc + (itemsMap[id] || 0),
              0,
            )

            if (tabConfig?.id) newCounts[tabConfig.id] = sum
            if (tabConfig?.label) newCounts[tabConfig.label] = sum

            if (index < bucketKeys.length) {
              newCounts[bucketKeys[index]] = sum
            }
          })

          setStageTabCounts(newCounts)
          setTotalStageCount(countRes.data.fullCount ?? 0)
        }
      } catch (err) {
        console.error('Error fetching stage activity counts', err)
      }
    },
    [rawWorkflowData, isAccountsPayable],
  )

  // While counts reload, the header keeps showing the previous ones.
  const [isRefreshingCounts, setIsRefreshingCounts] = useState(false)
  // Workflow whose counts were last requested; a late reply for another one is dropped.
  const countsWorkflowIdRef = useRef<string | null>(null)
  const refreshInstanceCounts = useCallback(
    async (workflowId: string, wfDetailOverride?: any) => {
      setIsRefreshingCounts(true)
      try {
        const countRes = await workflowsApiV6.getInstanceCount(workflowId)
        if (countRes?.data) applyInstanceCount(countRes.data)
        await fetchStageCounts(workflowId, wfDetailOverride)
      } finally {
        setIsRefreshingCounts(false)
      }
    },
    [applyInstanceCount, fetchStageCounts],
  )

  const loadSelectedWorkflow = useCallback(
    async (workflowId: string, workflowName?: string) => {
      setWorkflowLoadStatus('loading')
      countsWorkflowIdRef.current = workflowId
      if (String(workflowId).toLowerCase() === 'procurement') {
        setIsRefreshingCounts(false)
        setSelectedWorkflow({
          flowJson: '',
          formJson: '',
          id: 'procurement',
          name: 'Procurement',
          wFormId: '',
        })
        setMetaData({
          completedCount: '0',
          inboxCount: '0',
          sentCount: '0',
        })
        setWorkflowLoadStatus('ready')
        setIsLoading(false)
        return
      }
      // Tab counts load alongside but must not hold up the list: on a workflow
      // with a large Completed mailbox the counts take far longer than the
      // Inbox/Sent page itself, and the list only starts once the workflow is set.
      setIsRefreshingCounts(true)
      void workflowsApiV6
        .getInstanceCount(workflowId)
        .then((countRes) => {
          if (countsWorkflowIdRef.current !== workflowId) return
          if (countRes?.data) {
            applyInstanceCount(countRes.data)
          } else {
            setMetaData({
              completedCount: '0',
              inboxCount: '0',
              sentCount: '0',
            })
          }
        })
        .finally(() => {
          if (countsWorkflowIdRef.current === workflowId) {
            setIsRefreshingCounts(false)
          }
        })
      try {
        const loaded = await loadOverviewWorkflow(workflowId, workflowName)

        // After a reload the default workflow can finish loading while a
        // request from another workflow is open; keep that request's copy.
        const openWorkflowId = requestStore.getState().selectedItem?.workflowId
        if (!openWorkflowId || String(openWorkflowId) === String(workflowId)) {
          setRawWorflow(loaded.rawWorkflow)
        }
        void fetchStageCounts(workflowId, loaded.rawWorkflow)
        setSelectedWorkflow(loaded.selectedWorkflow)
        setWorkflowLoadStatus('ready')
      } catch (err) {
        console.error('Failed to load selected workflow', err)
        setSelectedWorkflow(null)
        setWorkflowLoadStatus('empty')
      } finally {
        setIsLoading(false)
      }
    },
    [applyInstanceCount, setRawWorflow],
  )

  // Initial Load
  useEffect(() => {
    setIsLoading(true)
    loadWorkflowList()
  }, [loadWorkflowList])

  // Notification deep-link: switch to the target workflow once the list is loaded
  useEffect(() => {
    if (!pendingDeepLink || !allWorkflow) return
    console.log('📌 [RequestsPage Step 6: Workflow Matching Effect]', {
      availableWorkflows: allWorkflow.map((w) => ({ id: w.id, name: w.name })),
      currentWorkflowId: workflow?.id,
      pendingDeepLinkWorkflowId: pendingDeepLink.workflowId,
    })

    const match = allWorkflow.find(
      (opt) => String(opt.id) === String(pendingDeepLink.workflowId),
    )
    if (match) {
      console.log('📌 [RequestsPage Step 6.1: Found Matching Workflow]', match)
      if (String(match.id) !== String(workflow?.id)) {
        handleWorkflowSelect(match)
      }
    } else {
      console.warn(
        '⚠️ [RequestsPage Step 6.2: Workflow ID not found in user workflows list!]',
        pendingDeepLink.workflowId,
      )
    }
  }, [pendingDeepLink, allWorkflow, workflow])

  // Notification deep-link: once the target workflow's data is ready, fetch and open the row
  useEffect(() => {
    if (!pendingDeepLink || !selectedWorkflow) return

    // Prevent redundant reloading if the clicked ticket is ALREADY open in overview
    const currentInstId =
      selectedItem?.workflowInstanceId ||
      selectedItem?.processId ||
      selectedItem?.id
    const currentTxId = selectedItem?.transactionId

    const targetInstId = pendingDeepLink.processId
    const targetTxId = pendingDeepLink.transactionId

    const isAlreadyOpen =
      !!selectedItem &&
      ((currentInstId &&
        targetInstId &&
        String(currentInstId).toLowerCase() ===
          String(targetInstId).toLowerCase()) ||
        (currentTxId &&
          targetTxId &&
          String(currentTxId).toLowerCase() ===
            String(targetTxId).toLowerCase()))

    if (isAlreadyOpen) {
      console.log(
        'ℹ️ [RequestsPage] Ticket is ALREADY currently open in overview. Skipping redundant reload.',
      )
      clearPendingDeepLink()
      return
    }

    console.log('📌 [RequestsPage Step 7: Ticket Retrieval Effect Triggered]', {
      pendingDeepLink,
      selectedWorkflowId: selectedWorkflow.id,
      selectedWorkflowName: selectedWorkflow.name,
    })

    if (String(selectedWorkflow.id) !== String(pendingDeepLink.workflowId)) {
      console.log(
        '📌 [RequestsPage Step 7.1: Waiting for selectedWorkflow.id to equal pendingDeepLink.workflowId]',
        {
          pendingDeepLinkWorkflowId: pendingDeepLink.workflowId,
          selectedWorkflowId: selectedWorkflow.id,
        },
      )
      return
    }

    let cancelled = false
    ;(async () => {
      let row: any = null
      const wfId = String(pendingDeepLink.workflowId)
      const instId = pendingDeepLink.processId
      const txId = pendingDeepLink.transactionId

      console.log(
        '📌 [RequestsPage Step 8: Fetching single ticket instance from V6 API]',
        { instId, txId, wfId },
      )

      // 1-2. V6 inbox/sent/completed by instanceId, then getProcess rowInfo
      row = await findRequestRow(wfId, instId, txId)
      if (row) {
        console.log('📌 [RequestsPage Step 8.2: Found Ticket]', row)
      }

      // 3. Fallback: search currently loaded inboxResult items
      if (!row && inboxResult?.data) {
        console.log('📌 [RequestsPage Step 8.5: Searching inboxResult items]')
        const allItems = inboxResult.data.flatMap(
          (group: any) => group.items || [],
        )
        row = allItems.find(
          (item: any) =>
            String(item.processId || item.workflowInstanceId || item.id) ===
              String(instId) ||
            (txId && String(item.transactionId) === String(txId)),
        )
        if (row) {
          console.log(
            '📌 [RequestsPage Step 8.6: Found Ticket in inboxResult]',
            row,
          )
        }
      }

      // Transform row to full InboxItem format if needed
      let transformedRow = row
      if (row && !row._actions) {
        console.log(
          '📌 [RequestsPage Step 9: Transforming raw process item via transformProcess...]',
        )
        transformedRow = transformProcess(
          row,
          'Inbox',
          0,
          'Inbox',
          selectedWorkflow,
        )
      }

      if (cancelled) return

      if (transformedRow) {
        console.log(
          '🚀 [RequestsPage Step 10: Calling openRequest to open detail drawer!]',
          {
            selectedWorkflow,
            tab: pendingDeepLink.tab ?? 'Details',
            transformedRow,
          },
        )
        closeRequest()
        // Tag the request with the list it is really in, not the open tab.
        const tabs = requestTabsRef.current
        // The third tab is the finished list (Completed, or Processed for AP).
        if (row.mailbox === 'completed')
          setRequestListTab(tabs[2]?.label || 'Closed')
        else if (row.mailbox === 'sent')
          setRequestListTab(requestTabLabel(tabs, 'Sent'))
        openRequest(
          transformedRow,
          selectedWorkflow,
          pendingDeepLink.tab ?? 'Details',
        )
      } else {
        console.error(
          '❌ [RequestsPage Error: Could not locate ticket item for instanceId]',
          instId,
        )
        showToast({
          message: t`Couldn't open this request. It may have been removed or you may not have access.`,
          variant: 'error',
        })
      }

      if (!cancelled) {
        console.log('📌 [RequestsPage Step 11: Clearing pendingDeepLink]')
        clearPendingDeepLink()
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    pendingDeepLink,
    selectedWorkflow,
    selectedItem,
    inboxResult,
    openRequest,
    closeRequest,
    clearPendingDeepLink,
    navigate,
  ])

  const lastLoadedWorkflowIdRef = useRef<string | number | null>(null)

  // Workflow Change Listener
  useEffect(() => {
    const wfId = workflow?.id
    if (!wfId) return

    const isNew = String(wfId) !== String(lastLoadedWorkflowIdRef.current)

    if (isNew || reloadMeta) {
      lastLoadedWorkflowIdRef.current = wfId
      if (isNew) {
        listTotalsRef.current = { closed: null, inbox: null, sent: null }
        exceptionsCountRef.current = null
        requestStore.getState().clearQuickFilters()
      }
      loadSelectedWorkflow(String(wfId), workflow.name)
      if (reloadMeta) {
        stopRefresh()
        refetch()
      }
    }
  }, [workflow, reloadMeta, loadSelectedWorkflow, stopRefresh, refetch])
  useEffect(() => {
    // No longer need to manually clear local state
  }, [isClosed])

  // New filter criteria start from page 1; the same criteria (e.g. the
  // filter schema reloading) keep the current page.
  const handleFilterClausesChange = useCallback(
    (clauses: V6SearchFilterClause[]) => {
      setFilterClauses((prev) => {
        if (JSON.stringify(prev) === JSON.stringify(clauses)) return prev
        setPage(1)
        return clauses
      })
    },
    [],
  )

  const handleTabChange = (tab: string) => {
    setActiveTab(tab)
    setRequestListTab(requestTabLabel(requestTabs, tab)) // Sync to store
    requestStore.getState().clearQuickFilters()
    setPage(1)

    const workflowId = selectedWorkflow?.id || workflow?.id
    if (workflowId) {
      void refreshInstanceCounts(String(workflowId))
    }
  }

  // If the configured tab list changes (workflow switch, or its Request
  // Views setting changed) while a tab that's no longer in the list is
  // active, fall back to the first configured tab.
  useEffect(() => {
    const validValues = requestTabs.map((tab) => tab.value)
    if (validValues.length && !validValues.includes(activeTab)) {
      handleTabChange(validValues[0])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestTabs])

  // Keep Inbox / Sent / Completed badges in sync with the list that just
  // loaded. instance-count is fetched on workflow load and tab change, but
  // the active tab's total from the list API is what the user is looking at.
  useEffect(() => {
    if (isFetching || inboxResult?.totalItems == null) return

    const value = String(inboxResult.totalItems)
    if (activeTab === 'Inbox')
      listTotalsRef.current.inbox = inboxResult.totalItems
    if (activeTab === 'Sent')
      listTotalsRef.current.sent = inboxResult.totalItems
    if (activeTab === 'Closed') {
      listTotalsRef.current.closed = inboxResult.totalItems
    }
    setMetaData((prev) => {
      const current = {
        completedCount: prev?.completedCount ?? '0',
        inboxCount: prev?.inboxCount ?? '0',
        sentCount: prev?.sentCount ?? '0',
      }
      if (activeTab === 'Inbox' && current.inboxCount !== value) {
        return { ...current, inboxCount: value }
      }
      if (activeTab === 'Sent' && current.sentCount !== value) {
        return { ...current, sentCount: value }
      }
      if (activeTab === 'Closed' && current.completedCount !== value) {
        return { ...current, completedCount: value }
      }
      return prev ?? current
    })
  }, [activeTab, inboxResult?.totalItems, isFetching])

  // Only the Invoices and Exceptions lists hold the exception invoices, so only
  // they update the remembered count; other tabs would report 0.
  useEffect(() => {
    if (isFetching || inboxResult?.exceptionsCount == null) return
    if (activeTab === 'Inbox' || activeTab === 'Exceptions') {
      exceptionsCountRef.current = inboxResult.exceptionsCount
    }
  }, [activeTab, inboxResult?.exceptionsCount, isFetching])

  useEffect(() => {
    setupStore.getState().setIsActivatingAutomation(false)
  }, [])

  // Open the AP invoice upload only after the Accounts Payable workflow
  // from the list has finished loading. Opening earlier renders the generic
  // request sheet against an empty workflow ("no form configured").
  useEffect(() => {
    if (!pendingOpenNewRequest) return

    const loadedWorkflowId = rawWorkflowData?.id
    const selectedWorkflowId = workflow?.id
    const accountsPayableReady =
      workflowLoadStatus === 'ready' &&
      isAccountsPayable &&
      !!selectedWorkflowId &&
      !!loadedWorkflowId &&
      String(loadedWorkflowId) === String(selectedWorkflowId)

    if (!accountsPayableReady) {
      if (requestStore.getState().newRequest) {
        requestStore.getState().closeNewRequest()
      }
      return
    }

    openNewRequest('request')
    setPendingOpenNewRequest(false)
  }, [
    pendingOpenNewRequest,
    workflowLoadStatus,
    isAccountsPayable,
    rawWorkflowData,
    workflow?.id,
    openNewRequest,
    setPendingOpenNewRequest,
  ])

  const user = useAuthUserStore((s) => s.user)
  const session = useAuthUserStore((s) => s.session)

  // Who can start a request here follows the Start step (see newRequestAccess).
  const startAccess = useMemo(() => {
    if (!selectedWorkflow) return 'new'
    const startBlock = extractBlocks(selectedWorkflow).find(
      (b: any) => String(b.type || '').toUpperCase() === 'START',
    )
    return getNewRequestAccess(
      startBlock?.settings,
      session?.id ||
        (session as any)?.userId ||
        (typeof user?.id === 'string' ? user.id : null),
    )
  }, [selectedWorkflow, session, user])

  const isPortalOnlyWorkflow = startAccess === 'portal'

  const mayConnectMailbox = useMemo(() => {
    if (!selectedWorkflow) return false
    const startBlock = extractBlocks(selectedWorkflow).find(
      (b: any) => String(b.type || '').toUpperCase() === 'START',
    )
    return canConnectMailbox(
      startBlock?.settings,
      session?.id ||
        (session as any)?.userId ||
        (typeof user?.id === 'string' ? user.id : null),
    )
  }, [selectedWorkflow, session, user])

  useEffect(() => {
    if (!pendingNewWorkflowId || showAllWorkflows) return
    if (
      workflowLoadStatus !== 'ready' ||
      String(selectedWorkflow?.id) !== pendingNewWorkflowId
    ) {
      return
    }
    setPendingNewWorkflowId(null)
    // Portal-only workflows are started from the portal: stay on the list.
    if (isPortalOnlyWorkflow) {
      showToast({
        message: t`This workflow is open to portal users only. Start new requests from the portal.`,
        variant: 'warning',
      })
      return
    }
    openNewRequest('request')
  }, [
    isPortalOnlyWorkflow,
    openNewRequest,
    pendingNewWorkflowId,
    selectedWorkflow?.id,
    showAllWorkflows,
    workflowLoadStatus,
  ])

  // --- 4. NAVIGATION & FLATTENING ---

  const flatRows = useMemo(
    () => flattenRows(inboxResult?.data || []),
    [inboxResult?.data],
  )

  // Same request keeps the same key when ids arrive later (e.g. processId
  // after the agent finishes), so the open request is not remounted.
  const selectedRequestKey = useStableRequestKey([
    selectedItem?.processId,
    selectedItem?.id,
    selectedItem?.transactionId,
  ])

  const selectedIndex = useMemo(() => {
    if (!selectedItem) return -1
    const selId =
      selectedItem?.processId || selectedItem?.transactionId || selectedItem?.id
    return flatRows.findIndex((r: any) => {
      const rId = r?.processId || r?.transactionId || r?.id
      return String(selId) === String(rId)
    })
  }, [flatRows, selectedItem])

  const allInbox = queueNeighbours(
    allInboxQueue,
    selectedItem ? inboxInstanceId(selectedItem) : '',
  )
  const hasPrev = showAllWorkflows ? Boolean(allInbox.prev) : selectedIndex > 0
  const hasNext = showAllWorkflows
    ? Boolean(allInbox.next)
    : selectedIndex >= 0 && selectedIndex < flatRows.length - 1

  const onPrev = () => {
    if (showAllWorkflows) {
      if (allInbox.prev) void openInlineOverview(allInbox.prev)
    } else if (hasPrev) {
      const prevItem = flatRows[selectedIndex - 1]
      if (selectedWorkflow) {
        syncListTabFromItem(prevItem)
        openRequest(prevItem, selectedWorkflow, activeTab)
      }
    }
  }

  const onNext = () => {
    if (showAllWorkflows) {
      if (allInbox.next) void openInlineOverview(allInbox.next)
    } else if (hasNext) {
      const nextItem = flatRows[selectedIndex + 1]
      if (selectedWorkflow) {
        syncListTabFromItem(nextItem)
        openRequest(nextItem, selectedWorkflow, activeTab)
      }
    }
  }

  // Stable handlers for the open request (see the memoised Request): they
  // always call the latest onPrev / onNext.
  const onPrevRef = useRef(onPrev)
  onPrevRef.current = onPrev
  const onNextRef = useRef(onNext)
  onNextRef.current = onNext
  const stableOnPrev = useCallback(() => onPrevRef.current(), [])
  const stableOnNext = useCallback(() => onNextRef.current(), [])

  const currentUserId = useMemo(() => {
    return String(
      session?.id ||
        (session as any)?.userId ||
        (typeof user?.id === 'string' ? user.id : '') ||
        '',
    )
      .toLowerCase()
      .trim()
  }, [session, user?.id])

  const currentUserEmail = useMemo(() => {
    return (session?.email || user?.email || (user as any)?.Email || '')
      .toLowerCase()
      .trim()
  }, [session?.email, user?.email, (user as any)?.Email])

  const isGuestShare = useIsGuestShare()
  const viewOnly = useIsViewOnly()

  const canCreateNewRequest = useMemo(() => {
    // Someone who opened a request shared with them only sees that request.
    if (isGuestShare) return false
    if (
      workflow?.id === 'procurement' ||
      selectedWorkflow?.id === 'procurement'
    )
      return false
    if (isStartedFromDocument(selectedWorkflow?.name || workflow?.name))
      return false

    return startAccess === 'new'
  }, [
    isGuestShare,
    selectedWorkflow,
    startAccess,
    workflow?.id,
    workflow?.name,
  ])

  // Workflows that can be started from a watched mailbox: the RFQ Process and
  // the Quote Request Process (matched by name, like the RFQ one always was).
  const isEmailWatchWorkflow = useMemo(() => {
    const currentWfId = String(
      workflow?.id || selectedWorkflow?.id || rawWorkflowData?.id || '',
    ).toLowerCase()
    const currentWfName = String(
      workflow?.name ||
        (workflow as any)?.label ||
        selectedWorkflow?.name ||
        rawWorkflowData?.name ||
        rawWorkflowData?.workflowJson?.name ||
        rawWorkflowData?.workflowJson?.settings?.general?.name ||
        '',
    ).toLowerCase()

    return (
      currentWfId === WATCHFOX_CONFIG.workflowId.toLowerCase() ||
      currentWfName.includes('rfq') ||
      currentWfName.includes('quote request')
    )
  }, [
    workflow?.id,
    workflow?.name,
    (workflow as any)?.label,
    selectedWorkflow?.id,
    selectedWorkflow?.name,
    rawWorkflowData,
  ])

  const canShowWatchEmail = Boolean(isEmailWatchWorkflow && canCreateNewRequest)

  const [isConnectingWatchEmail, setIsConnectingWatchEmailState] =
    useState<boolean>(() => {
      if (typeof window === 'undefined') return false
      return sessionStorage.getItem('v6_watchfox_connecting') === 'true'
    })

  const setIsConnectingWatchEmail = useCallback((connecting: boolean) => {
    setIsConnectingWatchEmailState(connecting)
    if (typeof window === 'undefined') return
    if (connecting) {
      sessionStorage.setItem('v6_watchfox_connecting', 'true')
    } else {
      sessionStorage.removeItem('v6_watchfox_connecting')
    }
  }, [])

  const [connectedWatchEmail, setConnectedWatchEmail] = useState<string | null>(
    () => getStoredConnectionForUser(currentUserId, currentUserEmail),
  )

  // Sync state whenever logged-in user changes (switching users / logging in)
  useEffect(() => {
    const userStored = getStoredConnectionForUser(
      currentUserId,
      currentUserEmail,
    )
    setConnectedWatchEmail(userStored)
  }, [currentUserId, currentUserEmail])

  // On mount or workflow change: if watch email can be shown, verify server connection for this user
  useEffect(() => {
    if (!canShowWatchEmail) return
    const userStored = getStoredConnectionForUser(
      currentUserId,
      currentUserEmail,
    )
    if (userStored) {
      setConnectedWatchEmail(userStored)
      return
    }

    // Only look up mailboxes if THIS user initiated or has a connection record
    const userInfo = getStoredConnectionInfoForUser(
      currentUserId,
      currentUserEmail,
    )
    if (!userInfo) {
      // Different user who hasn't connected - show connect button
      setConnectedWatchEmail(null)
      return
    }

    let cancelled = false
    getMailboxes()
      .then((res) => {
        if (cancelled) return
        const list = res.payload || []
        const currentWfId = String(
          workflow?.id || selectedWorkflow?.id || WATCHFOX_CONFIG.workflowId,
        ).toLowerCase()

        // Match mailbox for this user's connection
        const match = list.find((m: any) => {
          if (!m.externalAccountEmail) return false

          if (
            userInfo.connectionId &&
            (m.connectorId === userInfo.connectionId ||
              m.id === userInfo.connectionId)
          ) {
            return true
          }
          if (
            userInfo.watchId &&
            (m.id === userInfo.watchId || m.connectorId === userInfo.watchId)
          ) {
            return true
          }
          return false
        })

        const validEmail = match?.externalAccountEmail
          ? match.externalAccountEmail
          : ''
        const displayIdentifier = validEmail || userInfo.connectionId || ''

        if (displayIdentifier) {
          saveStoredConnectionForUser(
            validEmail,
            currentUserId,
            currentUserEmail,
            userInfo.connectionId || match?.connectorId || match?.id,
            userInfo.watchId || match?.id,
          )
          setConnectedWatchEmail(displayIdentifier)
        } else {
          setConnectedWatchEmail(null)
        }
      })
      .catch(() => {
        // ignore
      })
    return () => {
      cancelled = true
    }
  }, [
    canShowWatchEmail,
    currentUserEmail,
    currentUserId,
    workflow?.id,
    selectedWorkflow?.id,
  ])

  const lastToastedConnectedEmailRef = useRef<string | null>(null)
  const connectingWindowRef = useRef<Window | null>(null)

  const handleCancelConnectWatchEmail = useCallback(() => {
    setIsConnectingWatchEmail(false)
    if (connectingWindowRef.current && !connectingWindowRef.current.closed) {
      try {
        connectingWindowRef.current.close()
      } catch {
        // ignore
      }
    }
    connectingWindowRef.current = null
  }, [setIsConnectingWatchEmail])

  const handleConnectWatchEmail = useCallback(async () => {
    if (isConnectingWatchEmail) return
    setIsConnectingWatchEmail(true)
    lastToastedConnectedEmailRef.current = null
    // Pre-open tab synchronously on user action to prevent browser popup blockers
    const newWindow =
      typeof window !== 'undefined'
        ? window.open('about:blank', '_blank')
        : null
    connectingWindowRef.current = newWindow
    try {
      const targetWfId = String(
        workflow?.id || selectedWorkflow?.id || WATCHFOX_CONFIG.workflowId,
      )
      const data = await connectWatchFox({ workflowId: targetWfId })
      const targetUrl = data?.url || (data as any)?.data?.url
      if (targetUrl) {
        if (newWindow) {
          newWindow.location.href = targetUrl
        } else {
          connectingWindowRef.current = window.open(targetUrl, '_blank')
        }
        // Keep isConnectingWatchEmail as true until connection succeeds or cancelled!
      } else {
        if (newWindow) newWindow.close()
        connectingWindowRef.current = null
        showToast({
          message: t`Failed to obtain sign-in URL from server.`,
          variant: 'error',
        })
        setIsConnectingWatchEmail(false)
      }
    } catch (err: any) {
      if (newWindow) newWindow.close()
      connectingWindowRef.current = null
      console.error('[WatchFox] Connect error:', err)
      const errorMsg =
        err?.response?.data?.message ||
        err?.response?.data?.error ||
        err?.message ||
        t`Failed to connect watch email.`
      showToast({
        message: String(errorMsg),
        variant: 'error',
      })
      setIsConnectingWatchEmail(false)
    }
  }, [
    isConnectingWatchEmail,
    selectedWorkflow?.id,
    setIsConnectingWatchEmail,
    t,
    workflow?.id,
  ])

  const [watchFoxSuccessState, setWatchFoxSuccessState] = useState<{
    connectionId: string
    email: string
    isSuccess: boolean
    watchId: string
  } | null>(() => {
    if (typeof window === 'undefined') return null
    try {
      const params = new URLSearchParams(window.location.search)
      if (params.get('status') === 'connected') {
        const initialEmail =
          params.get('email') ||
          params.get('accountEmail') ||
          params.get('mailboxEmail') ||
          params.get('account') ||
          params.get('user') ||
          ''
        return {
          connectionId: params.get('connectionId') || '',
          email: initialEmail,
          isSuccess: true,
          watchId: params.get('watchId') || '',
        }
      }
    } catch {
      // ignore
    }
    return null
  })

  // Handle WatchFox post-sign-in redirect (?status=connected / ?status=error)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const status = params.get('status')
    if (!status) return

    if (status === 'connected') {
      const connectionId = params.get('connectionId') || ''
      const watchId = params.get('watchId') || ''
      const targetWorkflowId =
        params.get('workflowId') || WATCHFOX_CONFIG.workflowId
      const initialEmail =
        params.get('email') ||
        params.get('accountEmail') ||
        params.get('mailboxEmail') ||
        params.get('account') ||
        params.get('user') ||
        ''

      let cancelled = false
      const applyConnectedState = async () => {
        let accountEmail =
          initialEmail && initialEmail.includes('@') ? initialEmail.trim() : ''

        // If redirect URL did not contain the email, look up the mailbox from the backend
        if (!accountEmail) {
          // Attempt lookup with retries in case webhook registration is asynchronous
          for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt > 0) {
              await new Promise((resolve) => setTimeout(resolve, 800))
            }
            if (cancelled) return
            try {
              const res = await getMailboxes()
              const list = res.payload || []
              const match = list.find((m: any) => {
                if (!m.externalAccountEmail) return false

                if (
                  connectionId &&
                  (m.connectorId === connectionId || m.id === connectionId)
                ) {
                  return true
                }
                if (
                  watchId &&
                  (m.id === watchId || m.connectorId === watchId)
                ) {
                  return true
                }
                return false
              })
              if (match?.externalAccountEmail) {
                accountEmail = match.externalAccountEmail.trim()
                break
              }
            } catch (err) {
              console.warn('[WatchFox] Mailbox lookup error:', err)
            }
          }
        }

        if (cancelled) return

        const validEmail =
          accountEmail && accountEmail.includes('@') ? accountEmail.trim() : ''

        const displayIdentifier = validEmail || connectionId || ''

        if (displayIdentifier) {
          saveStoredConnectionForUser(
            validEmail,
            currentUserId,
            currentUserEmail,
            connectionId,
            watchId,
          )

          setConnectedWatchEmail(displayIdentifier)
          setWatchFoxSuccessState({
            connectionId,
            email: validEmail,
            isSuccess: true,
            watchId,
          })
        }

        // 1. BroadcastChannel for cross-tab sync even if opener was severed
        try {
          const bc = new BroadcastChannel('ezofis_watchfox_channel')
          bc.postMessage({
            accountEmail: displayIdentifier,
            connectionId,
            type: 'WATCHFOX_CONNECTED',
            userEmail: currentUserEmail,
            userId: currentUserId,
            watchId,
          })
          setTimeout(() => {
            try {
              bc.close()
            } catch {
              // ignore
            }
          }, 500)
        } catch {
          // ignore
        }

        // 2. Opener window postMessage
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(
              {
                accountEmail: displayIdentifier,
                connectionId,
                status: 'connected',
                type: 'WATCHFOX_CONNECTED',
                userEmail: currentUserEmail,
                userId: currentUserId,
                watchId,
              },
              '*',
            )
          }
        } catch {
          // ignore
        }

        console.info('[WatchFox] Mailbox connected successfully:', {
          accountEmail,
          connectionId,
          watchId,
        })
      }

      void applyConnectedState()
      return () => {
        cancelled = true
      }
    } else if (status === 'error') {
      const errorMsg =
        params.get('error') ||
        params.get('message') ||
        t`Sign-in or watch creation failed.`
      showToast({
        message: String(errorMsg),
        variant: 'error',
      })
      console.error('[WatchFox] Connection error:', errorMsg)

      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(
            {
              error: errorMsg,
              status: 'error',
              type: 'WATCHFOX_ERROR',
            },
            '*',
          )
        }
      } catch {
        // ignore
      }
    }

    // Clean up query parameters from browser address bar
    const cleanUrl = new URL(window.location.href)
    cleanUrl.searchParams.delete('status')
    cleanUrl.searchParams.delete('connectionId')
    cleanUrl.searchParams.delete('watchId')
    cleanUrl.searchParams.delete('tenantId')
    cleanUrl.searchParams.delete('workflowId')
    cleanUrl.searchParams.delete('email')
    cleanUrl.searchParams.delete('accountEmail')
    cleanUrl.searchParams.delete('mailboxEmail')
    cleanUrl.searchParams.delete('account')
    cleanUrl.searchParams.delete('error')
    cleanUrl.searchParams.delete('message')
    window.history.replaceState(
      {},
      '',
      cleanUrl.pathname + (cleanUrl.search ? cleanUrl.search : ''),
    )
  }, [currentUserEmail, currentUserId, t])

  // Multi-channel cross-tab sync: listen for connection events across all channels
  useEffect(() => {
    if (typeof window === 'undefined') return

    const updateEmail = (email: string) => {
      if (!email) return
      setIsConnectingWatchEmail(false)
      connectingWindowRef.current = null
      setConnectedWatchEmail(email)
      if (lastToastedConnectedEmailRef.current !== email) {
        lastToastedConnectedEmailRef.current = email
        showToast({
          message: t`Connected successfully`,
          variant: 'success',
        })
      }
    }

    // Channel 1: BroadcastChannel
    let bc: BroadcastChannel | null = null
    try {
      bc = new BroadcastChannel('ezofis_watchfox_channel')
      bc.onmessage = (event) => {
        if (
          event.data?.type === 'WATCHFOX_CONNECTED' &&
          event.data.accountEmail
        ) {
          const msgUserId = String(event.data.userId || '')
            .toLowerCase()
            .trim()
          const msgUserEmail = String(event.data.userEmail || '')
            .toLowerCase()
            .trim()
          if (msgUserId && currentUserId && msgUserId !== currentUserId) return
          if (
            msgUserEmail &&
            currentUserEmail &&
            msgUserEmail !== currentUserEmail
          )
            return

          saveStoredConnectionForUser(
            event.data.accountEmail,
            currentUserId,
            currentUserEmail,
            event.data.connectionId,
            event.data.watchId,
          )
          updateEmail(event.data.accountEmail)
        }
      }
    } catch {
      // BroadcastChannel not available in environment
    }

    // Channel 2: window.postMessage (from popup opener)
    const handleMessage = (event: MessageEvent) => {
      if (
        event.data?.type === 'WATCHFOX_CONNECTED' &&
        event.data.accountEmail
      ) {
        const msgUserId = String(event.data.userId || '')
          .toLowerCase()
          .trim()
        const msgUserEmail = String(event.data.userEmail || '')
          .toLowerCase()
          .trim()
        if (msgUserId && currentUserId && msgUserId !== currentUserId) return
        if (
          msgUserEmail &&
          currentUserEmail &&
          msgUserEmail !== currentUserEmail
        )
          return

        const accountEmail = String(event.data.accountEmail).trim()
        if (!accountEmail) return

        saveStoredConnectionForUser(
          accountEmail,
          currentUserId,
          currentUserEmail,
          event.data.connectionId,
          event.data.watchId,
        )
        updateEmail(accountEmail)
      } else if (event.data?.type === 'WATCHFOX_ERROR') {
        setIsConnectingWatchEmail(false)
        connectingWindowRef.current = null
      }
    }

    // Channel 3: localStorage storage event
    const handleStorage = (event: StorageEvent) => {
      if (
        event.key === 'v6_watchfox_user_connections' ||
        event.key === 'v6_watchfox_connection_info' ||
        (currentUserId &&
          event.key === `v6_watchfox_connected_email_${currentUserId}`) ||
        (currentUserEmail &&
          event.key === `v6_watchfox_connected_email_${currentUserEmail}`)
      ) {
        const stored = getStoredConnectionForUser(
          currentUserId,
          currentUserEmail,
        )
        if (stored) {
          updateEmail(stored)
        } else {
          setConnectedWatchEmail(null)
        }
      }
    }

    // Channel 4: window focus & tab visibility change
    const handleFocus = () => {
      const stored = getStoredConnectionForUser(currentUserId, currentUserEmail)
      if (stored) {
        setIsConnectingWatchEmail(false)
        connectingWindowRef.current = null
        setConnectedWatchEmail(stored)
      }
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleFocus()
      }
    }

    window.addEventListener('message', handleMessage)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      try {
        bc?.close()
      } catch {
        // ignore
      }
      window.removeEventListener('message', handleMessage)
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [connectedWatchEmail, currentUserEmail, currentUserId, t])

  const headerActionButtons = useMemo(() => {
    const buttons = []

    // Only show "Connect Email Watch" button for the RFQ / Quote Request workflows, if the user has access to New, and not yet connected
    if (canShowWatchEmail && !connectedWatchEmail) {
      if (isConnectingWatchEmail) {
        buttons.push({
          color: 'primary',
          disabled: true,
          icon: 'tabler:mail',
          id: 'connect-email-watch',
          label: t`Connecting...`,
          loading: true,
          variant: 'outline',
          onClick: () => {},
        })
        buttons.push({
          color: 'gray',
          disabled: false,
          icon: 'tabler:x',
          id: 'cancel-connect-email-watch',
          label: t`Cancel`,
          variant: 'outline',
          onClick: handleCancelConnectWatchEmail,
        })
      } else {
        buttons.push({
          color: 'primary',
          disabled: viewOnly,
          icon: 'tabler:mail',
          id: 'connect-email-watch',
          label: t`Connect Email Watch`,
          loading: false,
          variant: 'outline',
          viewOnly,
          onClick: handleConnectWatchEmail,
        })
      }
    }

    // Workflow Settings → Report Buttons: open saved reports; a shared
    // menu name groups them into one menu button.
    const reportButtons = parseListReportButtons(
      rawWorkflowData?.workflowJson?.settings?.general?.listReportButtons,
    )
    const openReport = (reportId: string) =>
      navigate({ params: { reportId }, to: '/reports/$reportId' })
    const groups = new Map<string, typeof reportButtons>()
    for (const b of reportButtons) {
      const key = b.group ? `group:${b.group}` : `button:${b.id}`
      groups.set(key, [...(groups.get(key) || []), b])
    }
    for (const [key, items] of groups) {
      const isGroup = key.startsWith('group:')
      buttons.push({
        color: 'gray',
        icon: 'lucide:file-bar-chart',
        id: `report-${key}`,
        label: isGroup ? items[0].group : items[0].label,
        menuItems: isGroup
          ? items.map((b) => ({
              id: b.id,
              label: b.label,
              onClick: () => openReport(b.reportId),
            }))
          : undefined,
        variant: 'outline',
        onClick: () => openReport(items[0].reportId),
      })
    }

    if (isPortalOnlyWorkflow) {
      buttons.push({
        color: 'gray',
        disabled: true,
        icon: 'tabler:world',
        id: 'portal-only',
        label: t`Start from portal`,
        tooltip: t`This workflow is open to portal users only. Start new requests from the portal.`,
        variant: 'outline',
        onClick: () => {},
      })
    } else if (canCreateNewRequest) {
      buttons.push({
        color: 'primary',
        // Trial ended (view only): New shows, disabled.
        disabled: viewOnly,
        icon: 'tabler:plus',
        id: 'new-request',
        label: t`New`,
        variant: 'solid',
        viewOnly,
        onClick: () => {
          console.log('am running')
          openNewRequest('request')
        },
      })
    }

    return buttons
  }, [
    canCreateNewRequest,
    isPortalOnlyWorkflow,
    canShowWatchEmail,
    connectedWatchEmail,
    handleCancelConnectWatchEmail,
    handleConnectWatchEmail,
    isConnectingWatchEmail,
    navigate,
    openNewRequest,
    rawWorkflowData,
    t,
    viewOnly,
  ])

  const isWorkflowReady =
    workflowLoadStatus === 'ready' && !!selectedWorkflow?.id
  // Just switched workflow: the tabs (from rawWorkflowData) still belong to
  // the previous one until it has loaded.
  const isSwitchingWorkflow =
    !!workflow?.id &&
    workflowLoadStatus !== 'empty' &&
    String(selectedWorkflow?.id ?? '') !== String(workflow.id)
  const showWorkflowEmpty = workflowLoadStatus === 'empty'
  const inboxIsLoading =
    workflowLoadStatus === 'loading' ||
    (isWorkflowReady && isPending && !inboxResult)

  if (watchFoxSuccessState?.isSuccess) {
    const displayConnectorId =
      watchFoxSuccessState.connectionId ||
      (typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('connectionId') || ''
        : '')

    const displayEmail = watchFoxSuccessState.email
      ? watchFoxSuccessState.email
      : ''

    return (
      <div className='fixed inset-0 z-[999999] flex h-screen w-screen items-center justify-center bg-[var(--surface-primary,#f8fafc)] p-6'>
        <div className='animate-in fade-in zoom-in-95 flex w-full max-w-md flex-col items-center rounded-2xl border border-green-4 bg-surface p-8 text-center shadow-2xl duration-300'>
          <div className='mb-4 flex size-16 items-center justify-center rounded-full bg-green-2 text-green-9 ring-8 ring-green-1'>
            <Icon
              className='size-10 text-green-9'
              name='tabler:circle-check-filled'
            />
          </div>
          <h2 className='text-xl font-bold tracking-tight text-gray-13'>
            {t`Connected Successfully!`}
          </h2>
          <p className='mt-2 text-14 text-gray-11'>
            {t`Your mailbox has been connected and the enquiry watch is active.`}
          </p>
          <div className='mt-4 flex flex-col items-center gap-2'>
            <div className='flex items-center gap-2 rounded-lg border border-green-4 bg-green-2 px-3.5 py-1.5 text-13 font-semibold text-green-12 shadow-2xs'>
              <Icon
                className='size-4 text-green-9'
                name='tabler:circle-check-filled'
              />
              <span>{t`Connected`}</span>
            </div>
            {displayConnectorId && (
              <div className='text-12 font-medium text-gray-10'>
                <span>
                  {t`Connector ID:`}{' '}
                  <code className='font-mono text-gray-12'>
                    {displayConnectorId}
                  </code>
                </span>
              </div>
            )}
          </div>
          <p className='mt-5 text-13 text-gray-11'>
            {t`You can close this tab or return to the main window.`}
          </p>
          <button
            className='mt-4 inline-flex cursor-pointer items-center justify-center rounded-lg bg-[var(--primary-9,#2563eb)] px-6 py-2.5 text-13 font-semibold text-white shadow-sm transition-all hover:bg-[var(--primary-10,#1d4ed8)] active:scale-95'
            type='button'
            onClick={() => window.close()}
          >
            {t`Close Tab`}
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className='flex h-full min-h-0 w-full overflow-hidden'>
        {/* Short screens (zoomed in) scroll, so the list below the header keeps room for rows. */}
        <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden [@media(max-height:600px)]:overflow-y-auto'>
          {/* Kept mounted (hidden) while a request is open, so Back returns
              to the same open sections and scroll position. */}
          {showAllWorkflows ? (
            <div
              className={
                selectedItem ? 'hidden' : 'flex min-h-0 flex-1 flex-col'
              }
            >
              <ModuleTemplatesView
                disabled={Boolean(selectedItem)}
                module='workflows'
              >
                <AllWorkflowsInbox
                  redirectWhenEmpty={!allWorkflowsChosen}
                  switcherWorkflows={allWorkflow || []}
                  workflows={(allWorkflow || []).filter(
                    (opt) => String(opt.id).toLowerCase() !== 'procurement',
                  )}
                  onNewRequest={(opt) => {
                    setPendingNewWorkflowId(String(opt.id))
                    selectWorkflowFromSwitcher(opt)
                  }}
                  onOpenRequest={openFromAllWorkflows}
                  onOpenWorkflow={(opt) => selectWorkflowFromSwitcher(opt)}
                />
              </ModuleTemplatesView>
            </div>
          ) : null}
          {!selectedItem && !showAllWorkflows && (
            <Header
              actionButtons={headerActionButtons}
              // Pass state and setter to Header
              activeTab={activeTab}
              allWorkflows={allWorkflow}
              countsRefreshing={isRefreshingCounts || isFetching}
              isConnectingWatchEmail={isConnectingWatchEmail}
              isLoading={isLoading}
              metaData={metaData}
              stageCounts={stageTabCounts}
              tabs={requestTabs}
              tabsLoading={isSwitchingWorkflow}
              totalStageCount={totalStageCount}
              workflow={workflow}
              connectedWatchEmail={
                canShowWatchEmail ? connectedWatchEmail : null
              }
              exceptionsCount={
                activeTab === 'Inbox' || activeTab === 'Exceptions'
                  ? inboxResult?.exceptionsCount
                  : (exceptionsCountRef.current ?? undefined)
              }
              extra={
                mayConnectMailbox ? (
                  <MyMailboxes
                    key={String(selectedWorkflow?.id)}
                    workflowId={String(selectedWorkflow?.id)}
                  />
                ) : null
              }
              hideListTabs={
                viewMode === 'kanban' || workflow?.id === 'procurement'
              }
              setActiveTab={handleTabChange}
              setWorkflow={selectWorkflowFromSwitcher}
              onCancelConnectWatchEmail={handleCancelConnectWatchEmail}
              onReconnectWatchEmail={
                canShowWatchEmail ? handleConnectWatchEmail : undefined
              }
              onSelectAllWorkflows={() => {
                setAllWorkflowsChosen(true)
                setShowAllWorkflows(true)
              }}
            />
          )}

          {selectedItem && (
            <Request
              isFourthItem={selectedIndex === 3}
              isThirdItem={selectedIndex === 2}
              item={selectedItem}
              key={selectedRequestKey}
              workflowId={selectedWorkflow?.id}
              onBack={closeRequest}
              onNext={hasNext ? stableOnNext : undefined}
              onPrev={hasPrev ? stableOnPrev : undefined}
            />
          )}
          {!selectedItem &&
            !showAllWorkflows &&
            (workflow?.id === 'procurement' ? (
              <div className='flex h-full w-full flex-1 overflow-hidden border-0'>
                <iframe
                  allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
                  className='h-full w-full border-0'
                  src='https://arasuezofis-pr-agent.hf.space/'
                  title='Procurement'
                />
              </div>
            ) : showWorkflowEmpty ? (
              <PageEmptyState page='requests' variant='unavailable' />
            ) : (
              <div className='flex min-h-0 flex-1 flex-col [@media(max-height:600px)]:min-h-96 [@media(max-height:600px)]:shrink-0'>
                <InboxList
                  activeTab={activeTab}
                  canCreateNewRequest={canCreateNewRequest}
                  // Mid-switch the list still holds the previous workflow's
                  // rows; drop them so its filter bar and total don't show.
                  data={isSwitchingWorkflow ? [] : inboxResult?.data || []}
                  filterFields={filterFields}
                  isFilterFieldsLoaded={isFilterFieldsLoaded}
                  isLoading={inboxIsLoading}
                  isRefetching={isWorkflowReady && isFetching}
                  page={page}
                  pageSize={pageSize}
                  selectedItem={selectedItem}
                  viewMode={viewMode}
                  workflow={selectedWorkflow}
                  totalItems={
                    isSwitchingWorkflow ? 0 : inboxResult?.totalItems || 0
                  }
                  setPage={setPage}
                  setPageSize={setPageSize}
                  setViewMode={setViewMode}
                  onFilterClausesChange={handleFilterClausesChange}
                  onGroupByChange={setGroupBy}
                  onRefresh={() => {
                    refetch()
                    const wfId = selectedWorkflow?.id || workflow?.id
                    if (wfId) {
                      void refreshInstanceCounts(String(wfId))
                    }
                  }}
                  onRowClick={handleRowClick}
                />
              </div>
            ))}
        </div>
      </div>
      <ProcessingBackgroundManager />
    </>
  )
}

RequestsPage.displayName = 'RequestsPage'
export default RequestsPage

import { useQuery } from '@tanstack/react-query'
import requestApi from '@/api/requests/requests'
import workflowsApiV6 from '@/api/v6/workflows'
import { getActionsForActivity } from '../utils/workflow.utils'

const POLL_MS = 10000
/** A generic Agent step (stage type AGENT) is refetched for about 3 minutes (18 x 10 s), then left alone. */
export const GENERIC_AGENT_MAX_POLLS = 18

/**
 * Whether a generic Agent step (Agent Builder, stage type AGENT) still deserves the 10 s refetch. The legacy "done" test below only knows the
 * old FTL/AP agent fields, which Agent Builder never sets, so a ticket waiting on a generic Agent step would otherwise be refetched forever.
 * Its progress is shown by the agent-runs hook; this only bounds the detail refetch (the ticket moving on changes the stage type and stops it).
 */
export const genericAgentStepStillPolling = (
  stageType: unknown,
  updateCount: number,
): boolean | undefined =>
  ['AGENT', 'DOCUMENT_CLASSIFICATION', 'PROMPT_AGENT'].includes(
    String(stageType ?? '')
      .trim()
      .toUpperCase(),
  )
    ? updateCount < GENERIC_AGENT_MAX_POLLS
    : undefined

/**
 * The step a request was opened on has moved on and only the finished request
 * is left: the AP Agent routed it straight to the End block (for example a
 * Non-Invoice document that is Force Closed). Neither Inbox nor Sent has the
 * opened step any more, and its Completed row is the End step, so without this
 * the screen found no row and stayed on "Preparing your request...".
 * Returns that End row (newest first), or null when the request is still live
 * or the opened step is still around.
 */
export const pickFinishedStepAfterMoveOn = (
  processItems: any[],
  openedTransactionId: string,
): any | null => {
  if (!openedTransactionId || processItems.length === 0) return null
  if (
    processItems.some(
      (item) => String(item.transactionId || '') === openedTransactionId,
    )
  ) {
    return null
  }
  if (processItems.some((item) => !item.completedAtUtc)) return null
  const finished = processItems
    .filter(
      (item) =>
        String(item.stageType || '')
          .trim()
          .toUpperCase() === 'END',
    )
    .sort(
      (a, b) =>
        new Date(b.completedAtUtc || b.transactionCreatedAt || 0).getTime() -
        new Date(a.completedAtUtc || a.transactionCreatedAt || 0).getTime(),
    )
  return finished[0] ?? null
}

export const useRequestDetail = (
  workflowId: number | string | null,
  processId: number | string | null,
  transactionId: number | string | null,
  isProcessing?: boolean,
  /** Fallback when the list payload omits formId (common after stage moves). */
  fallbackFormId?: number | string | null,
  /**
   * When an AP Hangfire job is in flight, skip inbox/sent/completed polling.
   * Those lists are fetched once after hangfireStatus === Succeeded.
   */
  suspendListPolling?: boolean,
) => {
  return useQuery({
    enabled:
      !!workflowId && !!processId && !String(processId).startsWith('job-'),
    queryKey: [
      'request-detail',
      workflowId,
      processId,
      transactionId,
      fallbackFormId ? String(fallbackFormId) : '',
    ],
    queryFn: async () => {
      // 1. Fetch Basic Process Data from V6 API instead of discontinued rowInfo
      let processData: any = null
      try {
        // Stage-based tickets (Enquiry / Qualified) are not always in Inbox.
        // Keep the transaction the user opened instead of a Sent/Completed
        // copy of an earlier agent step.
        const openedTransactionId =
          transactionId != null && String(transactionId) !== ''
            ? String(transactionId)
            : ''

        const [inboxRes, sentRes, completedRes] = await Promise.all([
          workflowsApiV6.getInboxList(
            String(workflowId),
            1,
            5,
            String(processId),
            undefined,
          ),
          workflowsApiV6.getSentList(
            String(workflowId),
            1,
            5,
            String(processId),
            undefined,
          ),
          workflowsApiV6.getCompletedList(
            String(workflowId),
            1,
            5,
            String(processId),
            undefined,
          ),
        ])

        const allItems = [
          ...(inboxRes.data?.items || []),
          ...(sentRes.data?.items || []),
          ...(completedRes.data?.items || []),
        ]

        const processItems = allItems.filter((i: any) => {
          const id = i.workflowInstanceId || i.processId || i.id
          return String(id) === String(processId)
        })

        if (processItems.length > 0) {
          const opened = openedTransactionId
            ? processItems.find(
                (item: any) =>
                  String(item.transactionId || '') === openedTransactionId,
              )
            : null

          // The opened step may have moved on (e.g. the AP Agent routed it to
          // Verifier). Its Sent copy still points at the old block, so a newer
          // Inbox step for this request wins over it.
          const openedAt = opened
            ? new Date(opened.transactionCreatedAt || 0).getTime()
            : 0
          const newerInboxStep = opened
            ? (inboxRes.data?.items || []).find(
                (item: any) =>
                  String(
                    item.workflowInstanceId || item.processId || item.id,
                  ) === String(processId) &&
                  String(item.transactionId || '') !== openedTransactionId &&
                  new Date(item.transactionCreatedAt || 0).getTime() > openedAt,
              )
            : null

          const finishedStep = opened
            ? null
            : pickFinishedStepAfterMoveOn(processItems, openedTransactionId)

          if (newerInboxStep) {
            processData = { ...newerInboxStep, _supersedesOpened: true }
          } else if (opened) {
            processData = opened
          } else if (finishedStep) {
            processData = { ...finishedStep, _supersedesOpened: true }
          } else {
            // Numeric transaction ids sort descending. UUID ids fall back to
            // the newest timestamp. A completed Sent row must not replace the
            // live person step the user opened when that step is not in Inbox.
            const liveItems = processItems.filter(
              (item: any) => !item.completedAtUtc,
            )
            const pool =
              liveItems.length > 0
                ? liveItems
                : openedTransactionId
                  ? []
                  : processItems
            pool.sort((a: any, b: any) => {
              const txA = Number(a.transactionId)
              const txB = Number(b.transactionId)
              if (!Number.isNaN(txA) && !Number.isNaN(txB)) {
                return txB - txA
              }
              const dateA = new Date(
                a.transactionCreatedAt ||
                  a.lastActionDate ||
                  a.updatedAt ||
                  a.createdAt ||
                  0,
              ).getTime()
              const dateB = new Date(
                b.transactionCreatedAt ||
                  b.lastActionDate ||
                  b.updatedAt ||
                  b.createdAt ||
                  0,
              ).getTime()
              return dateB - dateA
            })
            processData = pool[0] || null
          }
        }
      } catch (err) {
        console.error('Error fetching process details from V6 lists:', err)
      }

      if (!processData) {
        if (isProcessing) {
          return null
        }
        throw new Error('Process details not found')
      }

      // 2. Fetch Form Definition (ticket formId, else workflow formId)
      let formDefinition = null
      const formId =
        processData.formId ||
        processData.formData?.formId ||
        fallbackFormId ||
        null
      if (formId) {
        try {
          formDefinition = await requestApi.getForm(formId)
        } catch (err) {
          console.error('Error fetching form definition:', err)
        }
      }

      // 3. Fetch History (Critical for Agent Data)
      let historyData = null
      try {
        const historyRes = await workflowsApiV6.getInstanceHistory(
          workflowId as number | string,
          processId as number | string,
        )
        historyData = historyRes.data
      } catch (err) {
        console.error('Error fetching process history:', err)
      }

      // 4. Extract Agent Data from History
      const agentData: any[] = []
      const stageLevel: any[] = []

      if (Array.isArray(historyData)) {
        historyData.forEach((row: any) => {
          // Build Stage Level (Stepper)
          if (row.actionStatus !== 2) {
            stageLevel.push({
              id: row.activityId,
              label: row.stage,
              status: row.status,
            })
          }

          // Build Agent Data
          if (row.agentResponse && Object.keys(row.agentResponse).length > 0) {
            agentData.push({
              ...row.agentResponse,
              id: row.activityId || Math.random().toString(),
              reqNo: row.requestNo,
              stage: row.agentType || 'No Agent',
            })
          }
        })
      }

      // Fallback: extract agentResponse from basic processData if not found in history
      if (agentData.length === 0 && processData.agentResponse) {
        let parsedAgentResponse = null
        if (typeof processData.agentResponse === 'string') {
          try {
            parsedAgentResponse = JSON.parse(processData.agentResponse)
          } catch {}
        } else if (typeof processData.agentResponse === 'object') {
          parsedAgentResponse = processData.agentResponse
        }

        if (parsedAgentResponse) {
          agentData.push({
            ...parsedAgentResponse,
            id: processData.activityId || Math.random().toString(),
            reqNo: processData.referenceNumber || processData.requestNo,
            stage:
              processData.stageType === 'AP_AGENT'
                ? processData.stage
                : 'AI Agent',
          })
        }
      }

      // 5. Calculate Actions
      const actions = getActionsForActivity(
        processData?.activityId,
        processData?.flowJson || processData?.workflowJson?.flowJson,
      )

      return {
        ...processData,
        _actions: actions,
        _agentData: agentData, // <--- We will use this to switch views
        _formDefinition: formDefinition,
        _history: historyData,
        _stageLevel: stageLevel,
      }
    },

    refetchInterval: (query) => {
      // Hangfire job owns progress — do not hammer inbox/sent/completed.
      if (suspendListPolling) return false

      const data: any = query.state.data

      // If we don't have data yet but know it's processing from parent
      if (!data) {
        return isProcessing ? 10000 : false
      }

      // Check if it has agent decision or is completed
      const agentDataList = data._agentData || []
      const hasAgentDecision =
        agentDataList.some((agent: any) => {
          return !!(agent?.decision || data.review || data.completedAtUtc)
        }) ||
        !!data.qualifyAgentResponse?.qualifier_result ||
        !!data.agentResponse

      const isAgentStage =
        data.stageType?.includes('AGENT') || data.stageType === 'AP_AGENT'
      const isDone =
        hasAgentDecision ||
        ['Verifier', 'Approved', 'Completed'].includes(data.stage)

      // A generic Agent step is polled for a bounded time only (the legacy fields above are never set for it).
      if (
        genericAgentStepStillPolling(
          data.stageType,
          query.state.dataUpdateCount,
        ) === false
      )
        return false

      // If explicitly marked as processing, or if it's an active agent stage, keep polling
      if ((isProcessing || isAgentStage) && !isDone) {
        return POLL_MS
      }

      return false
    },
  })
}

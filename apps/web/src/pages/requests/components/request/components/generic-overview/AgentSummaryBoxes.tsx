import { Icon } from '@iconify/react'
import React from 'react'
import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import Tooltip from '@/components/base/Tooltip'
import requestStore from '@/pages/requests/stores/useRequestStore'
import {
  apAgentJobFailureText,
  isApAgentJobFailed,
} from '@/pages/requests/utils/resolveApAgentJobMessage'
import cn from '@/utils/cn'
import AgentSummaryCard from '../agent-result/AgentSummaryCard'
import { collectFormFields } from './AgentEditableTables'
import PromptAgentRunCard, {
  canRunPromptAgentAgain,
} from './PromptAgentRunCard'
import {
  qualifyDecisionStyle,
  summarizeQualifierResult,
} from './qualifierResultUtils'
import { summarizeQuoteResult } from './quoteResultUtils'

/**
 * Steps whose result is a stored run (summary row) shown with AgentSummaryCard:
 * Agent Builder agents (AGENT), the Classification step and the coded Prompt agent (PROMPT_AGENT).
 */
export const isRunCardType = (type: unknown) => {
  const value = String(type ?? '').toUpperCase()
  return ['AGENT', 'DOCUMENT_CLASSIFICATION', 'PROMPT_AGENT'].includes(value)
}

export const formatAgentDisplayLabel = (blockOrLabel: any): string => {
  if (!blockOrLabel) return ''
  let label = ''
  let type = ''
  let subtype = ''

  if (typeof blockOrLabel === 'string') {
    label = blockOrLabel
  } else if (typeof blockOrLabel === 'object') {
    label = String(blockOrLabel.settings?.label || blockOrLabel.label || '')
    type = String(blockOrLabel.type || blockOrLabel.toolType || '')
    subtype = String(blockOrLabel.settings?.subtype || '').toUpperCase()
  }

  // Generic Agent node: the ticket tab is titled by the node's display.tabTitle.
  if (type === 'AGENT') {
    const tabTitle = String(
      blockOrLabel?.settings?.agentNode?.display?.tabTitle || '',
    ).trim()
    // Generic nodes keep their own name (the legacy rewrites below are for
    // the FTL Qualify / Quote labels).
    return tabTitle || label.trim() || 'Agent'
  }

  const cleanLabel = label.trim()

  if (
    cleanLabel === 'Qualify Agent' ||
    cleanLabel === 'Qualify' ||
    type === 'QUALIFY_AGENT' ||
    subtype === 'QUALIFY'
  ) {
    if (
      !cleanLabel ||
      cleanLabel === 'Qualify Agent' ||
      cleanLabel === 'Qualify'
    ) {
      return 'Qualifier'
    }
  }

  if (
    cleanLabel === 'Quote Agent' ||
    cleanLabel === 'Quote' ||
    type === 'QUOTE_AGENT' ||
    subtype === 'QUOTE'
  ) {
    if (!cleanLabel || cleanLabel === 'Quote Agent' || cleanLabel === 'Quote') {
      return 'Quote Estimator'
    }
  }

  if (
    cleanLabel === 'Document Generate Agent' ||
    cleanLabel === 'Document Generate' ||
    cleanLabel === 'Document Agent' ||
    type === 'DOCUMENT_GENERATE_AGENT' ||
    subtype === 'DOCUMENT_GENERATE'
  ) {
    if (
      !cleanLabel ||
      cleanLabel === 'Document Generate Agent' ||
      cleanLabel === 'Document Generate' ||
      cleanLabel === 'Document Agent'
    ) {
      return 'Document Generator'
    }
  }

  return cleanLabel || 'Agent'
}

export interface AgentBlock {
  id: string
  type: string
  color?: string
  icon?: string
  settings?: {
    [key: string]: any
    label?: string
  }
}

/** Workflow block setting "Show agent on request page"; unset means shown. */
export const isShownInRequestPage = (block: AgentBlock) =>
  block.settings?.showInRequestPage !== false

type WorkflowLike = {
  blocks?: any[]
  rules?: any[]
  workflowJson?: {
    blocks?: any[]
    rules?: any[]
  }
} | null

const isDocGenBlock = (block: AgentBlock | null | undefined) => {
  if (!block) return false
  const type = String(block.type || '')
  const label = String(block.settings?.label || '')
  const subtype = String(block.settings?.subtype || '').toUpperCase()
  return (
    type === 'DOCUMENT_GENERATE_AGENT' ||
    subtype === 'DOCUMENT_GENERATE' ||
    label.includes('Document Generate') ||
    label.includes('Document Generator') ||
    label.includes('Document Agent')
  )
}

const isDocGenStageName = (value: string, label: string) => {
  const stage = String(value || '')
    .toLowerCase()
    .trim()
  const want = String(label || '')
    .toLowerCase()
    .trim()
  if (!stage) return false
  if (
    want &&
    (stage === want || stage.includes(want) || want.includes(stage))
  ) {
    return true
  }
  return (
    stage.includes('document generate') ||
    stage.includes('document_generate') ||
    stage === 'document agent'
  )
}

const getWorkflowGraph = (workflow?: WorkflowLike) => {
  const json = workflow?.workflowJson || workflow || {}
  const blocks = Array.isArray((json as any).blocks) ? (json as any).blocks : []
  const rules = Array.isArray((json as any).rules) ? (json as any).rules : []
  return { blocks: blocks as any[], rules: rules as any[] }
}

/**
 * `items` sorted by where their block sits in the workflow's connections: a block comes after every block that leads to it
 * (longest path from the start, loops back to an earlier step ignored). Blocks with no connections keep their place at the end.
 */
export const orderBlocksByFlow = <T extends { id: string }>(
  items: T[],
  workflow?: WorkflowLike,
): T[] => {
  const { blocks, rules } = getWorkflowGraph(workflow)
  if (items.length < 2 || rules.length === 0) return items
  const ids = blocks.map((b) => String(b?.id || '')).filter(Boolean)
  const known = new Set(ids)
  const next = new Map<string, string[]>(ids.map((id) => [id, []]))
  const hasIncoming = new Set<string>()
  for (const rule of rules) {
    const from = String(rule?.fromBlockId || '')
    const to = String(rule?.toBlockId || '')
    if (!known.has(from) || !known.has(to) || from === to) continue
    next.get(from)!.push(to)
    hasIncoming.add(to)
  }

  // Depth-first walk from the start block(s); an edge back to a block still being walked is a loop and is dropped.
  const forward = new Map<string, string[]>(ids.map((id) => [id, []]))
  const state = new Map<string, 'done' | 'open'>()
  const walk = (id: string) => {
    state.set(id, 'open')
    for (const to of next.get(id) || []) {
      if (state.get(to) === 'open') continue
      forward.get(id)!.push(to)
      if (!state.has(to)) walk(to)
    }
    state.set(id, 'done')
  }
  for (const id of ids) if (!hasIncoming.has(id) && !state.has(id)) walk(id)
  for (const id of ids) if (!state.has(id)) walk(id)

  // Longest path from a start block = the step's position in the flow.
  const pending = new Map<string, number>(ids.map((id) => [id, 0]))
  for (const targets of forward.values()) {
    for (const to of targets) pending.set(to, (pending.get(to) || 0) + 1)
  }
  const level = new Map<string, number>()
  const queue = ids.filter((id) => pending.get(id) === 0)
  for (const id of queue) level.set(id, 0)
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const to of forward.get(id) || []) {
      level.set(to, Math.max(level.get(to) || 0, (level.get(id) || 0) + 1))
      const left = (pending.get(to) || 0) - 1
      pending.set(to, left)
      if (left === 0) queue.push(to)
    }
  }

  const position = (item: T) =>
    level.get(String(item.id)) ?? Number.MAX_SAFE_INTEGER
  return items
    .map((item, index) => ({ index, item }))
    .sort((a, b) => position(a.item) - position(b.item) || a.index - b.index)
    .map(({ item }) => item)
}

/** Block ids reachable AFTER `fromBlockId` via workflow rules (not including self). */
const getDescendantBlockIds = (fromBlockId: string, rules: any[]) => {
  const descendants = new Set<string>()
  if (!fromBlockId || !Array.isArray(rules) || rules.length === 0) {
    return descendants
  }
  const queue = [fromBlockId]
  const seen = new Set<string>([fromBlockId])
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const rule of rules) {
      if (String(rule?.fromBlockId || '') !== id) continue
      const toId = String(rule?.toBlockId || '')
      if (!toId || seen.has(toId)) continue
      seen.add(toId)
      descendants.add(toId)
      queue.push(toId)
    }
  }
  return descendants
}

/**
 * True when `currentActivityId` follows `agentBlockId` with no other agent
 * step in between (e.g. Qualify Agent → DisQualify, Quote Agent → Quote
 * Verifier): the agent is the step right before the current one.
 */
export const isAgentStepBefore = (
  workflow: WorkflowLike | undefined,
  agentBlockId: string,
  currentActivityId: string,
) => {
  if (!agentBlockId || !currentActivityId) return false
  if (agentBlockId === currentActivityId) return true
  const { blocks, rules } = getWorkflowGraph(workflow)
  const isAgent = (id: string) =>
    String(blocks.find((b) => String(b?.id) === id)?.type || '').includes(
      'AGENT',
    )
  const queue = [agentBlockId]
  const seen = new Set<string>([agentBlockId])
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const rule of rules) {
      if (String(rule?.fromBlockId || '') !== id) continue
      const toId = String(rule?.toBlockId || '')
      if (!toId || seen.has(toId)) continue
      if (toId === currentActivityId) return true
      seen.add(toId)
      // Stop at the next agent step; walk through manual / condition steps.
      if (!isAgent(toId)) queue.push(toId)
    }
  }
  return false
}

const stageMatchesBlock = (stage: string, block: any) => {
  const label = String(block?.settings?.label || '').trim()
  const stageName = String(stage || '').trim()
  if (!stageName || !label) return false
  if (stageName === label) return true
  const a = stageName.toLowerCase()
  const b = label.toLowerCase()
  return a.includes(b) || b.includes(a)
}

const findBlockForStage = (blocks: any[], stage: string) => {
  const stageName = String(stage || '').trim()
  if (!stageName || !blocks.length) return null
  return (
    blocks.find((block) => stageMatchesBlock(stageName, block)) ||
    blocks.find((block) => String(block?.id || '') === stageName) ||
    null
  )
}

const collectRequestStageNames = (requestData: any) => {
  const names = [
    requestData?.stage,
    requestData?.currentStage,
    requestData?.lastActionStageName,
    requestData?.activityName,
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean)

  const history = Array.isArray(requestData?._history)
    ? requestData._history
    : []
  for (const row of history) {
    const stage = String(
      row?.stage || row?.stageName || row?.activityName || row?.name || '',
    ).trim()
    if (stage) names.push(stage)
  }
  return names
}

/**
 * Per RFQ rules: Quote → Manual User → Generate PDF → Document Generate →
 * Generated → Quotation Approver. Unlock/complete using that graph — not Quote
 * alone.
 */
const documentGenerateFlowState = (
  requestData: any,
  block?: AgentBlock | null,
  workflow?: WorkflowLike,
): 'pending' | 'running' | 'complete' => {
  if (requestData?.documentGenerateResponse) return 'complete'

  const label = String(block?.settings?.label || 'Document Generator')
  const { blocks, rules } = getWorkflowGraph(workflow)
  const docGenBlock =
    (block?.id && blocks.find((b) => String(b?.id) === String(block.id))) ||
    blocks.find((b) => isDocGenBlock(b as AgentBlock)) ||
    block ||
    null
  const docGenId = String(docGenBlock?.id || '')
  const descendants = docGenId
    ? getDescendantBlockIds(docGenId, rules)
    : new Set<string>()

  const currentStage = String(
    requestData?.stage || requestData?.currentStage || '',
  ).trim()
  const activityId = String(
    requestData?.activityId ||
      requestData?.currentActivityId ||
      requestData?.stageId ||
      '',
  ).trim()

  if (docGenId && activityId === docGenId) return 'running'
  if (docGenId && activityId && descendants.has(activityId)) return 'complete'

  if (isDocGenStageName(currentStage, label)) return 'running'
  if (docGenId) {
    const currentBlock = findBlockForStage(blocks, currentStage)
    if (currentBlock && String(currentBlock.id) === docGenId) return 'running'
    if (currentBlock && descendants.has(String(currentBlock.id))) {
      return 'complete'
    }
  }

  const stageNames = collectRequestStageNames(requestData)
  let visitedDocGen = false
  for (const stageName of stageNames) {
    if (isDocGenStageName(stageName, label)) {
      visitedDocGen = true
      continue
    }
    if (!docGenId) continue
    const matched = findBlockForStage(blocks, stageName)
    if (matched && descendants.has(String(matched.id))) return 'complete'
  }
  if (visitedDocGen && !isDocGenStageName(currentStage, label)) {
    return 'complete'
  }

  return 'pending'
}

const docGenVisitedInHistory = (requestData: any, label: string) => {
  const history = Array.isArray(requestData?._history)
    ? requestData._history
    : []
  return history.some((row: any) => {
    const stage = String(
      row?.stage || row?.stageName || row?.activityName || row?.name || '',
    )
    const stageType = String(
      row?.stageType || row?.agentType || row?.type || '',
    ).toLowerCase()
    return (
      isDocGenStageName(stage, label) ||
      stageType.includes('document_generate') ||
      stageType === 'document_generate_agent'
    )
  })
}

/**
 * Id of the Document Generate Agent block that ran before the current step
 * (the one the current activity descends from); first doc-gen block otherwise.
 */
export const findDocumentGenerateBlockId = (
  workflow?: WorkflowLike,
  currentActivityId?: string,
) => {
  const { blocks, rules } = getWorkflowGraph(workflow)
  const docGenBlocks = blocks.filter((b) => isDocGenBlock(b as AgentBlock))
  if (docGenBlocks.length === 0) return ''
  const current = String(currentActivityId || '')
  const before =
    current &&
    docGenBlocks.find(
      (b) =>
        String(b?.id) === current ||
        getDescendantBlockIds(String(b?.id || ''), rules).has(current),
    )
  return String((before || docGenBlocks[0])?.id || '')
}

/**
 * Document Generate completes when rules say the flow already left that stage
 * (e.g. Quotation Approver), or history/response proves it ran.
 * Quote finishing alone must NOT unlock it.
 */
export const documentGenerateIsComplete = (
  requestData: any,
  block?: AgentBlock | null,
  workflow?: WorkflowLike,
) => {
  if (documentGenerateFlowState(requestData, block, workflow) === 'complete') {
    return true
  }

  if (!workflow) {
    const label = String(block?.settings?.label || 'Document Generate')
    const stage = String(
      requestData?.stage || requestData?.currentStage || '',
    ).trim()
    if (isDocGenStageName(stage, label)) return false
    if (docGenVisitedInHistory(requestData, label)) return true
  }
  return false
}

/** Run records of generic Agent nodes by activity id (see useAgentRuns). */
export type AgentRunsByActivity = Record<string, InstanceAgentRun>

export const agentHasResponse = (
  block: AgentBlock | null | undefined,
  requestData: any,
  workflow?: WorkflowLike,
  agentRuns?: AgentRunsByActivity,
) => {
  if (!block) return false
  const type = String(block.type || '')
  // Generic Agent node: its response is the stored run, not a legacy envelope.
  if (isRunCardType(type)) return Boolean(agentRuns?.[block.id])
  const label = String(block.settings?.label || '')
  const subtype = String(block.settings?.subtype || '').toUpperCase()

  if (
    type === 'QUALIFY_AGENT' ||
    subtype === 'QUALIFY' ||
    label.includes('Qualify') ||
    label.includes('Qualifier')
  ) {
    return Boolean(requestData?.qualifyAgentResponse)
  }
  if (
    type === 'QUOTE_AGENT' ||
    subtype === 'QUOTE' ||
    label.includes('Quote') ||
    label.includes('Quote Estimator')
  ) {
    return Boolean(requestData?.quoteAgentResponse)
  }
  if (isDocGenBlock(block)) {
    return documentGenerateIsComplete(requestData, block, workflow)
  }
  if (
    type === 'AP_AGENT' ||
    subtype === 'AP_AGENT' ||
    label.includes('AP Agent')
  ) {
    return Boolean(
      requestData?.agentResponse ||
      (requestData?._agentData && requestData._agentData.length > 0),
    )
  }
  return Boolean(
    requestData?.agentResponse ||
    (requestData?._agentData && requestData._agentData.length > 0),
  )
}

export const isFailedAgentBlock = (
  block: AgentBlock | null | undefined,
  requestData: any,
  workflow?: WorkflowLike,
) => {
  if (!block || !isApAgentJobFailed(requestData)) return false
  const failureText = apAgentJobFailureText(requestData)
  const type = String(block.type || '')
  const label = String(block.settings?.label || '').toLowerCase()
  if (
    (type === 'QUALIFY_AGENT' || label.includes('qualif')) &&
    failureText.includes('qualif')
  ) {
    return true
  }
  if (
    (type === 'QUOTE_AGENT' || label.includes('quote')) &&
    failureText.includes('quote')
  ) {
    return true
  }
  if (
    isDocGenBlock(block) &&
    (failureText.includes('document') || failureText.includes('generat'))
  ) {
    return true
  }
  return agentIsRunning(block, requestData, workflow)
}

export const agentIsRunning = (
  block: AgentBlock | null | undefined,
  requestData: any,
  workflow?: WorkflowLike,
  agentRuns?: AgentRunsByActivity,
) => {
  if (!block || !requestData) return false
  if (isRunCardType(block.type)) {
    const status = agentRuns?.[block.id]?.run?.status
    if (status === 'running' || status === 'queued') return true
    if (status) return false
    return String(requestData.activityId || '') === block.id
  }
  if (agentHasResponse(block, requestData, workflow)) return false
  if (isDocGenBlock(block)) {
    return documentGenerateFlowState(requestData, block, workflow) === 'running'
  }
  const label = String(block.settings?.label || '').trim()
  if (!label) return false
  const stageCandidates = [
    requestData.stage,
    requestData.currentStage,
    requestData.lastActionStageName,
    requestData.activityName,
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
  if (stageCandidates.some((stage) => stage === label)) return true
  return stageCandidates.some(
    (stage) =>
      label.toLowerCase().includes(stage.toLowerCase()) ||
      stage.toLowerCase().includes(label.toLowerCase()),
  )
}

/**
 * Agents that should appear as tabs: those with a response, plus the agent
 * currently running — newest first: the flow order (pass blocks sorted by {@link orderBlocksByFlow})
 * reversed, so the latest result is the first tab and opens by default.
 *
 * Document Generate is status-only (cards); it is never listed as a tab.
 * PDF for that stage is shown in the agent detail / left recent document.
 */
/** A block where a person acts (user / group / external actor step). */
const isPersonStep = (block: any) =>
  /ACTOR|USER|GROUP/.test(String(block?.type || ''))

/**
 * True when `fromId` reaches `toId` through the workflow's rules without passing a person's step (conditions and other automatic
 * steps are fine). Without a workflow graph there is nothing to check, so it is true.
 */
const leadsWithoutPersonStep = (
  workflow: WorkflowLike | undefined,
  fromId: string,
  toId: string,
) => {
  const { blocks, rules } = getWorkflowGraph(workflow)
  if (rules.length === 0) return true
  const byId = new Map(blocks.map((b) => [String(b?.id || ''), b]))
  const queue = [fromId]
  const seen = new Set<string>([fromId])
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const rule of rules) {
      if (String(rule?.fromBlockId || '') !== id) continue
      const next = String(rule?.toBlockId || '')
      if (next === toId) return true
      if (!next || seen.has(next)) continue
      seen.add(next)
      const block = byId.get(next)
      // Stop at a person's step and at other agents: only automatic steps may sit in between.
      if (
        !block ||
        isPersonStep(block) ||
        String(block.type || '').includes('AGENT')
      )
        continue
      queue.push(next)
    }
  }
  return false
}

/** Generic Agent node set to "Show together with the next Agent step" (agentNode.display.showWithNext). */
export const isShownWithNext = (block: AgentBlock) =>
  block.type === 'AGENT' &&
  (block.settings as any)?.agentNode?.display?.showWithNext === true

/**
 * Which visible Agent block hosts each merged block's result. A block that is shown with the next Agent step goes into the tab of the next
 * visible Agent block after it (following the chain when that one is itself merged). A block whose next step has no tab (yet) keeps its own
 * tab, so a result is never hidden: e.g. Document Preparation that ended in needs_ocr and never reached Qualify.
 * A person's step between the two (e.g. FTL Qualify -> "Qualify" user step -> FTL Quote) also keeps the tab: that person acts on this result.
 * Returns hostId -> merged blocks in flow order.
 */
const mergeTargets = (visible: AgentBlock[], workflow?: WorkflowLike) => {
  const host = new Map<string, string>()
  for (let i = 0; i < visible.length; i++) {
    const block = visible[i]
    if (!isShownWithNext(block)) continue
    const next = visible.slice(i + 1).find((b) => b.type === 'AGENT')
    if (next && leadsWithoutPersonStep(workflow, block.id, next.id)) {
      host.set(block.id, next.id)
    }
  }
  const resolve = (id: string): string => {
    const seen = new Set<string>()
    let cur = id
    while (host.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      cur = host.get(cur) as string
    }
    return cur
  }
  return { host, resolve }
}

const visibleAgentBlocks = (
  agentBlocks: AgentBlock[],
  requestData: any,
  workflow?: WorkflowLike,
  agentRuns?: AgentRunsByActivity,
) =>
  agentBlocks.filter((block) => {
    if (isDocGenBlock(block)) return false
    return (
      agentHasResponse(block, requestData, workflow, agentRuns) ||
      agentIsRunning(block, requestData, workflow, agentRuns)
    )
  })

export const getAgentResponseTabs = (
  agentBlocks: AgentBlock[],
  requestData: any,
  workflow?: WorkflowLike,
  agentRuns?: AgentRunsByActivity,
) => {
  const visible = visibleAgentBlocks(
    agentBlocks,
    requestData,
    workflow,
    agentRuns,
  )
  if (visible.length > 0) {
    const { host } = mergeTargets(visible, workflow)
    // A merged block has no tab of its own: it sits inside its host's tab. Newest result first (flow order reversed).
    return visible.filter((b) => !host.has(b.id)).reverse()
  }

  const fallback = agentBlocks.find((block) => !isDocGenBlock(block))
  if (fallback) return [fallback]
  return []
}

/** The blocks whose results are shown inside the tab of `hostId` (flow order), see {@link isShownWithNext}. */
export const getMergedAgentBlocks = (
  hostId: string,
  agentBlocks: AgentBlock[],
  requestData: any,
  workflow?: WorkflowLike,
  agentRuns?: AgentRunsByActivity,
) => {
  const visible = visibleAgentBlocks(
    agentBlocks,
    requestData,
    workflow,
    agentRuns,
  )
  const { host, resolve } = mergeTargets(visible, workflow)
  return visible.filter((b) => host.has(b.id) && resolve(b.id) === hostId)
}

interface AgentSummaryBoxesProps {
  agentBlocks: AgentBlock[]
  requestData: any
  /** Run records of generic Agent nodes (type AGENT) by activity id. */
  agentRuns?: AgentRunsByActivity
  selectedAgentBlockId?: string | null
  workflow?: WorkflowLike
  /** Kept for callers; cards are display-only and do not navigate. */
  onAgentClick?: (blockId: string | null) => void
}

const AgentSummaryBoxes: React.FC<AgentSummaryBoxesProps> = ({
  agentBlocks,
  agentRuns,
  requestData,
  workflow,
}) => {
  const jobStatuses = requestStore((state) => state.jobStatuses)
  const jobMappings = requestStore((state) => state.jobMappings)
  // Keep subscription so cards re-render when jobStatuses update.
  void jobStatuses
  void jobMappings

  if (!agentBlocks || agentBlocks.length === 0) return null

  return (
    <div
      className={cn(
        'grid gap-3',
        agentBlocks.length <= 3 && 'grid-cols-1 sm:grid-cols-3',
        agentBlocks.length === 4 && 'grid-cols-2 md:grid-cols-2 xl:grid-cols-4',
        agentBlocks.length === 5 && 'grid-cols-2 lg:grid-cols-3 xl:grid-cols-5',
        agentBlocks.length >= 6 && 'grid-cols-2 lg:grid-cols-3 xl:grid-cols-6',
      )}
    >
      {agentBlocks.map((block) => {
        const label = formatAgentDisplayLabel(block)
        const iconName = block.icon || 'lucide:cpu'

        if (
          block.type === 'PROMPT_AGENT' &&
          canRunPromptAgentAgain(block.id, requestData, agentRuns)
        ) {
          return (
            <PromptAgentRunCard
              block={block}
              key={block.id}
              label={label}
              requestData={requestData}
              run={agentRuns?.[block.id]}
            />
          )
        }
        if (isRunCardType(block.type)) {
          return (
            <AgentSummaryCard
              activityId={block.id}
              color={block.color}
              icon={block.icon}
              key={block.id}
              label={label}
              pending={agentIsRunning(block, requestData, workflow, agentRuns)}
              run={agentRuns?.[block.id]}
              instanceId={
                requestData?.workflowInstanceId || requestData?.processId
              }
            />
          )
        }

        let status = 'Pending'
        let statusColor = 'text-gray-9 bg-gray-2 border-gray-3'
        let value = '-'
        let isRunning = false

        if (block.type === 'QUALIFY_AGENT') {
          const qualifyResult =
            requestData?.qualifyAgentResponse?.qualifier_result
          if (qualifyResult) {
            const summary = summarizeQualifierResult(
              qualifyResult,
              collectFormFields(workflow),
            )
            const decision = qualifyDecisionStyle(summary.qualify)
            if (summary.qualify) {
              status = decision.label
              statusColor = decision.className
            }
            value = summary.title
          } else if (
            agentIsRunning(block, requestData, workflow) ||
            (requestData?.stage === label && !requestData?.qualifyAgentResponse)
          ) {
            isRunning = true
            status = 'Processing'
            statusColor = 'text-orange-10 bg-orange-2 border-orange-3'
          }
        } else if (block.type === 'QUOTE_AGENT') {
          status = 'Pending'
          statusColor = 'text-gray-10 bg-gray-2 border-gray-3'
          value = '-'
          if (requestData?.quoteAgentResponse?.quote_result) {
            status = 'Processed'
            statusColor =
              'text-[var(--primary-10)] bg-[var(--primary-2)] border-[var(--primary-3)]'
            const summary = summarizeQuoteResult(
              requestData.quoteAgentResponse.quote_result,
              collectFormFields(workflow),
            )
            value = summary.title || '-'
          } else if (
            agentIsRunning(block, requestData, workflow) ||
            requestData?.stage === label
          ) {
            isRunning = true
            status = 'Processing'
            statusColor = 'text-orange-10 bg-orange-2 border-orange-3'
          }
        } else if (isDocGenBlock(block)) {
          status = 'Pending'
          statusColor = 'text-gray-10 bg-gray-2 border-gray-3'
          value = '-'
          const flowState = documentGenerateFlowState(
            requestData,
            block,
            workflow,
          )
          if (flowState === 'complete') {
            status = 'Completed'
            statusColor =
              'text-[var(--primary-10)] bg-[var(--primary-2)] border-[var(--primary-3)]'
            value = 'Document ready'
          } else if (flowState === 'running') {
            isRunning = true
            status = 'Processing'
            statusColor = 'text-orange-10 bg-orange-2 border-orange-3'
          }
        }

        if (isFailedAgentBlock(block, requestData, workflow)) {
          isRunning = false
          status = 'Failed'
          statusColor = 'text-red-11 bg-red-2 border-red-3'
          value = '-'
        }

        return (
          <div
            className='relative flex min-w-0 flex-1 cursor-default flex-col gap-1.5 overflow-hidden rounded-xl border border-gray-3 bg-surface p-2.5 text-left select-none'
            key={block.id}
          >
            <div className='flex w-full flex-wrap items-center justify-between gap-1'>
              <div
                className='flex shrink-0 items-center justify-center rounded p-1.5'
                style={{
                  backgroundColor: block.color
                    ? `${block.color}15`
                    : 'var(--gray-2)',
                  color: block.color || 'var(--gray-11)',
                }}
              >
                <Icon className='h-4 w-4' icon={iconName} />
              </div>
              <div
                className={cn(
                  'shrink-0 rounded-md border px-2 py-0.5 text-[9px] font-semibold tracking-wide',
                  statusColor,
                )}
              >
                {status}
              </div>
            </div>

            <div className='mt-0.5 flex w-full min-w-0 flex-col gap-0.5'>
              <span className='truncate text-[11px] leading-none font-semibold tracking-tight text-[var(--gray-11)]'>
                {label}
              </span>
              {isRunning ? (
                <div className='mt-1 h-4 w-4/5 animate-pulse rounded bg-gray-3' />
              ) : (
                <Tooltip
                  className='w-full max-w-full'
                  content={String(value || '')}
                  disabled={!value || value === '-'}
                >
                  <div className='w-full truncate text-[13px] leading-tight font-semibold text-[var(--gray-13)]'>
                    {value || '---'}
                  </div>
                </Tooltip>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default AgentSummaryBoxes

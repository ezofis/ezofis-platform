import type { Edge } from '@xyflow/react'
import { apInvoiceAgentNode } from '@/pages/dashboard/workflows/accounts-payable/utils/apInvoiceStep'
import { NODE_TOOL_TYPE } from './nodeToolTypes'
import { resolvePoSource } from './poSourceConfig'

/**
 * Turning an old AP AGENT step on the canvas into an AP Invoice agent step (Agent Builder, `ap-invoice`), the same
 * change AP setup makes with `toApInvoiceStep` on a saved workflow: same node id, place, label, people and routes;
 * the old AP settings are dropped and the agent node is set with the invoice fields mapped by label, each route wired
 * to its outcome, the AP result written and the PO master chosen (the table its PO master form was copied into).
 */

/** Settings of the old AP step that mean nothing to an agent step. */
const OLD_AP_KEYS = [
  'apAgent',
  'backOrderDetection',
  'connectorId',
  'duplicateDetection',
  'formId',
  'invoiceMaster',
  'invoiceType',
  'poMaster',
  'poMasterQbAccount',
  'poMasterSapAccount',
  'poMasterSourceType',
  'poMasterType',
  'poMatching',
  'resource',
  'thresholds',
  'weights',
]

/** Route action as the old AP step names it -> the AP Invoice outcome (same rules as the export). */
const outcomeOf = (action: string): null | string => {
  const norm = action.toUpperCase().replace(/[\s_-]+/g, ' ')
  if (norm.includes('DUPLICATE')) return 'DUPLICATE'
  if (norm.includes('NON INVOICE')) return 'NON_INVOICE'
  if (norm.includes('PARTIAL')) return 'PARTIALLY_MATCHED'
  if (norm.includes('NOT') || norm.includes('UNMATCH')) return 'NOT_MATCHED'
  if (norm.includes('MATCH')) return 'MATCHED'
  return null
}

/** Where the old step reads purchase orders. Only a master form can be moved, not QuickBooks or SAP. */
export const apPoSource = (data: Record<string, unknown>) => {
  const { formId, resource } = resolvePoSource(
    data,
    (data.apAgent as object | undefined) ?? {},
  )
  return { formId, isForm: String(resource).toUpperCase() === 'FORM' }
}

/** The step's outcome -> edge id map, from the routes leaving it. */
export const apOutcomes = (outgoing: Edge[]) => {
  const outcomes: Record<string, string> = {}
  outgoing.forEach((edge) => {
    const data = (edge.data || {}) as Record<string, unknown>
    const outcome = outcomeOf(String(data.action || data.proceedAction || ''))
    if (outcome && !outcomes[outcome]) outcomes[outcome] = edge.id
  })
  return outcomes
}

/** The node data of the step once it runs the AP Invoice agent. Does not change the input. */
export const toApInvoiceNodeData = (
  data: Record<string, unknown>,
  {
    agentSlug,
    formId,
    formPayload,
    outgoing,
    poMaster,
  }: {
    agentSlug?: string
    formId: number | string
    formPayload: unknown
    outgoing: Edge[]
    /** `table:<id>` the purchase orders were moved to. Empty: none yet. */
    poMaster: string
  },
) => {
  const next: Record<string, unknown> = { ...data }
  OLD_AP_KEYS.forEach((key) => delete next[key])
  return {
    ...next,
    agentNode: apInvoiceAgentNode({
      agentSlug,
      formId,
      formPayload,
      outcomes: apOutcomes(outgoing),
      poMaster,
    }),
    icon: 'lucide:bot',
    iconColor: '#7c3aed',
    subLabel: 'Run a published AI agent',
    toolType: NODE_TOOL_TYPE.AGENT,
  }
}

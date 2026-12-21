/*
 * The AP setup can build its AP step with the AP Invoice agent (Agent Builder, slug `ap-invoice`) instead of the old
 * AP AGENT. The template keeps its AP_AGENT block; `toApInvoiceStep` turns that block into an AGENT block with the
 * settings proven on nonprod: the 15 invoice fields mapped by label, the five outcomes wired to the template's
 * existing routes, the AP result written for the AP screens, the document filed, and the PO master chosen under
 * "Master data" (a table, `table:<id>`, or a master form id). The block keeps its id, position, label, users and groups, so the routes stay as they are.
 *
 * Used only when the tenant has the agent published (`hasApInvoiceAgent`) and the ERP is not QuickBooks (AP Invoice
 * reads purchase orders from a table or a form). Otherwise the setup builds the old AP AGENT exactly as before.
 */
import { agentBuilderApi } from '@/api/v6/agentBuilder'

export const AP_INVOICE_AGENT_SLUG = 'ap-invoice'

/** Matched Status options the AP Invoice step can write (a value outside the options sends the ticket to review). */
export const AP_INVOICE_STATUS_OPTIONS =
  'Matched,Partially Matched,Not Matched,Duplicate,Non-Invoice'

/** AP form field label -> AP Invoice output path. */
export const AP_INVOICE_FIELD_PATHS: Readonly<Record<string, string>> = {
  'Buyer': 'invoice.buyer',
  'Currency': 'invoice.currency',
  'Due Date': 'ap_due_date',
  'Invoice Amount': 'invoice.total',
  'Invoice Date': 'invoice.invoice_date_iso',
  'Invoice No': 'invoice.invoice_number',
  'Invoice Tax Amount': 'invoice.tax',
  'Matched Status': 'ap_label',
  'PO Amount': 'po.total',
  'PO Date': 'invoice.po_date',
  'PO Number': 'invoice.po_number',
  'Ship To Address': 'invoice.ship_to_address',
  'Supplier': 'invoice.vendor',
  'Supplier Address': 'invoice.vendor_address',
  'Terms': 'ap_terms_raw',
}

/** Agent outcome -> the template's route (`proceedAction`) out of the AP step. */
const OUTCOME_ACTIONS: Readonly<Record<string, string>> = {
  DUPLICATE: 'DUPLICATE',
  MATCHED: 'MATCHED',
  NON_INVOICE: 'NON-INVOICE',
  NOT_MATCHED: 'NOT MATCHED',
  PARTIALLY_MATCHED: 'PARTIALLY MATCHED',
}

/** Block settings of the old AP AGENT that mean nothing to an agent step (or would point it at the master form). */
const OLD_AP_KEYS = [
  'apAgent',
  'connectorId',
  'formId',
  'poMaster',
  'poMasterSourceType',
  'resource',
]

interface FormControl {
  id: string
  label: string
}

type Json = Record<string, unknown>

const asRecord = (v: unknown): Json =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {}

/** Every control (id + label) anywhere in a form payload, whatever its nesting. */
export const formControlsOf = (formPayload: unknown): FormControl[] => {
  const out: FormControl[] = []
  const walk = (node: unknown, depth: number) => {
    if (depth > 30 || !node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, depth + 1))
      return
    }
    const r = node as Json
    if (
      typeof r.id === 'string' &&
      typeof r.label === 'string' &&
      typeof r.type === 'string'
    ) {
      out.push({ id: r.id, label: r.label.trim() })
    }
    Object.values(r).forEach((v) => walk(v, depth + 1))
  }
  let root: unknown = formPayload
  const formJson = asRecord(formPayload).formJson
  if (typeof formJson === 'string') {
    try {
      root = JSON.parse(formJson)
    } catch {
      root = formPayload
    }
  } else if (formJson) {
    root = formJson
  }
  walk(root, 0)
  return out
}

/** The agent node of the AP Invoice step, as the workflow designer saves it. */
export const apInvoiceAgentNode = ({
  agentSlug = AP_INVOICE_AGENT_SLUG,
  formId,
  formPayload,
  outcomes,
  poMaster,
}: {
  agentSlug?: string
  formId: string | number
  formPayload: unknown
  outcomes: Record<string, string>
  /** `table:<id>`, or the id of a master form. */
  poMaster: string | number
}) => {
  const byLabel = new Map(formControlsOf(formPayload).map((c) => [c.label, c]))
  const mapping = Object.entries(AP_INVOICE_FIELD_PATHS).flatMap(
    ([label, path]) => {
      const control = byLabel.get(label)
      return control ? [{ controlJsonId: control.id, kind: 'field', path }] : []
    },
  )
  return {
    agentSlug,
    apResult: { enabled: true, fileDocument: true, path: 'ap_result' },
    display: {
      commentTemplate: 'AI Agent: {{outcome}} ({{confidence}}). {{summary}}',
      headlineAmountPath: 'invoice.total',
      insightPath: 'ai_insight',
      partyPath: 'invoice.vendor',
      projectPath: null,
      scorePath: 'confidence',
      showWithNext: true,
      summaryPath: 'reason',
      tabTitle: 'AP Agent',
    },
    form: { formId: String(formId), mapping },
    inputs: {
      attachments: 'all',
      fields: {},
      nodeNote: '',
      ocr: 'auto',
      steps: {},
    },
    outcomes,
    pinnedVersion: null,
    recordSources: poMaster ? { po_master: String(poMaster) } : {},
    runMode: 'auto',
    timeoutSec: 300,
    validatorOverrides: {},
    versionPolicy: 'latest',
    onFailed: {
      policy: 'route_to_review',
      ruleId: outcomes.NOT_MATCHED ?? null,
    },
  }
}

/**
 * The workflow payload with its AP_AGENT block turned into the AP Invoice agent step. A payload without an AP_AGENT
 * block is returned unchanged. Does not change the input.
 */
export const toApInvoiceStep = <T>(
  workflowPayload: T,
  {
    agentSlug,
    formId,
    formPayload,
    poMaster,
  }: {
    agentSlug?: string
    formId: string | number
    formPayload: unknown
    poMaster: string | number
  },
): T => {
  const payload = JSON.parse(JSON.stringify(workflowPayload)) as Json
  const blocks = Array.isArray(payload.blocks) ? (payload.blocks as Json[]) : []
  const block = blocks.find((b) => b?.type === 'AP_AGENT')
  if (!block) return payload as T

  const rules = Array.isArray(payload.rules) ? (payload.rules as Json[]) : []
  const routes = new Map(
    rules
      .filter((r) => r?.fromBlockId === block.id)
      .map((r) => [String(r.proceedAction ?? '').toUpperCase(), String(r.id)]),
  )
  const outcomes: Record<string, string> = {}
  Object.entries(OUTCOME_ACTIONS).forEach(([outcome, action]) => {
    const ruleId = routes.get(action)
    if (ruleId) outcomes[outcome] = ruleId
  })

  const settings = { ...asRecord(block.settings) }
  OLD_AP_KEYS.forEach((key) => delete settings[key])
  block.type = 'AGENT'
  block.settings = {
    ...settings,
    agentNode: apInvoiceAgentNode({
      agentSlug,
      formId,
      formPayload,
      outcomes,
      poMaster,
    }),
    toolType: 'agent',
  }
  return payload as T
}

/**
 * The AP Invoice agent this tenant has published: the one released by EZOFIS, else a copy made from it (`ap-invoice-2`).
 * Null when there is none. Any error counts as none.
 */
export const apInvoiceAgentSlug = async (): Promise<null | string> => {
  try {
    const slugs = (await agentBuilderApi.listAgents())
      .filter((a) => a.currentVersion !== null)
      .map((a) => a.slug)
    return (
      slugs.find((slug) => slug === AP_INVOICE_AGENT_SLUG) ??
      slugs.find((slug) => /^ap-invoice-\d+$/.test(slug)) ??
      null
    )
  } catch (err) {
    console.warn('Could not check for the AP Invoice agent:', err)
    return null
  }
}

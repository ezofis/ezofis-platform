import type { AgentVersionSummary } from '@/api/v6/agentBuilder'

export type AgentFormNoteMode = 'off' | 'on'

/**
 * Agent node settings, exactly as in
 * contracts/agent-builder/node-settings.schema.json (Blocks[].Settings.agentNode).
 * Stored on the canvas node as `node.data.agentNode` and written unchanged to
 * the block settings, so a saved workflow round-trips byte for byte.
 */
export interface AgentMappingColumn {
  columnJsonId: string
  path: string
}

export interface AgentMappingEntry {
  controlJsonId: string
  kind: 'field' | 'table'
  path: string
  columns?: AgentMappingColumn[]
}

export interface AgentNodeDisplay {
  [key: string]: unknown
  commentTemplate?: string
  headlineAmountPath?: string | null
  insightPath?: string
  partyPath?: string
  projectPath?: string
  /** Ticket view: how the result is drawn. 'quote-form' = the quote screen over the form the mapper wrote (default: the schema-driven view). */
  renderer?: 'default' | 'quote-form'
  scorePath?: string
  /** Ticket view: show this node's result inside the next Agent step's tab instead of its own tab. */
  showWithNext?: boolean
  summaryPath?: string
  tabTitle?: string
}

export interface AgentNodeSettings {
  agentSlug: string
  outcomes: Record<string, string>
  versionPolicy: 'latest' | 'pinned'
  /**
   * Optional, off unless enabled: also save the answer (or the object at `path`) as the ticket's AP result row for the AP screens.
   * `fileDocument`: also file the ticket's document with it (repository metadata, folder structure), as the AP agent does.
   */
  apResult?: { enabled: boolean; fileDocument?: boolean; path?: string }
  display?: AgentNodeDisplay
  form?: {
    formId: string
    mapping: AgentMappingEntry[]
    numberSeries?: {
      controlJsonId: string
      /** Numbers built from the series number, e.g. EST-0007 becomes EST-0007-Q2 on another control. */
      derived?: Array<{
        controlJsonId: string
        suffix: string
        whenEquals?: string
        whenPath: string
      }>
      name: string
    } | null
    protectedFields?: string[]
    skipCalculated?: boolean
  } | null
  inputs?: {
    attachments?: 'all' | string[]
    fields?: Record<string, string>
    /**
     * 'on': a ticket with no email gets its filled form answers as one extra file (Form.md) for the agent only.
     * 'off' (default, also when absent): never.
     */
    formNote?: AgentFormNoteMode
    nodeNote?: string
    /** 'auto' (default, also when absent): images and scanned PDF pages are read with OCR. 'off': text layer only. */
    ocr?: AgentOcrMode
    steps?: Record<string, string>
  }
  pinnedVersion?: number
  /** The agent's master name (e.g. `po_master`) -> the form id, or `table:<id>`, this step uses instead of the agent's own. */
  recordSources?: Record<string, string>
  runMode?: 'auto' | 'on_request'
  schemaVersion?: 1
  scoring?: {
    autoProceedAt?: number
    confidencePath?: string
    reviewBelow?: number
  } | null
  timeoutSec?: number
  validatorOverrides?: Record<string, 'error' | 'warn'>
  onFailed: {
    maxAttempts?: number
    policy: 'retry' | 'route_to_review' | 'stop'
    ruleId?: string
  }
}

export type AgentOcrMode = 'auto' | 'off'

export const DEFAULT_TIMEOUT_SEC = 300

/** OCR is on unless the node explicitly turned it off (older nodes have no setting and read with OCR). */
export const isOcrOn = (node: Pick<AgentNodeSettings, 'inputs'>): boolean =>
  node.inputs?.ocr !== 'off'

/** The form note is off unless the node turned it on (older nodes have no setting and keep their inputs). */
export const isFormNoteOn = (
  node: Pick<AgentNodeSettings, 'inputs'>,
): boolean => node.inputs?.formNote === 'on'

export const createAgentNode = (
  agentSlug = '',
  display?: AgentNodeDisplay,
): AgentNodeSettings => ({
  agentSlug,
  display,
  form: null,
  inputs: {
    attachments: 'all',
    fields: {},
    nodeNote: '',
    ocr: 'auto',
    steps: {},
  },
  outcomes: {},
  runMode: 'auto',
  scoring: null,
  timeoutSec: DEFAULT_TIMEOUT_SEC,
  validatorOverrides: {},
  versionPolicy: 'latest',
  onFailed: { maxAttempts: 2, policy: 'stop' },
})

/** The node's settings, or null when the node has none yet. */
export const readAgentNode = (data: unknown): AgentNodeSettings | null => {
  const raw = (data as { agentNode?: unknown } | undefined)?.agentNode
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as AgentNodeSettings
}

/** Drops empty optional keys so saved JSON stays within the schema. */
export const cleanAgentNode = (node: AgentNodeSettings): AgentNodeSettings => {
  const out: AgentNodeSettings = { ...node }
  if (out.versionPolicy !== 'pinned') delete out.pinnedVersion
  if (out.onFailed.policy === 'stop' && !out.onFailed.ruleId) {
    out.onFailed = { policy: 'stop' }
  }
  if (out.onFailed.policy !== 'retry') delete out.onFailed.maxAttempts
  if (out.recordSources && !Object.keys(out.recordSources).length) {
    delete out.recordSources
  }
  return out
}

/** Point one of the agent's masters at a form or a table (`table:<id>`) for this step, or back to the agent's own form (`null`). */
export const setRecordSource = (
  node: AgentNodeSettings,
  name: string,
  source: string | null,
): AgentNodeSettings => {
  const next = { ...(node.recordSources || {}) }
  if (source) next[name] = source
  else delete next[name]
  const out: AgentNodeSettings = { ...node, recordSources: next }
  if (!Object.keys(next).length) delete out.recordSources
  return out
}

// ---------------------------------------------------------------------------
// Form controls (mapping targets)
// ---------------------------------------------------------------------------

export interface FormControl {
  id: string
  label: string
  type: string
  calculated?: boolean
  columns?: Array<{ id: string; label: string; type: string }>
  required?: boolean
  table?: boolean
}

const DECORATIVE = new Set([
  'DIVIDER',
  'HEADING',
  'LABEL',
  'PARAGRAPH',
  'IMAGE',
  'BUTTON',
])

/** Fields and tables of a form definition (JSON object or string). */
export const extractFormControls = (formJson: unknown): FormControl[] => {
  let form = formJson as any
  if (typeof form === 'string') {
    try {
      form = JSON.parse(form)
    } catch {
      return []
    }
  }
  if (form && typeof form === 'object' && 'formJson' in form) {
    return extractFormControls(form.formJson)
  }
  const panels = [
    ...(Array.isArray(form?.panels) ? form.panels : []),
    ...(Array.isArray(form?.secondaryPanels) ? form.secondaryPanels : []),
  ]
  const seen = new Set<string>()
  const controls: FormControl[] = []
  panels.forEach((panel: any) => {
    ;(panel?.fields || []).forEach((field: any) => {
      const type = String(field?.type || 'SHORT_TEXT').toUpperCase()
      if (!field?.id || DECORATIVE.has(type)) return
      const id = String(field.id)
      if (seen.has(id)) return
      seen.add(id)
      const required = Boolean(
        field?.settings?.validation?.required ?? field?.required,
      )
      const base = {
        calculated: type === 'CALCULATED',
        id,
        label: String(field.label || field.name || id).trim(),
        required,
        type,
      }
      if (type === 'TABLE') {
        const cols = field?.settings?.specific?.tableColumns
        controls.push({
          ...base,
          columns: (Array.isArray(cols) ? cols : [])
            .filter((c: any) => c?.id || c?.name)
            .map((c: any) => ({
              id: String(c.id ?? c.name),
              label: String(c.label || c.name || c.id).trim(),
              type: String(c.type || 'SHORT_TEXT').toUpperCase(),
            })),
          table: true,
        })
      } else {
        controls.push(base)
      }
    })
  })
  return controls
}

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Offline suggestion used when the server one is unavailable: match output
 * properties to controls by label or id, and table columns the same way.
 * Controls already used and calculated fields are skipped.
 */
export const suggestMappingLocal = (
  properties: AgentVersionSummary['properties'],
  controls: FormControl[],
  existing: AgentMappingEntry[] = [],
): AgentMappingEntry[] => {
  const used = new Set(existing.map((m) => m.controlJsonId))
  const mappedPaths = new Set(existing.map((m) => m.path))
  const out: AgentMappingEntry[] = []
  properties.forEach((prop) => {
    if (mappedPaths.has(prop.path) || prop.kind === 'object') return
    const keys = [norm(prop.path), norm(prop.label)]
    const wantTable = prop.kind === 'array'
    const control = controls.find(
      (c) =>
        !used.has(c.id) &&
        !c.calculated &&
        Boolean(c.table) === wantTable &&
        (keys.includes(norm(c.label)) || keys.includes(norm(c.id))),
    )
    if (!control) return
    used.add(control.id)
    if (!wantTable) {
      out.push({ controlJsonId: control.id, kind: 'field', path: prop.path })
      return
    }
    const columns: AgentMappingColumn[] = []
    ;(prop.columns || []).forEach((col) => {
      const ckeys = [norm(col.path), norm(col.label)]
      const target = (control.columns || []).find(
        (c) =>
          !columns.some((x) => x.columnJsonId === c.id) &&
          (ckeys.includes(norm(c.label)) || ckeys.includes(norm(c.id))),
      )
      if (target) columns.push({ columnJsonId: target.id, path: col.path })
    })
    if (columns.length > 0) {
      out.push({
        columns,
        controlJsonId: control.id,
        kind: 'table',
        path: prop.path,
      })
    }
  })
  return out
}

// ---------------------------------------------------------------------------
// Validation (codes follow dotnet-endpoints.md mapping/validate)
// ---------------------------------------------------------------------------

export type AgentIssueCode =
  | 'missing_agent'
  | 'missing_failure_route'
  | 'invalid_input'
  | 'missing_form'
  | 'pinned_version_missing'
  | 'scoring_thresholds_inverted'
  | 'unknown_control'
  | 'unknown_output_path'
  | 'unknown_rule_id'
  | 'unmapped_required_field'
  | 'unrouted_outcome'

export interface AgentNodeIssue {
  code: AgentIssueCode
  message: string
  path: string
  severity: 'error' | 'warning'
}

export interface AgentValidationContext {
  /** Outgoing rule (edge) ids of this node. */
  ruleIds: string[]
  /** Controls of the mapped form, when loaded. */
  controls?: FormControl[]
  /** Summary of the selected agent version, when loaded. */
  summary?: AgentVersionSummary | null
}

/**
 * An agent whose answer has an AP result (AP Invoice) feeds the AP screens: Decision Details, the AP list columns, the upload page with
 * the sample invoices, and the document filing. A step on such an agent turns it on by default (`apResult`), unless someone switched it
 * off on purpose (`enabled: false` is kept). Null when nothing changes.
 */
export const defaultApResult = (
  node: AgentNodeSettings,
  apResultPath?: string,
): AgentNodeSettings['apResult'] | null =>
  apResultPath && node.apResult === undefined
    ? { enabled: true, fileDocument: true, path: apResultPath }
    : null

const entriesOf = (rec?: Record<string, string>) => Object.entries(rec || {})

export const validateAgentNode = (
  node: AgentNodeSettings | null,
  ctx: AgentValidationContext,
): AgentNodeIssue[] => {
  const issues: AgentNodeIssue[] = []
  const add = (
    code: AgentIssueCode,
    path: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => issues.push({ code, message, path, severity })

  if (!node || !node.agentSlug) {
    add('missing_agent', 'agentSlug', 'Pick the agent this step runs.')
    return issues
  }
  const rules = new Set(ctx.ruleIds)

  if (node.versionPolicy === 'pinned' && !node.pinnedVersion) {
    add('pinned_version_missing', 'pinnedVersion', 'Choose the pinned version.')
  }

  const outcomes = node.outcomes || {}
  if (Object.keys(outcomes).length === 0 && !ctx.summary) {
    add('unrouted_outcome', 'outcomes', 'Route at least one agent outcome.')
  }
  Object.entries(outcomes).forEach(([outcome, ruleId]) => {
    if (!rules.has(ruleId)) {
      add(
        'unknown_rule_id',
        `outcomes.${outcome}`,
        `Outcome ${outcome} points to a route that no longer exists.`,
      )
    }
  })
  ;(ctx.summary?.outcomes || []).forEach(({ outcome }) => {
    if (!outcomes[outcome]) {
      add(
        'unrouted_outcome',
        `outcomes.${outcome}`,
        `Outcome ${outcome} has no route.`,
        node.onFailed?.policy === 'route_to_review' ? 'warning' : 'error',
      )
    }
  })

  const failed = node.onFailed
  if (failed?.policy === 'route_to_review') {
    if (!failed.ruleId) {
      add(
        'missing_failure_route',
        'onFailed.ruleId',
        'Choose the review route used when the agent fails.',
      )
    } else if (!rules.has(failed.ruleId)) {
      add(
        'unknown_rule_id',
        'onFailed.ruleId',
        'The failure route no longer exists.',
      )
    }
  } else if (failed?.policy === 'retry' && failed.ruleId) {
    if (!rules.has(failed.ruleId)) {
      add(
        'unknown_rule_id',
        'onFailed.ruleId',
        'The route used after retries no longer exists.',
      )
    }
  }

  entriesOf(node.inputs?.fields).forEach(([key, source]) => {
    if (!key.trim() || !/^(ticket|form)\.[A-Za-z0-9_.\-]+$/.test(source)) {
      add(
        'invalid_input',
        `inputs.fields.${key}`,
        `Input "${key || '(unnamed)'}" needs a name and a source.`,
      )
    }
  })
  entriesOf(node.inputs?.steps).forEach(([key, stepId]) => {
    if (!key.trim() || !stepId) {
      add(
        'invalid_input',
        `inputs.steps.${key}`,
        `Earlier step "${key || '(unnamed)'}" needs a name and a step.`,
      )
    }
  })

  const sc = node.scoring
  if (
    sc &&
    typeof sc.autoProceedAt === 'number' &&
    typeof sc.reviewBelow === 'number' &&
    sc.autoProceedAt < sc.reviewBelow
  ) {
    add(
      'scoring_thresholds_inverted',
      'scoring',
      'Auto-proceed threshold must be at or above the review threshold.',
    )
  }

  if (node.form) {
    const controls = ctx.controls
    const props = ctx.summary?.properties
    node.form.mapping.forEach((entry, i) => {
      if (!entry.path || !entry.controlJsonId) {
        add(
          'unknown_control',
          `form.mapping[${i}]`,
          'A mapping row is missing its output or its form control.',
        )
        return
      }
      if (controls) {
        const control = controls.find((c) => c.id === entry.controlJsonId)
        if (!control) {
          add(
            'unknown_control',
            `form.mapping[${i}]`,
            `${entry.path} is mapped to a control that is not on the form.`,
          )
        } else if (entry.kind === 'table') {
          ;(entry.columns || []).forEach((col, j) => {
            if (!control.columns?.some((c) => c.id === col.columnJsonId)) {
              add(
                'unknown_control',
                `form.mapping[${i}].columns[${j}]`,
                `Column ${col.path} is mapped to a column that is not in the table.`,
              )
            }
          })
        }
      }
      if (props && !props.some((p) => p.path === entry.path)) {
        add(
          'unknown_output_path',
          `form.mapping[${i}]`,
          `${entry.path} is not an output of this agent version.`,
          'warning',
        )
      }
    })
    if (controls) {
      const mapped = new Set(node.form.mapping.map((m) => m.controlJsonId))
      controls
        .filter((c) => c.required && !c.calculated && !mapped.has(c.id))
        .forEach((c) =>
          add(
            'unmapped_required_field',
            `form.mapping`,
            `Required field "${c.label}" is not filled by this agent.`,
            'warning',
          ),
        )
    }
  }
  return issues
}

export const hasAgentErrors = (issues: AgentNodeIssue[]) =>
  issues.some((i) => i.severity === 'error')

import type { Edge, Node } from '@xyflow/react'
import { create } from 'zustand'
import {
  type BusinessHours,
  normalizeBusinessHours,
} from '../utils/businessHours'
import { importWorkflow } from '../utils/importWorkflow'
import {
  type KanbanCardSetting,
  parseKanbanSettings,
} from '../utils/kanbanSettings'
import {
  type ListReportButton,
  parseListReportButtons,
} from '../utils/listReportButtons'
import {
  EMPTY_MULTI_FORM,
  type MultiFormSettings,
  parseMultiFormSettings,
  requestTitleFieldsOf,
  type RequestTitleMode,
  requestTitleModeOf,
} from '../utils/multiForm'
import { isShowFormOnInitiate } from '../utils/showFormOnInitiate'
import { normalizeSlaSettings, type SlaSettings } from '../utils/slaSettings'
import {
  isFilledValue,
  type WorkflowValidationErrors,
} from '../utils/validateWorkflowSettings'
import { normalizeWorkflowUserIds } from '../utils/workflowRoles'

export type PrefixSegment = { id: string; key: string; value: string | number }

// A user-named Requests-page tab. Only the first 3 entries (by position)
// are wired to real data today - position 0/1/2 map to the workflow's
// Inbox/Sent/Completed (or Invoices/Exceptions/Processed for AP) buckets
// regardless of what they're labelled; anything past index 2 has no data
// source yet and renders empty on the Requests page.
export type RequestTabConfig = { id: string; label: string; nodeIds?: string[] }

type AddMenuState = {
  /** Add the new step as a branch: a new route from this step, nothing removed. */
  branch?: { edgeData: Record<string, unknown>; sourceId: string } | null
  edgeId: string | null
  isOpen: boolean
  nodeId: string | null
  position: { x: number; y: number } | null
}

const defaultPrefixSegments: PrefixSegment[] = [
  { id: '1', key: 'seperator', value: '-' },
  { id: '2', key: 'prefix', value: 'REQ' },
  { id: '3', key: 'autoIncrement', value: 1 },
]

const KNOWN_PREFIX_KEYS = new Set([
  'seperator',
  'reset',
  'prefix',
  'year',
  'month',
  'formColumn',
  'currentDate',
  'autoIncrement',
])

const migrateLegacyPrefix = (raw: unknown): PrefixSegment[] => {
  if (typeof raw !== 'string' || !raw) return defaultPrefixSegments
  try {
    const parsed = JSON.parse(raw)
    // Data saved under an unrecognized/older segment shape (e.g. the
    // pre-migration `{id, type, value}` format) has no usable `key` -
    // treat it the same as "no setting saved" rather than rendering
    // blank rows.
    if (
      Array.isArray(parsed) &&
      parsed.length &&
      parsed.some((s) => KNOWN_PREFIX_KEYS.has(s?.key))
    ) {
      return parsed
    }
    return defaultPrefixSegments
  } catch {
    return [
      { id: '1', key: 'seperator', value: '-' },
      { id: '2', key: 'reset', value: 'year' },
      { id: '3', key: 'prefix', value: raw },
      { id: '4', key: 'autoIncrement', value: 1 },
    ]
  }
}

type Store = {
  activeEdgeId: string | null
  activeNodeId: string | null
  addMenu: AddMenuState
  /** Business hours for SLA deadlines (`settings.general.slaSettings`); null = calendar time. */
  businessHours: BusinessHours | null
  /** User ids saved as `settings.general.coordinator`. */
  coordinators: string[]
  folder: number | null
  form: number | null
  initiateUsing: string
  isBuilderOpen: boolean
  isPanelOpen: boolean
  isRunningTest: boolean
  isSettingsOpen: boolean
  kanbanSettings: KanbanCardSetting[]
  /** `settings.general.listReportButtons`: report buttons on this workflow's request list. */
  listReportButtons: ListReportButton[]
  loadedEdges: Edge[] | null
  loadedNodes: Node[] | null
  /** `settings.general.multiForm`: the workflow uses more than one form. Disabled = the one-form flow. */
  multiForm: MultiFormSettings
  prefixSegments: PrefixSegment[]
  previewValues: string[]
  requestTabs: RequestTabConfig[]
  requestTitleField: string | null
  /** Request title fields in order; the first one with a value is used. `requestTitleField` is the first. */
  requestTitleFields: string[]
  requestTitleMode: RequestTitleMode
  /** Set when a save is blocked by SLA validation, so SLA editors show errors. */
  /** The workflow as last opened or saved (workflowSnapshot); null until it has loaded. Back asks to save when it differs. */
  savedSnapshot: null | string
  selectedEdge: Edge | null
  selectedNode: Node | null
  /** The tab Workflow settings opens on (`openSettings('number')`); null = General. */
  settingsTab: null | string
  settingsValidationErrors: WorkflowValidationErrors | null
  /** `settings.general.showFormOnInitiate`: a Document & Form workflow also offers "Use form" on New Submission. */
  showFormOnInitiate: boolean
  showSlaErrors: boolean
  /** Workflow-level resolution SLA (`settings.SlaSettings`); null = none. */
  slaSettings: null | SlaSettings
  /** User ids saved as `settings.general.superuser`: they get every open request in their inbox. */
  superusers: string[]
  workflowDescription: string
  workflowId: number | null
  workflowName: string
  /** Short label for the workflow; defaults to the name's first word. */
  workflowShortName: string
  workflowStatus: 'draft' | 'published'
  closeAddMenu: () => void
  closeBuilder: () => void
  closePanel: () => void
  closeSettings: () => void
  loadLegacyWorkflow: (legacyJson: any, apiData?: any) => void
  openAddMenu: (position: { x: number; y: number }, edgeId: string) => void
  openBranchMenu: (
    position: { x: number; y: number },
    sourceId: string,
    edgeData: Record<string, unknown>,
  ) => void
  openChangeMenu: (position: { x: number; y: number }, nodeId: string) => void
  openSettings: (tab?: string) => void
  resetWorkflow: () => void
  selectEdge: (edge: Edge | null) => void
  selectNode: (node: Node | null) => void
  setActiveEdge: (edgeId: string | null) => void
  setActiveNode: (nodeId: string | null) => void
  setBusinessHours: (hours: BusinessHours | null) => void
  setCoordinators: (userIds: string[]) => void
  setFolder: (value: number | null) => void
  setForm: (value: number | null) => void
  setInitiateUsing: (value: string) => void
  setKanbanSettings: (cards: KanbanCardSetting[]) => void
  setListReportButtons: (buttons: ListReportButton[]) => void
  /** Also keeps `form` on the first connected form, so code that reads the workflow's form still finds one. */
  setMultiForm: (value: MultiFormSettings) => void
  setPrefixSegments: (segments: PrefixSegment[]) => void
  setPreviewValues: (values: string[]) => void
  setRequestTabs: (tabs: RequestTabConfig[]) => void
  setRequestTitleField: (field: string | null) => void
  setRequestTitleFields: (fields: string[]) => void
  setRequestTitleMode: (mode: RequestTitleMode) => void
  setSavedSnapshot: (snapshot: null | string) => void
  setSettingsValidationErrors: (errors: WorkflowValidationErrors | null) => void
  setShowFormOnInitiate: (show: boolean) => void
  setShowSlaErrors: (show: boolean) => void
  setSlaSettings: (settings: null | SlaSettings) => void
  setSuperusers: (userIds: string[]) => void
  setWorkflowDescription: (description: string) => void
  setWorkflowId: (id: number | null) => void
  setWorkflowName: (name: string) => void
  setWorkflowShortName: (shortName: string) => void
  setWorkflowStatus: (status: 'draft' | 'published') => void
  startTestRun: () => void
  stopTestRun: () => void
}

const useWorkflowStore = create<Store>()((set) => ({
  activeEdgeId: null,
  activeNodeId: null,
  addMenu: {
    branch: null,
    edgeId: null,
    isOpen: false,
    nodeId: null,
    position: null,
  },
  businessHours: null,
  coordinators: [],
  folder: null,
  form: null,
  initiateUsing: 'document-form',
  isBuilderOpen: false,
  isPanelOpen: false,
  isRunningTest: false,
  isSettingsOpen: false,
  kanbanSettings: [],
  listReportButtons: [],
  loadedEdges: null,
  loadedNodes: null,
  multiForm: EMPTY_MULTI_FORM,
  prefixSegments: defaultPrefixSegments,
  previewValues: [],
  requestTabs: [],
  requestTitleField: null,
  requestTitleFields: [],
  requestTitleMode: 'FIRST',
  savedSnapshot: null,
  selectedEdge: null,
  selectedNode: null,
  showFormOnInitiate: false,
  showSlaErrors: false,
  slaSettings: null,
  superusers: [],
  workflowDescription: '',
  workflowId: null,
  workflowName: `Workflow - ${new Date()
    .toLocaleString('en-US', {
      day: '2-digit',
      hour: '2-digit',
      hour12: true,
      minute: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
    .replace(',', '')
    .replace(/\//g, '-')}`,
  workflowShortName: '',
  workflowStatus: 'draft',
  closeAddMenu: () =>
    set((state) => ({
      addMenu: {
        ...state.addMenu,
        branch: null,
        edgeId: null,
        isOpen: false,
        nodeId: null,
      },
    })),
  closeBuilder: () => set({ isBuilderOpen: false }),
  closePanel: () =>
    set({ isPanelOpen: false, selectedEdge: null, selectedNode: null }),
  closeSettings: () => set({ isSettingsOpen: false }),
  // ... rest of the functions (will be updated below in TargetContent range)
  loadLegacyWorkflow: (legacyJson: any, apiData?: any) => {
    const { edges, nodes } = importWorkflow(legacyJson)

    const prefixSegments = migrateLegacyPrefix(
      legacyJson.settings?.general?.processNumberPrefix,
    )

    let previewValues: string[] = []
    try {
      const rawPreviewValues = legacyJson.settings?.general?.previewValues
      previewValues = Array.isArray(rawPreviewValues)
        ? rawPreviewValues
        : typeof rawPreviewValues === 'string'
          ? JSON.parse(rawPreviewValues)
          : []
    } catch {
      previewValues = []
    }

    let requestTabs: RequestTabConfig[] = []
    try {
      const rawRequestTabs = legacyJson.settings?.general?.requestTabs
      const parsed = Array.isArray(rawRequestTabs)
        ? rawRequestTabs
        : typeof rawRequestTabs === 'string'
          ? JSON.parse(rawRequestTabs)
          : []
      requestTabs = Array.isArray(parsed)
        ? parsed
            .map((entry, index): RequestTabConfig | null => {
              const label = String(entry?.label ?? '').trim()
              if (!label) return null
              const nodeIds = Array.isArray(entry?.nodeIds)
                ? entry.nodeIds.map(String).filter(Boolean)
                : []
              return {
                id: String(entry?.id ?? `tab-${index + 1}`),
                label,
                nodeIds,
              }
            })
            .filter((tab): tab is RequestTabConfig => tab !== null)
        : []
    } catch {
      requestTabs = []
    }

    const listReportButtons = parseListReportButtons(
      legacyJson.settings?.general?.listReportButtons,
    )

    const rawStatus =
      apiData?.publishOption ||
      apiData?.status ||
      legacyJson.settings?.publish?.publishOption

    const isPublished =
      String(rawStatus).toUpperCase() === 'PUBLISHED' ||
      rawStatus === 1 ||
      rawStatus === '1'

    const workflowName =
      legacyJson.settings?.general?.name ||
      legacyJson.name ||
      apiData?.name ||
      'Imported Workflow'
    const workflowShortName = String(
      legacyJson.settings?.general?.shortName ?? '',
    )
    const workflowDescription =
      legacyJson.settings?.general?.description ||
      legacyJson.description ||
      apiData?.description ||
      ''

    const rawFolder =
      legacyJson.settings?.general?.initiateUsing?.repositoryId ??
      apiData?.repositoryId
    const rawForm =
      legacyJson.settings?.general?.initiateUsing?.formId ?? apiData?.formId

    set({
      businessHours: normalizeBusinessHours(
        legacyJson.settings?.general?.slaSettings,
      ),
      coordinators: normalizeWorkflowUserIds(
        legacyJson.settings?.general?.coordinator,
      ),
      folder: isFilledValue(rawFolder)
        ? typeof rawFolder === 'number'
          ? rawFolder
          : Number(rawFolder) || rawFolder
        : null,
      form: isFilledValue(rawForm)
        ? typeof rawForm === 'number'
          ? rawForm
          : Number(rawForm) || rawForm
        : null,
      initiateUsing:
        legacyJson.settings?.general?.initiateUsing?.type || 'document-form',
      kanbanSettings: parseKanbanSettings(
        legacyJson.settings?.general?.kanbanSettings,
      ),
      listReportButtons,
      loadedEdges: edges,
      loadedNodes: nodes,
      multiForm: parseMultiFormSettings(
        legacyJson.settings?.general?.multiForm,
      ),
      prefixSegments,
      previewValues,
      requestTabs,
      requestTitleField:
        requestTitleFieldsOf(legacyJson.settings?.general)[0] ?? null,
      requestTitleFields: requestTitleFieldsOf(legacyJson.settings?.general),
      requestTitleMode: requestTitleModeOf(legacyJson.settings?.general),
      showFormOnInitiate: isShowFormOnInitiate(
        legacyJson.settings?.general?.showFormOnInitiate,
      ),
      slaSettings: normalizeSlaSettings(
        legacyJson.settings?.SlaSettings,
        'workflow',
      ),
      superusers: normalizeWorkflowUserIds(
        legacyJson.settings?.general?.superuser,
      ),
      workflowDescription,
      workflowId: legacyJson.id || apiData?.id || null,
      workflowName,
      workflowShortName,
      workflowStatus: isPublished ? 'published' : 'draft',
    })
  },
  openAddMenu: (position, edgeId) =>
    set({ addMenu: { edgeId, isOpen: true, nodeId: null, position } }),
  openBranchMenu: (position, sourceId, edgeData) =>
    set({
      addMenu: {
        branch: { edgeData, sourceId },
        edgeId: null,
        isOpen: true,
        nodeId: null,
        position,
      },
    }),
  openChangeMenu: (position, nodeId) =>
    set({ addMenu: { edgeId: null, isOpen: true, nodeId, position } }),
  openSettings: (tab) =>
    set({
      isPanelOpen: false,
      isSettingsOpen: true,
      selectedEdge: null,
      selectedNode: null,
      showSlaErrors: false,
      settingsTab: tab ?? null,
    }),
  resetWorkflow: () =>
    set({
      businessHours: null,
      coordinators: [],
      folder: null,
      form: null,
      initiateUsing: 'document-form',
      kanbanSettings: [],
      listReportButtons: [],
      loadedEdges: null,
      loadedNodes: null,
      multiForm: EMPTY_MULTI_FORM,
      prefixSegments: defaultPrefixSegments,
      previewValues: [],
      requestTabs: [],
      requestTitleField: null,
      requestTitleFields: [],
      requestTitleMode: 'FIRST',
      savedSnapshot: null,
      selectedEdge: null,
      selectedNode: null,
      showFormOnInitiate: false,
      slaSettings: null,
      superusers: [],
      workflowDescription: '',
      workflowId: null,
      workflowName: `Workflow - ${new Date()
        .toLocaleString('en-US', {
          day: '2-digit',
          hour: '2-digit',
          hour12: true,
          minute: '2-digit',
          month: '2-digit',
          year: 'numeric',
        })
        .replace(',', '')
        .replace(/\//g, '-')}`,
      workflowShortName: '',
      workflowStatus: 'draft',
      settingsValidationErrors: null,
    }),
  selectEdge: (edge) =>
    set({
      isPanelOpen: !!edge,
      isSettingsOpen: false,
      selectedEdge: edge,
      selectedNode: null,
    }),
  selectNode: (node) =>
    set({
      isPanelOpen: !!node,
      isSettingsOpen: false,
      selectedEdge: null,
      selectedNode: node,
      showSlaErrors: false,
    }),
  startTestRun: () => set({ isRunningTest: true }),
  stopTestRun: () =>
    set({ activeEdgeId: null, activeNodeId: null, isRunningTest: false }),
  setActiveEdge: (edgeId) => set({ activeEdgeId: edgeId }),
  setActiveNode: (nodeId) => set({ activeNodeId: nodeId }),
  setBusinessHours: (businessHours) => set({ businessHours }),
  setCoordinators: (coordinators) => set({ coordinators }),
  setFolder: (value) => set({ folder: value }),
  setForm: (value) => set({ form: value }),
  setInitiateUsing: (value) => set({ initiateUsing: value }),
  setKanbanSettings: (cards) => set({ kanbanSettings: cards }),
  setListReportButtons: (buttons) => set({ listReportButtons: buttons }),
  setMultiForm: (value) =>
    set(() => {
      const first = value.enabled ? value.forms[0]?.formId : undefined
      if (!first) return { multiForm: value }
      // Legacy numeric ids stay numbers, like the Form picker sets them.
      const asNumber = Number(first)
      const form =
        Number.isFinite(asNumber) && String(asNumber) === first
          ? asNumber
          : (first as unknown as number)
      return { form, multiForm: value }
    }),
  setPrefixSegments: (segments) => set({ prefixSegments: segments }),
  setPreviewValues: (values) => set({ previewValues: values }),
  setRequestTabs: (tabs) => set({ requestTabs: tabs }),
  setRequestTitleField: (field) =>
    set({ requestTitleField: field, requestTitleFields: field ? [field] : [] }),
  setRequestTitleFields: (fields) =>
    set({ requestTitleField: fields[0] ?? null, requestTitleFields: fields }),
  setRequestTitleMode: (mode) => set({ requestTitleMode: mode }),
  setSavedSnapshot: (snapshot) => set({ savedSnapshot: snapshot }),
  setSettingsValidationErrors: (errors) =>
    set({ settingsValidationErrors: errors }),
  setShowFormOnInitiate: (showFormOnInitiate) => set({ showFormOnInitiate }),
  setShowSlaErrors: (showSlaErrors) => set({ showSlaErrors }),
  setSlaSettings: (slaSettings) => set({ slaSettings }),
  setSuperusers: (superusers) => set({ superusers }),
  settingsTab: null,
  settingsValidationErrors: null,
  setWorkflowDescription: (description) =>
    set({ workflowDescription: description }),
  setWorkflowId: (workflowId) => set({ workflowId }),
  setWorkflowName: (name) => set({ workflowName: name }),
  setWorkflowShortName: (shortName) => set({ workflowShortName: shortName }),
  setWorkflowStatus: (status) => set({ workflowStatus: status }),
}))

export default useWorkflowStore

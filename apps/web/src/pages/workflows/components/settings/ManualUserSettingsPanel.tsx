import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import { getGroups, getUsers } from '@/api/v6/user'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import showToast from '@/components/base/toast/showToast'
import { hasNoEmailOptions } from '@/pages/workflows/utils/dynamicUserFields'
import {
  getNodeToolType,
  NODE_TOOL_TYPE,
} from '@/pages/workflows/utils/nodeToolTypes'
import {
  firstSlaError,
  isEndNode,
  isSlaEscalationTarget,
  type SlaSettings,
  validateSlaSettings,
} from '@/pages/workflows/utils/slaSettings'
import useDefaultSectionOpen from '@/pages/workflows/utils/useDefaultSectionOpen'
import { normalizeInitiateUsing } from '@/pages/workflows/utils/validateWorkflowSettings'
import cn from '@/utils/cn'
import type { PanelChrome, PanelIssue, PanelTab } from '../panel-shell/types'
import type {
  HumanTaskIssueCode,
  HumanTaskTab,
} from './manual-user/humanTaskIssues'
import type { PanelOption } from './manual-user/securityPanels'
import { useSamplePreviewOn } from '../../stores/useSamplePreviewStore'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { SamplePreviewSwitch } from '../agent/SamplePreviews'
import NodePanelShell from '../panel-shell/NodePanelShell'
import PanelCard from '../panel-shell/PanelCard'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'
import SLAConfiguration from './common/SLAConfiguration'
import EmailTicketSettings from './EmailTicketSettings'
import AiHelpPreview from './manual-user/AiHelpPreview'
import ApprovalRuleCards from './manual-user/ApprovalRuleCards'
import AssigneePicker, { AddWhoButton } from './manual-user/AssigneePicker'
import ChecklistTab from './manual-user/ChecklistTab'
import EmailOwnerPreview from './manual-user/EmailOwnerPreview'
import FieldAccessGrid from './manual-user/FieldAccessGrid'
import GeneralTab, {
  ForwardingOptions,
  ForwardingSwitch,
  OutputRows,
  RequirementRows,
} from './manual-user/GeneralTab'
import {
  getDynamicUserFieldProblem,
  getHumanTaskIssues,
  hasActionsSetUp,
  hasAfterSetUp,
} from './manual-user/humanTaskIssues'
import RequestNumberPreview from './manual-user/RequestNumberPreview'
import SecurityTab from './manual-user/SecurityTab'
import StartEmailCard from './manual-user/StartEmailCard'
import StartSourceCard from './manual-user/StartSourceCard'
import WorkflowInitiatorTab, {
  type SourceFieldOption,
} from './manual-user/WorkflowInitiatorTab'

// Layout-only fields hold no value, so they can never name an assignee.
const DISPLAY_ONLY_TYPES = new Set(['DIVIDER', 'HEADING', 'LABEL', 'PARAGRAPH'])

const PDF_TEMPLATE_PLACEHOLDER = `{
  "name": "",
  "fields": []
}`

const toTemplateJsonString = (value: unknown): string => {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return value
    }
  }
  if (value && typeof value === 'object') {
    return JSON.stringify(value, null, 2)
  }
  return ''
}

/** The card "Fix it" scrolls to for each issue; every People issue goes to "Who". */
const ISSUE_SPOTS: Partial<Record<HumanTaskIssueCode, string>> = {
  noRoutes: 'routes',
  pdfTemplateInvalid: 'pdfTemplate',
  sla: 'deadline',
  subWorkflowMissing: 'subWorkflow',
}

export default function ManualUserSettingsPanel({
  chrome,
  node: initialNode,
}: {
  /** Given by the builder to draw the step in the tabbed panel shell. */
  chrome?: PanelChrome
  node?: Node
}) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
  const liveEdges = useEdges()
  const formId = useWorkflowStore((state) => state.form)
  const showSlaErrors = useWorkflowStore((state) => state.showSlaErrors)

  const { data: userResponse } = useQuery({
    queryFn: getUsers,
    queryKey: ['v6-users'],
  })
  const userData = userResponse?.data

  const { data: groupResponse } = useQuery({
    queryFn: getGroups,
    queryKey: ['v6-groups'],
  })
  const groupData = groupResponse?.data

  const userOptions: Option[] = useMemo(() => {
    const users = userData as any[]
    if (!users || !Array.isArray(users)) return []
    return users.map((u: any) => {
      const name =
        u.value ||
        u.name ||
        (u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : null) ||
        u.loginName ||
        u.displayName ||
        u.email ||
        'Unknown User'
      // Shown under the name in the pickers, so two people with one name can be told apart.
      const email = String(u.email || u.loginName || '')
      return {
        id: String(u.id || u.value),
        name: String(name),
        ...(email.includes('@') && email !== name ? { detail: email } : {}),
      }
    })
  }, [userData])

  const groupOptions: Option[] = useMemo(() => {
    const groups = groupData as any[]
    if (!groups || !Array.isArray(groups)) return []
    return groups.map((g: any) => {
      const id = g.groupId ?? g.id ?? g.value
      return {
        id: String(id),
        name: String(g.groupName || g.name || g.value || `Group ${id}`),
      }
    })
  }, [groupData])

  // Options for form fields, used by document generation, mandatory fields,
  // dynamic-user routing, and per-user access rules.
  const [fieldOptions, setFieldOptions] = useState<Option[]>([])
  const previewOn = useSamplePreviewOn()
  const workflowId = useWorkflowStore((s) => s.workflowId)
  // Fields that hold a value (tables with their columns), for "Start a
  // sub-workflow from a field".
  const [sourceFieldOptions, setSourceFieldOptions] = useState<
    SourceFieldOption[]
  >([])
  // Form panels (sections) and their fields, so Security rules can pick a whole panel.
  const [panelOptions, setPanelOptions] = useState<PanelOption[]>([])
  // The subset of fields that can hold assignee emails, for dynamic-user routing.
  const [emailFieldOptions, setEmailFieldOptions] = useState<Option[]>([])
  const [noEmailOptionFieldIds, setNoEmailOptionFieldIds] = useState<string[]>(
    [],
  )
  useEffect(() => {
    if (!formId) {
      setFieldOptions([])
      setPanelOptions([])
      setEmailFieldOptions([])
      setNoEmailOptionFieldIds([])
      return
    }
    let cancelled = false
    const loadFields = async () => {
      try {
        const response = await requestApi.getForm(formId)
        if (!response?.formJson) return
        const form =
          typeof response.formJson === 'string'
            ? JSON.parse(response.formJson)
            : response.formJson
        const panels = [...(form.panels || []), ...(form.secondaryPanels || [])]
        const options: Option[] = []
        const panelList: PanelOption[] = []
        const emailOptions: Option[] = []
        const noEmailOptionIds: string[] = []
        const sources: SourceFieldOption[] = []
        panels.forEach((panel: any, panelIndex: number) => {
          const fieldIds: string[] = []
          ;(panel?.fields || []).forEach((field: any) => {
            if (field.type === 'DIVIDER') return
            // Keyed by field.id to match how the Requests overview reads
            // form data (WorkflowFormRenderer/FieldRenderer key formModel
            // and onFieldChange by field.id, not field.name).
            const option = {
              id: String(field.id),
              name: field.label || field.type,
            }
            options.push(option)
            const isTable = ['TABLE', 'DYNAMIC_TABLE'].includes(
              String(field.type),
            )
            if (
              isTable ||
              !DISPLAY_ONLY_TYPES.has(String(field.type || '').toUpperCase())
            ) {
              sources.push({
                ...option,
                columns: isTable
                  ? (field.settings?.specific?.tableColumns || []).map(
                      (c: any) => ({
                        id: String(c.id),
                        name: c.name || c.label || c.id,
                      }),
                    )
                  : [],
                isTable,
              })
            }
            // Dynamic User lists every field that holds a value, hidden ones
            // included: a hidden or plain text field can carry the email too.
            if (
              !DISPLAY_ONLY_TYPES.has(String(field.type || '').toUpperCase())
            ) {
              emailOptions.push(option)
              if (hasNoEmailOptions(field)) noEmailOptionIds.push(option.id)
            }
            fieldIds.push(String(field.id))
          })
          if (fieldIds.length > 0) {
            panelList.push({
              fieldIds,
              id: String(panel?.id ?? `panel_${panelIndex}`),
              name: panel?.settings?.title || `Section ${panelIndex + 1}`,
            })
          }
        })
        if (!cancelled) {
          setFieldOptions(options)
          setSourceFieldOptions(sources)
          setPanelOptions(panelList)
          setEmailFieldOptions(emailOptions)
          setNoEmailOptionFieldIds(noEmailOptionIds)
        }
      } catch {
        // ignore - field pickers just stay empty
      }
    }
    loadFields()
    return () => {
      cancelled = true
    }
  }, [formId])

  // Find matching node in the live nodes array to ensure reactivity
  const currentNode = initialNode
    ? liveNodes.find((n) => n.id === initialNode.id) || initialNode
    : null
  const nodeData = (currentNode?.data || {}) as Record<string, any>

  // Other Manual User nodes on the canvas, for "Acted Activity" routing
  const actorNodeOptions: Option[] = useMemo(
    () =>
      liveNodes
        .filter((n) => {
          if (n.id === currentNode?.id) return false
          const toolType = String((n.data as any)?.toolType || '').toLowerCase()
          return (
            toolType === 'manual user' ||
            toolType === 'verifier' ||
            toolType === 'actor'
          )
        })
        .map((n) => ({
          id: n.id,
          name: String((n.data as any)?.label || 'Human task'),
        })),
    [liveNodes, currentNode?.id],
  )

  // Other stages on the canvas a block SLA can escalate to; END closes the ticket.
  const slaStageOptions: Option[] = useMemo(
    () =>
      liveNodes
        .filter(
          (n) => n.id !== currentNode?.id && isSlaEscalationTarget(n.data),
        )
        .map((n) => ({
          id: n.id,
          name: isEndNode(n.data)
            ? `${String((n.data as any)?.label || 'End')} (closes the ticket)`
            : String((n.data as any)?.label || 'Human task'),
        })),
    [liveNodes, currentNode?.id],
  )

  const initialSelectedUsers: Option[] = Array.isArray(nodeData.selectedUsers)
    ? nodeData.selectedUsers
    : []
  const initialSelectedGroups: Option[] = Array.isArray(nodeData.selectedGroups)
    ? nodeData.selectedGroups
    : []

  const [selectedUsers, setSelectedUsers] =
    useState<Option[]>(initialSelectedUsers)
  const [selectedGroups, setSelectedGroups] = useState<Option[]>(
    initialSelectedGroups,
  )

  const defaultOpen = useDefaultSectionOpen()
  const [openBasic, setOpenBasic] = useState(defaultOpen)
  const [openGeneratePdf, setOpenGeneratePdf] = useState(false)
  const [pdfTemplateJson, setPdfTemplateJson] = useState(() =>
    toTemplateJsonString(nodeData.pdfTemplateJson ?? nodeData.pdfTemplate),
  )
  const [pdfTemplateError, setPdfTemplateError] = useState('')
  const [jsonCopied, setJsonCopied] = useState(false)

  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    assignees: defaultOpen,
  })
  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }))

  const updateNodeData = (key: string, value: any) => {
    if (currentNode) {
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === currentNode.id
            ? { ...n, data: { ...n.data, [key]: value } }
            : n,
        ),
      )
    }
  }

  useEffect(() => {
    setPdfTemplateJson(
      toTemplateJsonString(nodeData.pdfTemplateJson ?? nodeData.pdfTemplate),
    )
    setPdfTemplateError('')
  }, [currentNode?.id])

  const persistPdfTemplate = (value: string) => {
    setPdfTemplateJson(value)
    updateNodeData('pdfTemplateJson', value)
    if (!value.trim()) {
      setPdfTemplateError('')
      return
    }
    try {
      JSON.parse(value)
      setPdfTemplateError('')
    } catch {
      setPdfTemplateError('Enter valid JSON')
    }
  }

  const copyPdfTemplate = async () => {
    if (!pdfTemplateJson.trim()) return
    await navigator.clipboard?.writeText(pdfTemplateJson)
    setJsonCopied(true)
    window.setTimeout(() => setJsonCopied(false), 1500)
  }

  // Resolve placeholders (e.g., "User 7") to actual names/emails once options are loaded
  useEffect(() => {
    if (
      userOptions.length > 0 &&
      Array.isArray(selectedUsers) &&
      selectedUsers.length > 0
    ) {
      let needsUpdate = false
      const updated = selectedUsers.map((u) => {
        const found = userOptions.find((opt) => String(opt.id) === String(u.id))
        if (found && found.name !== u.name) {
          needsUpdate = true
          return { id: found.id, name: found.name }
        }
        return u
      })
      if (needsUpdate) {
        setSelectedUsers(updated)
        updateNodeData('selectedUsers', updated)
      }
    }
  }, [userOptions, selectedUsers])

  useEffect(() => {
    if (
      groupOptions.length > 0 &&
      Array.isArray(selectedGroups) &&
      selectedGroups.length > 0
    ) {
      let needsUpdate = false
      const updated = selectedGroups.map((g) => {
        const found = groupOptions.find(
          (opt) => String(opt.id) === String(g.id),
        )
        if (found && found.name !== g.name) {
          needsUpdate = true
          return found
        }
        return g
      })
      if (needsUpdate) {
        setSelectedGroups(updated)
        updateNodeData('selectedGroups', updated)
      }
    }
  }, [groupOptions, selectedGroups])

  // Keep local mirrors in sync with external changes (undo/redo, import)
  useEffect(() => {
    if (
      nodeData.selectedUsers &&
      Array.isArray(nodeData.selectedUsers) &&
      JSON.stringify(nodeData.selectedUsers) !== JSON.stringify(selectedUsers)
    ) {
      setSelectedUsers(nodeData.selectedUsers)
    }
    if (
      nodeData.selectedGroups &&
      Array.isArray(nodeData.selectedGroups) &&
      JSON.stringify(nodeData.selectedGroups) !== JSON.stringify(selectedGroups)
    ) {
      setSelectedGroups(nodeData.selectedGroups)
    }
  }, [nodeData.selectedUsers, nodeData.selectedGroups])

  // GeneralTab reads selectedUsers/selectedGroups straight from nodeData for
  // rendering, but writes go through the local mirrors above so placeholder
  // resolution keeps working; merge the mirrors back in for display.
  const mergedNodeData = {
    ...nodeData,
    selectedGroups,
    selectedUsers,
  }

  const sectionProps = {
    actorNodeOptions,
    emailFieldOptions,
    fieldOptions,
    groupOptions,
    nodeData: mergedNodeData,
    noEmailOptionFieldIds,
    userOptions,
    updateNodeData: (key: string, value: any) => {
      if (key === 'selectedUsers') setSelectedUsers(value)
      if (key === 'selectedGroups') setSelectedGroups(value)
      updateNodeData(key, value)
    },
  }

  const isManualUser = getNodeToolType(nodeData) === NODE_TOOL_TYPE.MANUAL_USER

  const securityTab = (
    <SecurityTab
      assignedUsers={selectedUsers}
      fieldOptions={fieldOptions}
      nodeData={mergedNodeData}
      panelOptions={panelOptions}
      updateNodeData={updateNodeData}
      userOptions={userOptions}
    />
  )
  const checklistTab = (
    <ChecklistTab nodeData={nodeData} updateNodeData={updateNodeData} />
  )
  const slaConfiguration = (
    <SLAConfiguration
      key={currentNode?.id}
      scope='block'
      showErrors={showSlaErrors}
      value={nodeData.SlaSettings ?? null}
      workflowStages={slaStageOptions}
      onChange={(value) => updateNodeData('SlaSettings', value ?? undefined)}
    />
  )
  const workflowInitiatorTab = (
    <WorkflowInitiatorTab
      nodeData={nodeData}
      sourceFieldOptions={sourceFieldOptions}
      updateNodeData={updateNodeData}
    />
  )
  const generatePdfTemplate = (
    <div className='space-y-3 rounded-xl bg-surface p-4 shadow-sm'>
      <div className='flex items-center justify-between'>
        <div className='flex items-center gap-2.5'>
          <Icon
            className='h-4 w-4 stroke-[2] text-gray-11'
            name='lucide:file-text'
          />
          <div className='flex flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>
              Generate PDF
            </span>
            <span className='text-11 leading-tight text-gray-9'>
              Generate a PDF when this step starts
            </span>
          </div>
        </div>
        <InputCheckbox
          checked={Boolean(nodeData.generatePDF)}
          onChange={(checked) => updateNodeData('generatePDF', checked)}
        />
      </div>

      {Boolean(nodeData.generatePDF) && (
        <div className='animate-in fade-in slide-in-from-top-1 space-y-2 duration-200'>
          <div className='flex items-center justify-between'>
            <span className='text-13 font-medium text-gray-12'>
              Template JSON <span className='text-red-11'>*</span>
            </span>
            <IconButton
              ariaLabel={jsonCopied ? 'Copied' : 'Copy JSON'}
              color={jsonCopied ? 'green' : 'gray'}
              disabled={!pdfTemplateJson.trim()}
              icon={jsonCopied ? 'lucide:check' : 'lucide:copy'}
              size='xs'
              tooltip={jsonCopied ? 'Copied' : 'Copy JSON'}
              type='button'
              variant='ghost'
              onClick={copyPdfTemplate}
            />
          </div>
          <div className='[&_textarea]:!h-[220px] [&_textarea]:max-h-[220px] [&_textarea]:resize-none [&_textarea]:overflow-y-auto [&_textarea]:font-mono [&_textarea]:text-12'>
            <InputTextarea
              error={pdfTemplateError || undefined}
              placeholder={PDF_TEMPLATE_PLACEHOLDER}
              rows={10}
              value={pdfTemplateJson}
              onChange={persistPdfTemplate}
            />
          </div>
        </div>
      )}
    </div>
  )

  // --- Tabbed panel shell (Human task) ---
  const isStart = !isManualUser
  // A person step with nothing before it is the start: nobody approves it
  const isFirstStep = !liveEdges.some((e) => e.target === initialNode?.id)
  const [choosingWho, setChoosingWho] = useState(false)
  const [activeTab, setActiveTab] = useState<HumanTaskTab>(
    isStart ? 'start' : 'people',
  )
  const [startMoreOpen, setStartMoreOpen] = useState(false)
  const initiateType = normalizeInitiateUsing(
    useWorkflowStore((state) => state.initiateUsing),
  )
  const folderId = useWorkflowStore((state) => state.folder)
  // The step as it was when this panel opened, for the footer's "Edited" note.
  const openedDataRef = useRef(JSON.stringify(nodeData))
  const edited = JSON.stringify(nodeData) !== openedDataRef.current

  // Save found an incomplete SLA: show the Deadline tab, where the errors are.
  useEffect(() => {
    if (!showSlaErrors) return
    if (isStart) {
      setActiveTab('start')
      setStartMoreOpen(true)
    } else setActiveTab('deadline')
  }, [showSlaErrors, isStart])

  const outgoingRouteCount = liveEdges.filter(
    (e) => e.source === currentNode?.id,
  ).length
  const slaError = nodeData.SlaSettings
    ? firstSlaError(
        validateSlaSettings(
          nodeData.SlaSettings as SlaSettings,
          'block',
          slaStageOptions.map((o) => String(o.id)),
        ),
      )
    : null
  const issueMessages: Record<HumanTaskIssueCode, string> = {
    actedActivityMissing: t`pick the earlier step for Acted Activity`,
    dynamicUserField: t`choose a valid form field for Dynamic User`,
    groupsMissing: t`pick at least one group, or turn Groups off`,
    masterColumnMissing: t`enter the master table column for the assignee`,
    noAssignee: isStart
      ? t`nobody can start this workflow yet`
      : t`nobody gets this task yet`,
    noRoutes: t`add at least one route, or requests stop at this step`,
    pdfTemplateInvalid: t`fix the PDF template JSON`,
    sla: slaError ?? '',
    subWorkflowMissing: t`choose which workflow to start`,
    usersMissing: t`pick at least one user, or turn Users off`,
  }
  const issues = getHumanTaskIssues({
    data: mergedNodeData,
    dynamicUserFieldError: getDynamicUserFieldProblem({
      emailFieldOptions,
      fieldOptions,
      nodeData,
      noEmailOptionFieldIds,
    }),
    outgoingRouteCount,
    slaError,
    usesPdfTemplate: isManualUser,
  }).map((issue) => ({
    message: issueMessages[issue.code],
    spot: ISSUE_SPOTS[issue.code] ?? 'who',
    tab: issue.tab,
  }))
  // The start step also needs the workflow's form or folder, set in Workflow settings.
  const startIssues: PanelIssue<HumanTaskTab>[] = !isStart
    ? []
    : [
        initiateType !== 'DOCUMENT' && !formId
          ? { message: t`choose the form a request fills in`, tab: 'start' }
          : null,
        initiateType !== 'FORM' && !folderId
          ? { message: t`choose the folder documents go to`, tab: 'start' }
          : null,
      ].filter((i): i is PanelIssue<HumanTaskTab> => i !== null)
  const allIssues = [...startIssues, ...issues]

  const tabs: PanelTab<HumanTaskTab>[] = isStart
    ? [
        { id: 'start', label: t`Start`, state: 'done' },
        { id: 'people', label: t`Who starts it`, state: 'done' },
        { id: 'email', label: t`Email` },
        { count: outgoingRouteCount, id: 'routes', label: t`Routes` },
      ]
    : [
        { id: 'people', label: t`People`, state: 'done' },
        {
          id: 'actions',
          label: t`Actions`,
          state: hasActionsSetUp(nodeData) ? 'done' : 'off',
        },
        {
          id: 'deadline',
          label: t`Deadline`,
          state: nodeData.SlaSettings ? 'done' : 'off',
        },
        {
          id: 'after',
          label: t`After`,
          state: hasAfterSetUp(nodeData) ? 'done' : 'off',
        },
        { count: outgoingRouteCount, id: 'routes', label: t`Routes` },
      ]
  // The start step has no Actions, Deadline or After tab: those settings sit
  // on Who starts it (what they fill in) and under More options on Start.
  const startTabFor = (tab: HumanTaskTab): HumanTaskTab =>
    tab === 'actions'
      ? 'people'
      : tab === 'deadline' || tab === 'after'
        ? 'start'
        : tab
  const shellIssues = isStart
    ? allIssues.map((i) => ({ ...i, tab: startTabFor(i.tab) }))
    : allIssues
  const showActions =
    activeTab === 'actions' || (isStart && activeTab === 'people')
  const showMore = isStart && activeTab === 'start' && startMoreOpen
  const showDeadline = activeTab === 'deadline' || showMore
  const showAfter = activeTab === 'after' || showMore

  if (chrome && currentNode) {
    return (
      <NodePanelShell
        activeTab={activeTab}
        chrome={chrome}
        edited={edited}
        issues={shellIssues}
        subtitle={isStart ? t`Starts this workflow` : t`Human task`}
        tabs={tabs}
        onTabChange={setActiveTab}
      >
        {activeTab === 'start' && (
          <>
            <PanelCard
              description={t`How a new request begins, and the form it fills in.`}
              icon='lucide:play'
              title={t`How can a request start?`}
            >
              <StartSourceCard />
            </PanelCard>
            <PanelCard
              description={t`A request can't be submitted without at least one attachment, for example the invoice.`}
              icon='lucide:paperclip'
              title={t`Ask for a file`}
            >
              <div className='flex items-center justify-between gap-3'>
                <span className='text-13 text-gray-12'>
                  {t`Require an attachment to start a request`}
                </span>
                <InputSwitch
                  aria-label={t`Require an attachment to start a request`}
                  checked={!!nodeData.documentRequired}
                  onChange={(checked) =>
                    updateNodeData('documentRequired', checked)
                  }
                />
              </div>
            </PanelCard>
            <RequestNumberPreview />
            <button
              aria-expanded={startMoreOpen}
              className='flex items-center gap-1.5 self-start rounded-lg py-1 text-13 font-medium text-gray-11 transition-colors hover:text-primary-9 active:scale-[0.98]'
              type='button'
              onClick={() => setStartMoreOpen((o) => !o)}
            >
              <Icon
                name='lucide:chevron-right'
                className={cn(
                  'size-4 transition-transform duration-200',
                  startMoreOpen && 'rotate-90',
                )}
              />
              {t`More options: deadline and after they submit`}
            </button>
          </>
        )}

        {activeTab === 'email' && (
          <>
            <PanelCard
              description={t`Emails sent to these mailboxes start a request and fill in the same form.`}
              icon='lucide:mail'
              title={t`Mailboxes to watch`}
            >
              <StartEmailCard />
            </PanelCard>
            <PanelCard
              description={t`Start one request per email, or one per attached file when an email carries several.`}
              icon='lucide:files'
              title={t`One email with several files`}
            >
              {workflowId ? (
                <div className='-mx-4 -mb-4'>
                  <EmailTicketSettings
                    workflowId={String(workflowId)}
                    onError={() =>
                      showToast({
                        message: t`Could not save the email setting. Try again.`,
                        toastTitle: t`Not saved`,
                        variant: 'error',
                      })
                    }
                  />
                </div>
              ) : (
                <p className='text-12 text-gray-10'>
                  {t`Save the workflow once to set this.`}
                </p>
              )}
            </PanelCard>
            {previewOn && <EmailOwnerPreview />}
            <SamplePreviewSwitch />
          </>
        )}

        {activeTab === 'people' && (
          <>
            <PanelCard
              fixId='who'
              icon='lucide:users'
              action={
                <AddWhoButton
                  {...sectionProps}
                  choosing={choosingWho}
                  onChoose={() => setChoosingWho(true)}
                />
              }
              description={
                isStart
                  ? t`Add one or more ways to pick who can start a request.`
                  : t`Add one or more ways to pick the person. Everyone found gets the task.`
              }
              title={
                isStart ? t`Who can start it?` : t`Who should get this task?`
              }
            >
              <AssigneePicker
                {...sectionProps}
                choosing={choosingWho}
                isStart={isStart}
                onChoosingChange={setChoosingWho}
              />
            </PanelCard>
            {!isStart && !isFirstStep && (
              <PanelCard
                description={t`Decide how many of them must act before the request moves on.`}
                icon='lucide:git-merge'
                title={t`When more than one person gets it`}
              >
                <ApprovalRuleCards {...sectionProps} />
              </PanelCard>
            )}
            <PanelCard
              action={<ForwardingSwitch {...sectionProps} />}
              description={t`Let the person forward this task, for example when they're away.`}
              icon='lucide:forward'
              title={t`Can they pass it to someone else?`}
            >
              <ForwardingOptions {...sectionProps} />
            </PanelCard>
          </>
        )}

        {showActions && (
          <>
            <PanelCard
              icon='lucide:file-check-2'
              description={
                isStart
                  ? t`What they must do before they can submit the request.`
                  : t`What the person must do on the request before they can act.`
              }
              title={
                isStart
                  ? t`Before they submit`
                  : t`Before they act on the request`
              }
            >
              <div className='flex flex-col gap-2.5'>
                <RequirementRows {...sectionProps} />
              </div>
            </PanelCard>
            <PanelCard
              description={t`Things to tick, or documents to upload, on the request before they act.`}
              icon='lucide:list-checks'
              title={t`Checklist and documents`}
            >
              {checklistTab}
            </PanelCard>
            <PanelCard
              description={t`One row per field, for everyone who gets this task.`}
              icon='lucide:shield-check'
              title={t`What can they see and change on the form?`}
            >
              <FieldAccessGrid
                fieldOptions={fieldOptions}
                nodeData={mergedNodeData}
                personRules={securityTab}
                updateNodeData={updateNodeData}
              />
            </PanelCard>
            {previewOn && isManualUser && <AiHelpPreview />}
            {isManualUser && <SamplePreviewSwitch />}
          </>
        )}

        {showDeadline && (
          <PanelCard
            description={t`Set a time limit, and who to remind or hand it to when it runs out.`}
            fixId='deadline'
            icon='lucide:timer'
            title={t`How long do they have?`}
          >
            {slaConfiguration}
          </PanelCard>
        )}

        {showAfter && (
          <>
            <PanelCard
              description={t`Made when they act, and added to the request's attachments.`}
              icon='lucide:file-text'
              title={t`Which files should be created?`}
            >
              <div className='flex flex-col gap-2.5'>
                <OutputRows {...sectionProps} />
              </div>
            </PanelCard>
            {isManualUser && (
              <PanelCard
                description={t`Generate a PDF from a template when this step starts.`}
                fixId='pdfTemplate'
                icon='lucide:file-json'
                title={t`Generate PDF from a template`}
              >
                {generatePdfTemplate}
              </PanelCard>
            )}
            <PanelCard
              description={t`Create a linked request in another published workflow.`}
              fixId='subWorkflow'
              icon='lucide:git-branch-plus'
              title={t`Start another workflow?`}
            >
              {workflowInitiatorTab}
            </PanelCard>
            <ConnectionsRouting node={currentNode} parts={{ routing: false }} />
          </>
        )}

        {activeTab === 'routes' && (
          <PanelCard
            description={t`The buttons the person sees on this step, and where each one sends the request.`}
            fixId='routes'
            icon='lucide:git-branch'
            title={t`Action buttons`}
          >
            <ConnectionsRouting
              node={currentNode}
              parts={{ dataIntegration: false }}
              bare
            />
          </PanelCard>
        )}
      </NodePanelShell>
    )
  }

  return (
    <div className='flex h-full flex-col overflow-hidden bg-surface font-inter text-gray-12'>
      <div className='flex-1 space-y-1 overflow-y-auto px-4 pt-2 pb-4'>
        <GeneralTab
          {...sectionProps}
          openSections={openSections}
          onToggleSection={toggleSection}
        />

        <SettingsSection
          icon='lucide:shield-check'
          isOpen={openSections.security ?? false}
          title='Security & Form Access'
          variant='premium'
          onToggle={() => toggleSection('security')}
        >
          {securityTab}
        </SettingsSection>

        <SettingsSection
          icon='lucide:list-checks'
          isOpen={openSections.checklist ?? false}
          title='Checklist'
          variant='premium'
          onToggle={() => toggleSection('checklist')}
        >
          {checklistTab}
        </SettingsSection>

        <SettingsSection
          icon='lucide:timer'
          isOpen={(openSections.sla ?? false) || showSlaErrors}
          title='SLA'
          variant='premium'
          onToggle={() => toggleSection('sla')}
        >
          {slaConfiguration}
        </SettingsSection>

        <SettingsSection
          icon='lucide:git-branch-plus'
          title='Sub Workflow'
          variant='premium'
          isOpen={
            openSections.subWorkflow ?? Boolean(nodeData.workflowInitiator)
          }
          onToggle={() =>
            setOpenSections((prev) => ({
              ...prev,
              subWorkflow: !(
                prev.subWorkflow ?? Boolean(nodeData.workflowInitiator)
              ),
            }))
          }
        >
          {workflowInitiatorTab}
        </SettingsSection>

        {isManualUser && (
          <SettingsSection
            icon='lucide:file-text'
            isOpen={openGeneratePdf}
            title='Generate PDF'
            variant='premium'
            onToggle={() => setOpenGeneratePdf(!openGeneratePdf)}
          >
            {generatePdfTemplate}
          </SettingsSection>
        )}

        <ConnectionsRouting node={currentNode as any} />
      </div>
    </div>
  )
}

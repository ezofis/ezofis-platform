import type { Node } from '@xyflow/react'
import { useQuery } from '@tanstack/react-query'
import { useNodes, useReactFlow } from '@xyflow/react'
import { useEffect, useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import { requestApi } from '@/api/requests/requests'
import { getGroups, getUsers } from '@/api/v6/user'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputSelectMultiple from '@/components/base/inputs/InputSelectMultiple'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import { hasNoEmailOptions } from '@/pages/workflows/utils/dynamicUserFields'
import {
  getNodeToolType,
  NODE_TOOL_TYPE,
} from '@/pages/workflows/utils/nodeToolTypes'
import {
  isEndNode,
  isSlaEscalationTarget,
} from '@/pages/workflows/utils/slaSettings'
import useDefaultSectionOpen from '@/pages/workflows/utils/useDefaultSectionOpen'
import type { PanelOption } from './manual-user/securityPanels'
import useWorkflowStore from '../../stores/useWorkflowStore'
import ConnectionsRouting from './common/ConnectionsRouting'
import SettingsSection from './common/SettingsSection'
import SLAConfiguration from './common/SLAConfiguration'
import ChecklistTab from './manual-user/ChecklistTab'
import GeneralTab from './manual-user/GeneralTab'
import SecurityTab from './manual-user/SecurityTab'
import WorkflowInitiatorTab from './manual-user/WorkflowInitiatorTab'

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

export default function ManualUserSettingsPanel({
  node: initialNode,
}: {
  node?: Node
}) {
  const { setNodes } = useReactFlow()
  const liveNodes = useNodes()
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
      return {
        id: String(u.id || u.value),
        name: String(name),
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
          name: String((n.data as any)?.label || 'Manual User'),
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
            : String((n.data as any)?.label || 'Manual User'),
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
          return found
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

  return (
    <div className='flex h-full flex-col overflow-hidden bg-surface font-inter text-gray-12'>
      <div className='flex-1 space-y-1 overflow-y-auto px-4 pt-2 pb-4'>
        <GeneralTab
          actorNodeOptions={actorNodeOptions}
          emailFieldOptions={emailFieldOptions}
          fieldOptions={fieldOptions}
          groupOptions={groupOptions}
          nodeData={mergedNodeData}
          noEmailOptionFieldIds={noEmailOptionFieldIds}
          openSections={openSections}
          userOptions={userOptions}
          updateNodeData={(key, value) => {
            if (key === 'selectedUsers') setSelectedUsers(value)
            if (key === 'selectedGroups') setSelectedGroups(value)
            updateNodeData(key, value)
          }}
          onToggleSection={toggleSection}
        />

        <SettingsSection
          icon='lucide:shield-check'
          isOpen={openSections.security ?? false}
          title='Security & Form Access'
          variant='premium'
          onToggle={() => toggleSection('security')}
        >
          <SecurityTab
            assignedUsers={selectedUsers}
            fieldOptions={fieldOptions}
            nodeData={mergedNodeData}
            panelOptions={panelOptions}
            updateNodeData={updateNodeData}
            userOptions={userOptions}
          />
        </SettingsSection>

        <SettingsSection
          icon='lucide:list-checks'
          isOpen={openSections.checklist ?? false}
          title='Checklist'
          variant='premium'
          onToggle={() => toggleSection('checklist')}
        >
          <ChecklistTab nodeData={nodeData} updateNodeData={updateNodeData} />
        </SettingsSection>

        <SettingsSection
          icon='lucide:timer'
          isOpen={(openSections.sla ?? false) || showSlaErrors}
          title='SLA'
          variant='premium'
          onToggle={() => toggleSection('sla')}
        >
          <SLAConfiguration
            key={currentNode?.id}
            scope='block'
            showErrors={showSlaErrors}
            value={nodeData.SlaSettings ?? null}
            workflowStages={slaStageOptions}
            onChange={(value) =>
              updateNodeData('SlaSettings', value ?? undefined)
            }
          />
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
          <WorkflowInitiatorTab
            nodeData={nodeData}
            updateNodeData={updateNodeData}
          />
        </SettingsSection>

        {getNodeToolType(nodeData) === NODE_TOOL_TYPE.MANUAL_USER && (
          <SettingsSection
            icon='lucide:file-text'
            isOpen={openGeneratePdf}
            title='Generate PDF'
            variant='premium'
            onToggle={() => setOpenGeneratePdf(!openGeneratePdf)}
          >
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
          </SettingsSection>
        )}

        <ConnectionsRouting node={currentNode as any} />
      </div>
    </div>
  )
}

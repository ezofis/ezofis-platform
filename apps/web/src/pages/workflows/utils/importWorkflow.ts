import type { Edge, Node } from '@xyflow/react'
import {
  INITIATOR_BLOCK_TYPES,
  isSubWorkflowIdSet,
  readConnectorSettings,
  readInitiatorSettings,
} from '@/features/sub-workflow/utils/blockSettings'
import { generateId } from './generateId'
import {
  FORMS_CONDITION_MODE,
  parseFormsCondition,
  parseStageFormAccess,
} from './multiForm'
import { NODE_TOOL_TYPE, normalizeNodeToolType } from './nodeToolTypes'
import { poSourceToNodeData } from './poSourceConfig'
import { normalizeSlaSettings } from './slaSettings'
import { spreadOverlappingSteps } from './spreadOverlappingSteps'
import { normalizeVisibilityMode } from './visibilityMode'
import { WORKFLOW_CONNECTOR_NODE } from './workflowConnector'

function getNodeDefaults(toolType: string) {
  const typeStr = normalizeNodeToolType(toolType)
  if (typeStr === NODE_TOOL_TYPE.OCR_AGENT || typeStr.includes('ocr'))
    return {
      icon: 'lucide:scan-text',
      iconColor: '#2563eb',
      subLabel: 'Extract text from images/PDFs',
    }
  if (typeStr === NODE_TOOL_TYPE.AP_AGENT)
    return {
      icon: 'lucide:receipt-text',
      iconColor: '#059669',
      subLabel: 'Accounts Payable automation',
    }
  if (typeStr === NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION)
    return {
      icon: 'lucide:list-tree',
      iconColor: '#7c3aed',
      subLabel: 'Sorts requests into your categories',
    }
  if (typeStr === NODE_TOOL_TYPE.PROMPT_AGENT)
    return {
      icon: 'lucide:message-square-code',
      iconColor: '#7c3aed',
      subLabel: 'Runs a saved prompt',
    }
  if (typeStr === NODE_TOOL_TYPE.FTP_AGENT || typeStr.includes('ftp'))
    return {
      icon: 'lucide:server',
      iconColor: '#7c3aed',
      subLabel: 'File Transfer Protocol',
    }
  if (typeStr === NODE_TOOL_TYPE.KYC_AGENT || typeStr.includes('kyc'))
    return {
      icon: 'lucide:shield-check',
      iconColor: '#d97706',
      subLabel: 'Verify identity & compliance documents',
    }
  if (
    typeStr === NODE_TOOL_TYPE.PROCUREMENT_AGENT ||
    typeStr.includes('procurement')
  )
    return {
      icon: 'lucide:shopping-bag',
      iconColor: '#0d9488',
      subLabel: 'Automate requisitions & vendor POs',
    }
  if (
    typeStr === NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT ||
    typeStr.includes('document_generate') ||
    typeStr.includes('doc_gen')
  )
    return {
      icon: 'lucide:file-text',
      iconColor: '#4f46e5',
      subLabel: 'Generate PDF documents from a template',
    }
  if (typeStr === NODE_TOOL_TYPE.AGENT)
    return {
      icon: 'lucide:bot',
      iconColor: '#7c3aed',
      subLabel: 'Run a published AI agent',
    }
  if (typeStr === NODE_TOOL_TYPE.QUALIFY_AGENT || typeStr.includes('qualify'))
    return {
      icon: 'lucide:user-check',
      iconColor: '#0284c7',
      subLabel: 'Qualify leads & prospect data',
    }
  if (typeStr === NODE_TOOL_TYPE.QUOTE_AGENT || typeStr.includes('quote'))
    return {
      icon: 'lucide:calculator',
      iconColor: '#16a34a',
      subLabel: 'Generate pricing & sales quotes',
    }
  if (
    typeStr === NODE_TOOL_TYPE.CLASSIFICATION_AGENT ||
    typeStr.includes('classification')
  )
    return {
      icon: 'lucide:tags',
      iconColor: '#8b5cf6',
      subLabel: 'Classify & route documents or requests',
    }
  if (typeStr === NODE_TOOL_TYPE.GOOGLE_DRIVE)
    return {
      icon: 'logos:google-drive',
      iconColor: '',
      subLabel: 'Store or collect files from Google Drive',
    }
  if (typeStr === NODE_TOOL_TYPE.ONEDRIVE)
    return {
      icon: 'logos:microsoft-onedrive',
      iconColor: '',
      subLabel: 'Microsoft OneDrive integration',
    }
  // One "Email" step for every provider; the two types are kept so saved workflows open as before.
  if (typeStr === NODE_TOOL_TYPE.GMAIL || typeStr === NODE_TOOL_TYPE.OUTLOOK)
    return {
      icon: 'lucide:mail',
      iconColor: '#8300e6',
      subLabel: 'Email',
    }
  if (typeStr === NODE_TOOL_TYPE.DATA_SYNC)
    return {
      icon: 'lucide:database-zap',
      iconColor: '#8300e6',
      subLabel: 'Send data to a table or another app',
    }
  if (typeStr === NODE_TOOL_TYPE.SLACK)
    return {
      icon: 'logos:slack-icon',
      iconColor: '',
      subLabel: 'Send channel messages',
    }
  if (typeStr === NODE_TOOL_TYPE.TEAMS)
    return {
      icon: 'logos:microsoft-teams',
      iconColor: '',
      subLabel: 'Microsoft Teams integration',
    }
  if (typeStr === NODE_TOOL_TYPE.WORKFLOW_CONNECTOR)
    return { ...WORKFLOW_CONNECTOR_NODE }
  if (typeStr === NODE_TOOL_TYPE.CONDITION)
    return {
      icon: 'lucide:split',
      iconColor: '#f97316',
      subLabel: 'Check logic conditions',
    }
  if (
    typeStr === NODE_TOOL_TYPE.MANUAL_USER ||
    typeStr.includes('verifier') ||
    typeStr.includes('actor')
  )
    return {
      icon: 'lucide:user',
      iconColor: '#ec4899',
      subLabel: 'Trigger manually by user',
    }
  if (
    typeStr === NODE_TOOL_TYPE.FORM_SUBMISSION ||
    typeStr.includes('form') ||
    typeStr === 'trigger' ||
    typeStr === 'initiator'
  )
    return {
      icon: 'lucide:file-input',
      iconColor: '#ea580c',
      subLabel: 'Trigger on new form entry',
    }
  if (typeStr === NODE_TOOL_TYPE.END || typeStr === 'action')
    return {
      icon: 'lucide:party-popper',
      iconColor: 'var(--color-secondary-9)',
      subLabel: 'Automated Process End',
    }
  return { icon: 'lucide:settings', iconColor: '#888', subLabel: 'Action Step' }
}

function mapLegacyTypeToToolType(
  legacyType: string,
  label: string,
  settings?: any,
): string {
  if (settings?.toolType) {
    const normalizedSettingsTool = normalizeNodeToolType(settings.toolType)
    if (normalizedSettingsTool && normalizedSettingsTool !== 'action') {
      return normalizedSettingsTool
    }
  }

  const normalizedLabelTool = normalizeNodeToolType(label)
  const knownToolTypes = Object.values(NODE_TOOL_TYPE) as string[]
  if (
    normalizedLabelTool &&
    normalizedLabelTool !== 'action' &&
    knownToolTypes.includes(normalizedLabelTool) &&
    normalizedLabelTool !== NODE_TOOL_TYPE.END
  ) {
    return normalizedLabelTool
  }

  switch (legacyType) {
    case 'AGENT':
      return NODE_TOOL_TYPE.AGENT
    case 'OCR':
      return NODE_TOOL_TYPE.OCR_AGENT
    case 'AP_AGENT':
      return NODE_TOOL_TYPE.AP_AGENT
    case 'KYC_AGENT':
      return NODE_TOOL_TYPE.KYC_AGENT
    case 'PROCUREMENT_AGENT':
      return NODE_TOOL_TYPE.PROCUREMENT_AGENT
    case 'DOCUMENT_GENERATE_AGENT':
      return NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT
    case 'QUALIFY_AGENT':
      return NODE_TOOL_TYPE.QUALIFY_AGENT
    case 'QUOTE_AGENT':
      return NODE_TOOL_TYPE.QUOTE_AGENT
    case 'CLASSIFICATION_AGENT':
      return NODE_TOOL_TYPE.CLASSIFICATION_AGENT
    case 'FTP_AGENT':
      return NODE_TOOL_TYPE.FTP_AGENT
    case 'DOCUMENT_CLASSIFICATION':
      return NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION
    case 'PROMPT_AGENT':
      return NODE_TOOL_TYPE.PROMPT_AGENT
    case 'GOOGLE_DRIVE':
      return NODE_TOOL_TYPE.GOOGLE_DRIVE
    case 'ONEDRIVE':
      return NODE_TOOL_TYPE.ONEDRIVE
    case 'DATA_SYNC':
      return NODE_TOOL_TYPE.DATA_SYNC
    case 'SLACK':
      return NODE_TOOL_TYPE.SLACK
    case 'TEAMS':
      return NODE_TOOL_TYPE.TEAMS
    case 'CONDITION':
      return NODE_TOOL_TYPE.CONDITION
    case 'WORKFLOW_CONNECTOR':
      return NODE_TOOL_TYPE.WORKFLOW_CONNECTOR
    case 'INTERNAL_ACTOR':
      return NODE_TOOL_TYPE.MANUAL_USER
    case 'START': {
      if (
        normalizedLabelTool === NODE_TOOL_TYPE.GMAIL ||
        normalizedLabelTool === NODE_TOOL_TYPE.OUTLOOK ||
        normalizedLabelTool === NODE_TOOL_TYPE.MANUAL_USER ||
        normalizedLabelTool === NODE_TOOL_TYPE.FORM_SUBMISSION
      ) {
        return normalizedLabelTool
      }
      return NODE_TOOL_TYPE.FORM_SUBMISSION
    }
    case 'END':
      return NODE_TOOL_TYPE.END
    default:
      return normalizeNodeToolType(label || legacyType)
  }
}

export const importWorkflow = (
  legacyJson: any,
): { edges: Edge[]; nodes: Node[] } => {
  if (!legacyJson || !Array.isArray(legacyJson.blocks)) {
    return { edges: [], nodes: [] }
  }

  const isV6 = legacyJson.layoutVersion === 2

  // Find the exact boundaries of the imported layout to normalize it
  let minX = Infinity
  let minY = Infinity

  legacyJson.blocks.forEach((block: any) => {
    if (block.left !== undefined && block.left < minX) minX = block.left
    if (block.top !== undefined && block.top < minY) minY = block.top
    // Treat parsing as numbers to avoid strings messing up Math
    const x = Number(block.left)
    const y = Number(block.top)
    if (!isNaN(x) && x < minX) minX = x
    if (!isNaN(y) && y < minY) minY = y
  })

  // Fallback defaults if blocks lack position data
  if (minX === Infinity) minX = 0
  if (minY === Infinity) minY = 0

  // The new builder's default starting origin for the first node (Top Left)
  const originX = 50
  const originY = 50

  const nodes: Node[] = legacyJson.blocks.map((block: any) => {
    // Determine the node type (trigger or action) based on legacy rules/types
    let nodeType = 'action'
    if (
      block.type === 'START' ||
      block.type === 'CONDITION' ||
      block.settings?.label === 'Initiator'
    ) {
      nodeType = 'trigger'
    }

    // Apply a scaling factor to space out nodes more appropriately for the new React Flow canvas
    // Calculate position relative to the discovered minimums and shift to the new origin
    const scaleX = isV6 ? 1.0 : 2.2
    const scaleY = isV6 ? 1.0 : 2.2

    const blockLeft = Number(block.left) || 0
    const blockTop = Number(block.top) || 0

    const relativeX = (blockLeft - minX) * scaleX
    const relativeY = (blockTop - minY) * scaleY

    let toolType = mapLegacyTypeToToolType(
      block.type,
      block.settings?.label,
      block.settings,
    )
    let connectorId: number | undefined = undefined

    let hasAttachmentEnabled = false
    let mailSubjectEnabled = false
    let mailSubjectToMonitor = ''
    let mailContentEnabled = false
    let mailContentToMonitor = ''
    let fromMailAddressEnabled = false
    let fromMailAddresses: { id: string; name: string }[] = []
    let fromDomainNameEnabled = false
    let fromDomainName: { id: string; name: string } | null = null

    const initiateByList: string[] = Array.isArray(block.settings?.initiateBy)
      ? block.settings.initiateBy.map((mode: unknown) =>
          String(mode).toUpperCase(),
        )
      : []
    const isEmailStart =
      block.type === 'START' &&
      (initiateByList.includes('EMAIL') ||
        toolType === NODE_TOOL_TYPE.GMAIL ||
        toolType === NODE_TOOL_TYPE.OUTLOOK ||
        (Boolean(block.settings?.mailInitiate) &&
          toolType !== NODE_TOOL_TYPE.MANUAL_USER &&
          toolType !== NODE_TOOL_TYPE.FORM_SUBMISSION))
    const isManualStart =
      block.type === 'START' &&
      !isEmailStart &&
      (initiateByList.includes('USER') ||
        block.settings?.initiateMode === 'MANUAL' ||
        toolType === NODE_TOOL_TYPE.MANUAL_USER ||
        initiateByList.length === 0)

    // Override Start Node for email-initiated workflows
    if (isEmailStart) {
      const mailSettings = block.settings?.mailInitiate || {}
      const connectorType = String(
        mailSettings.connectorType || 'gmail',
      ).toLowerCase()
      toolType = connectorType.includes('outlook')
        ? NODE_TOOL_TYPE.OUTLOOK
        : NODE_TOOL_TYPE.GMAIL
      if (
        mailSettings.connectorId !== undefined &&
        mailSettings.connectorId !== null &&
        mailSettings.connectorId !== ''
      ) {
        connectorId = mailSettings.connectorId
      }

      if (mailSettings.conditions) {
        hasAttachmentEnabled = mailSettings.conditions.hasAttachment ?? false

        const subjects = mailSettings.conditions.mailSubject
        if (Array.isArray(subjects) && subjects.length > 0) {
          mailSubjectEnabled = true
          mailSubjectToMonitor = subjects.join(', ')
        }

        const contents = mailSettings.conditions.mailContent
        if (Array.isArray(contents) && contents.length > 0) {
          mailContentEnabled = true
          mailContentToMonitor = contents.join(', ')
        }

        const addrs = mailSettings.conditions.fromAddress
        if (Array.isArray(addrs) && addrs.length > 0) {
          fromMailAddressEnabled = true
          fromMailAddresses = addrs.map((addr: string) => ({
            id: addr,
            name: String(addr),
          }))
        }

        const domains = mailSettings.conditions.fromDomain
        if (Array.isArray(domains) && domains.length > 0) {
          fromDomainNameEnabled = true
          fromDomainName = {
            id: domains[0],
            name: String(domains[0]),
          }
        }
      }
    } else if (isManualStart) {
      toolType = NODE_TOOL_TYPE.MANUAL_USER
    }

    if (connectorId === undefined) {
      if (block.settings?.connectorId !== undefined) {
        connectorId = block.settings.connectorId
      } else if (block.settings?.apAgent?.connectorId !== undefined) {
        connectorId = block.settings.apAgent.connectorId
      } else if (block.settings?.ftpAgent?.connectorId !== undefined) {
        connectorId = block.settings.ftpAgent.connectorId
      } else if (block.settings?.googleDrive?.connectorId !== undefined) {
        connectorId = block.settings.googleDrive.connectorId
      } else if (block.settings?.onedrive?.connectorId !== undefined) {
        connectorId = block.settings.onedrive.connectorId
      } else if (block.settings?.mailInitiate?.connectorId !== undefined) {
        connectorId = block.settings.mailInitiate.connectorId
      }
    }

    const defaults = getNodeDefaults(toolType)

    // Workflow Connector: keep the target and show it on the node card.
    // FTP step: its connection (shown by name) and remote folder, as saved by exportWorkflow.
    const ftpUi: Record<string, unknown> =
      normalizeNodeToolType(toolType) === NODE_TOOL_TYPE.FTP_AGENT
        ? {
            connectionLabel:
              block.settings?.ftpAgent?.connectionLabel ||
              block.settings?.connectionLabel ||
              undefined,
            path:
              block.settings?.ftpAgent?.remotePath ??
              block.settings?.path ??
              '',
          }
        : {}
    const connectorUi: Record<string, unknown> =
      normalizeNodeToolType(toolType) === NODE_TOOL_TYPE.WORKFLOW_CONNECTOR
        ? (() => {
            const { subWorkflowId } = readConnectorSettings(block.settings)
            const subWorkflowName = String(
              block.settings?.subWorkflowName || '',
            )
            return {
              subLabel: subWorkflowName
                ? `Starts ${subWorkflowName}`
                : WORKFLOW_CONNECTOR_NODE.subLabel,
              subWorkflowId,
              subWorkflowName,
              warning: !isSubWorkflowIdSet(subWorkflowId),
            }
          })()
        : {}

    // Workflow Initiator on START / INTERNAL_ACTOR blocks.
    const initiatorUi: Record<string, unknown> = (
      INITIATOR_BLOCK_TYPES as readonly string[]
    ).includes(block.type)
      ? (() => {
          const initiator = readInitiatorSettings(block.settings)
          return {
            ...initiator,
            rowSubWorkflow: block.settings?.rowSubWorkflow,
            subWorkflowName: initiator.workflowInitiator
              ? String(block.settings?.subWorkflowName || '')
              : '',
          }
        })()
      : {}

    // Map AP Agent nested settings into flat UI fields used by APAgentSettingsPanel
    const apAgent = block.settings?.apAgent
    let apAgentUi: Record<string, unknown> = {}
    if (
      apAgent &&
      (toolType === NODE_TOOL_TYPE.AP_AGENT || block.type === 'AP_AGENT')
    ) {
      const invoiceTypeMap: Record<string, string> = {
        NON_PO: 'Non-PO',
        NON_PO_INVOICE: 'Non-PO',
        PO_INVOICE: 'PO Invoices',
      }
      const matchingTypeMap: Record<string, string> = {
        '2_WAY_MATCH': '2-Way Match',
        '3_WAY_MATCH': '3-Way Match',
      }
      const features: string[] = Array.isArray(apAgent.features)
        ? apAgent.features
        : []

      const toMasterOption = (id: unknown) => {
        if (id === null || id === undefined || id === '' || id === 0)
          return null
        return { id, name: String(id) }
      }

      const poSourceUi = poSourceToNodeData(apAgent)

      apAgentUi = {
        // PO source keys (shared with the Quote Agent's Sync Source)
        ...poSourceUi,
        apAgent, // preserve nested payload for round-trip export
        backOrderDetection: features.includes('BACKORDER_DETECT'),
        duplicateDetection: features.includes('DUPLICATE_DETECT'),
        glSource: toMasterOption(apAgent.syncGLAccount),
        invoiceMaster:
          apAgent.invoiceType === 'NON_PO' ||
          apAgent.invoiceType === 'NON_PO_INVOICE'
            ? toMasterOption(apAgent.formId)
            : undefined,
        invoiceType:
          invoiceTypeMap[apAgent.invoiceType] ||
          apAgent.invoiceType ||
          'PO Invoices',
        matterSource: toMasterOption(apAgent.syncMatterInfo),
        poMatching:
          matchingTypeMap[apAgent.matchingType] ||
          apAgent.matchingType ||
          '2-Way Match',
        syncGL: !!apAgent.syncGLAccountRequired,
        syncMatter: !!apAgent.syncMatterInfoRequired,
        thresholds: {
          approved: apAgent.decisionApprove ?? 90,
          partial: apAgent.decisionPartial ?? 60,
        },
        vendorMustExist:
          apAgent.vendorValidationRequired ?? !!apAgent.vendorMasterId,
        vendorSource: toMasterOption(apAgent.vendorMasterId),
        weights: Array.isArray(apAgent.fieldScore)
          ? apAgent.fieldScore.map((field: any) => ({
              fieldId: field.id || field.fieldId || field.rowId,
              label: field.label || field.name || '',
              rowId: field.id || field.rowId || field.fieldId,
              value: field.value ?? 0,
            }))
          : undefined,
      }
    }

    // Quote Agent "Sync Source": same keys as the AP Agent's PO source.
    const quoteSourceUi =
      toolType === NODE_TOOL_TYPE.QUOTE_AGENT &&
      (block.settings?.resource ||
        block.settings?.formId ||
        block.settings?.connectorId)
        ? poSourceToNodeData(block.settings)
        : {}

    const providerLabels: Record<string, string> = {
      gmail: 'Email intake',
      outlook: 'Email intake',
    }
    let nodeLabel: string
    if (isEmailStart) {
      // Keep a name the user gave the step; the old default names now read "Email intake".
      const saved = String(block.settings?.label || '')
      nodeLabel = ['', 'Email', 'Gmail', 'Outlook'].includes(saved)
        ? 'Email intake'
        : saved
    } else if (isManualStart) {
      nodeLabel = block.settings?.label || 'Human task'
    } else {
      nodeLabel = block.settings?.label || providerLabels[toolType] || 'Node'
    }

    const templateSource =
      block.settings?.templateJson ??
      block.templateJson ??
      block.settings?.documentGenerateAgent?.templateJson ??
      block.settings?.documentGenerate?.templateJson ??
      block.settings?.pdfTemplateJson ??
      block.settings?.pdfTemplate
    const templateJsonString =
      typeof templateSource === 'string'
        ? templateSource
        : templateSource && typeof templateSource === 'object'
          ? JSON.stringify(templateSource, null, 2)
          : ''

    return {
      data: {
        // Map condition-specific settings for legacy import
        conditions: block.settings?.conditions,
        connection: connectorId ? String(connectorId) : undefined,
        // Gmail / Outlook step: kept so a removed mailbox isn't picked again when the workflow is reopened.
        ...(block.settings?.connectionDefaulted && {
          connectionDefaulted: true,
        }),
        connectorId: connectorId,
        // Generic Agent node settings, kept exactly as saved.
        ...(toolType === NODE_TOOL_TYPE.AGENT &&
        block.settings?.agentNode &&
        typeof block.settings.agentNode === 'object'
          ? { agentNode: block.settings.agentNode }
          : {}),
        // Classification node: its categories and routes, kept exactly as saved.
        ...(toolType === NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION &&
        block.settings?.classification &&
        typeof block.settings.classification === 'object'
          ? { classification: block.settings.classification }
          : {}),
        // Prompt agent node: its step and routes, kept exactly as saved.
        ...(block.settings?.promptAgent &&
        typeof block.settings.promptAgent === 'object'
          ? { promptAgent: block.settings.promptAgent }
          : {}),
        // Start node - any signed-in portal visitor may start the workflow
        allowPortalUsers: Boolean(block.settings?.allowPortalUsers),
        // End node - post-completion sync (SAP / QuickBooks / Master Form)
        endSync: block.settings?.endSync,
        fromDomainName,
        fromDomainNameEnabled,
        fromMailAddressEnabled,
        fromMailAddresses,
        generatePDF: Boolean(
          block.settings?.generatePDF ||
          (Array.isArray(block.settings?.generatePDFFields) &&
            block.settings.generatePDFFields.length > 0),
        ),
        pdfTemplate:
          block.settings?.pdfTemplate ??
          (templateSource && typeof templateSource === 'object'
            ? templateSource
            : undefined),
        pdfTemplateJson: templateJsonString,
        // End node - finished requests can be re-initiated
        reprocess: block.settings?.reprocess,
        ...(templateJsonString ? { templateJson: templateJsonString } : {}),
        // Saved PDF template the Document Generator design came from (Settings › PDF Templates).
        ...(block.settings?.pdfTemplateId
          ? {
              pdfTemplateId: String(block.settings.pdfTemplateId),
              pdfTemplateName: String(block.settings.pdfTemplateName || ''),
            }
          : {}),
        actedActivityBlockId: block.settings?.actedActivityBlockId ?? null,
        // Manual User - Checklist
        checklistItems: Array.isArray(block.settings?.checklistItems)
          ? block.settings.checklistItems.map((i: any) => ({
              id: i.id || generateId(),
              label: i.label || '',
              required: i.required !== false,
            }))
          : [],
        convertAttachmentsToPdf: Boolean(
          block.settings?.convertAttachmentsToPdf,
        ),
        documentRequired: block.settings?.documentRequired ?? false,
        documentSign: Boolean(block.settings?.documentSign),
        dynamicUserField: block.settings?.dynamicUserField ?? null,
        footerText: block.settings?.footerText ?? '',
        // Multi-form workflows: this stage's access to each connected form.
        ...(Array.isArray(block.settings?.formAccess)
          ? { formAccess: parseStageFormAccess(block.settings.formAccess) }
          : {}),
        // Multi-form workflows: this stage's field settings for the other forms, by form id.
        ...(block.settings?.formFieldAccess &&
        typeof block.settings.formFieldAccess === 'object'
          ? { formFieldAccess: block.settings.formFieldAccess }
          : {}),
        // Condition "By forms filled".
        ...(block.settings?.conditionMode === FORMS_CONDITION_MODE
          ? {
              conditionMode: FORMS_CONDITION_MODE,
              formConditions: parseFormsCondition(
                block.settings?.formConditions,
              ),
            }
          : {}),
        allUsers: block.settings?.allUsers ?? false,
        // Manual User - Security & Form Access
        formEditAccess: block.settings?.formEditAccess ?? 'ALL',
        formEditControls: Array.isArray(block.settings?.formEditControls)
          ? block.settings.formEditControls.map((r: any) => ({
              formFields: Array.isArray(r.formFields) ? r.formFields : [],
              id: r.id || generateId(),
              userId: String(r.userId ?? ''),
            }))
          : [],
        formSecureControls: Array.isArray(block.settings?.formSecureControls)
          ? block.settings.formSecureControls.map((r: any) => ({
              formFields: Array.isArray(r.formFields) ? r.formFields : [],
              id: r.id || generateId(),
              userId: String(r.userId ?? ''),
              visibilityMode: normalizeVisibilityMode(r.visibilityMode),
            }))
          : [],
        // Request page shows only the form at this stage (no document / agent panes).
        formView: Boolean(block.settings?.formView),
        formVisibilityAccess: block.settings?.formVisibilityAccess ?? 'ALL',
        forwardedUserAction: block.settings?.forwardedUserAction ?? '',
        fullApprovalAction: block.settings?.fullApprovalAction ?? '',
        generateCSV: block.settings?.generateCSV ?? false,
        generateCSVFields: Array.isArray(block.settings?.generateCSVFields)
          ? block.settings.generateCSVFields.map(String)
          : [],
        generatePDFFields: Array.isArray(block.settings?.generatePDFFields)
          ? block.settings.generatePDFFields.map(String)
          : [],
        hasAttachmentEnabled,
        hasFooter: block.settings?.hasFooter ?? false,
        icon: defaults.icon,
        iconColor: defaults.iconColor,
        initiateBy: block.settings?.initiateBy,
        initiateMode: block.settings?.initiateMode,

        internalForward: block.settings?.internalForward ?? false,
        internalForwardGroup: Array.isArray(
          block.settings?.internalForwardGroup,
        )
          ? block.settings.internalForwardGroup.map(String)
          : [],
        internalForwardUser: Array.isArray(block.settings?.internalForwardUser)
          ? block.settings.internalForwardUser.map(String)
          : [],
        isActedActivityEnabled: block.settings?.isActedActivityEnabled ?? false,
        isCoordinatorEnabled: block.settings?.isCoordinatorEnabled ?? false,
        isDynamicUserEnabled: block.settings?.isDynamicUserEnabled ?? false,
        isGroupEnabled: Array.isArray(block.settings?.groups)
          ? block.settings.groups.length > 0
          : undefined,
        // Manual User (INTERNAL_ACTOR) - General / Action-By
        isManagerEnabled: block.settings?.isManagerEnabled ?? false,
        isMasterUserEnabled: block.settings?.isMasterUserEnabled ?? false,
        isToRequesterEnabled: block.settings?.isToRequesterEnabled ?? false,
        isUserEnabled: block.settings?.allUsers
          ? false
          : Array.isArray(block.settings?.users)
            ? block.settings.users.length > 0
            : undefined,
        label: nodeLabel,
        mailContentEnabled,
        mailContentToMonitor,
        mailInitiate:
          block.settings?.mailInitiate ||
          (nodeType === 'START' || isEmailStart || isManualStart
            ? { connectorId: connectorId || '', connectorType: '' }
            : undefined),
        mailSubjectEnabled,
        mailSubjectToMonitor,
        // Gmail / Outlook step: "Which emails to pick up?" and the AI categories, as saved.
        ...(Array.isArray(block.settings?.emailConditions) && {
          emailConditions: block.settings.emailConditions,
        }),
        ...(Array.isArray(block.settings?.emailCategories) && {
          emailCategories: block.settings.emailCategories,
        }),
        ...(Array.isArray(block.settings?.emailCustomCategories) && {
          emailCustomCategories: block.settings.emailCustomCategories,
        }),
        ...(block.settings?.emailMatchMode && {
          emailMatchMode: block.settings.emailMatchMode,
        }),
        ...(block.settings?.uploadAccess && {
          uploadAccess: block.settings.uploadAccess,
        }),
        ...(block.settings?.mailboxAccess && {
          mailboxAccess: block.settings.mailboxAccess,
        }),
        ...(typeof block.settings?.skipJunkEmails === 'boolean' && {
          skipJunkEmails: block.settings.skipJunkEmails,
        }),
        ...(typeof block.settings?.keepAttachments === 'boolean' && {
          keepAttachments: block.settings.keepAttachments,
        }),
        mandatoryFields: Array.isArray(block.settings?.mandatoryFields)
          ? block.settings.mandatoryFields.map(String)
          : [],
        masterConditions: block.settings?.masterConditions,
        masterUserColumn: block.settings?.masterUserColumn ?? '',
        partialApprove: block.settings?.partialApprove ?? 'ALL',
        selectedCoordinators: Array.isArray(
          block.settings?.selectedCoordinators,
        )
          ? block.settings.selectedCoordinators.map(String)
          : [],
        selectedGroups: Array.isArray(block.settings?.groups)
          ? block.settings.groups
              .map((g: any) => {
                if (g == null || g === '') return null
                if (typeof g === 'object') {
                  const id = g.groupId ?? g.id ?? g.value
                  if (id == null || id === '') return null
                  return {
                    id: String(id),
                    name: String(
                      g.groupName || g.name || g.value || `Group ${id}`,
                    ),
                  }
                }
                return {
                  id: String(g),
                  name: `Group ${g}`,
                }
              })
              .filter(Boolean)
          : undefined,
        selectedUsers: Array.isArray(block.settings?.users)
          ? block.settings.users
              .map((u: any) => {
                if (u == null || u === '') return null
                if (typeof u === 'object') {
                  const id = u.id ?? u.userId ?? u.value
                  if (id == null || id === '') return null
                  return {
                    id: String(id),
                    name: String(
                      u.name ||
                        u.loginName ||
                        u.email ||
                        u.value ||
                        `User ${id}`,
                    ),
                  }
                }
                return {
                  id: String(u),
                  name: `User ${u}`,
                }
              })
              .filter(Boolean)
          : undefined,
        // Buttons hidden for the route a request arrived by; unset shows all.
        ...(block.settings?.routeButtonRules
          ? { routeButtonRules: block.settings.routeButtonRules }
          : {}),
        // Agent status card on the request page; unset means shown.
        ...(block.settings?.showInRequestPage !== undefined
          ? { showInRequestPage: block.settings.showInRequestPage !== false }
          : {}),
        showTableAsEditable: Boolean(
          block.settings?.showTableAsEditable ??
          block.settings?.show_table_as_editable ??
          block.settings?.tableAsEditable ??
          block.settings?.editableTable,
        ),

        // Per-block response SLA; absent when the block never had one.
        SlaSettings:
          normalizeSlaSettings(block.settings?.SlaSettings, 'block') ??
          undefined,
        standardCondition: block.settings?.standardCondition ?? true,
        subLabel: defaults.subLabel,
        toolType: normalizeNodeToolType(toolType),
        type: nodeType,
        userSignature: block.settings?.userSignature ?? false,

        warning: false,
        ...apAgentUi,
        ...quoteSourceUi,
        ...connectorUi,
        ...ftpUi,
        ...initiatorUi,
        // specifically map the legacy block properties we might need for rendering
        // but avoid polluting the new structure with unmapped settings
      },
      id: block.id,
      position: {
        x: isV6 ? blockLeft : originX + relativeX,
        y: isV6 ? blockTop : originY + relativeY,
      },
      type: 'custom',
    }
  })

  const validNodeIds = new Set(nodes.map((n) => n.id))

  const edges: Edge[] = Array.isArray(legacyJson.rules)
    ? (legacyJson.rules
        .map((rule: any, index: number) => {
          const sourceId = String(rule.fromBlockId || rule.from || '')
          const targetId = String(rule.toBlockId || rule.to || '')
          if (!sourceId || !targetId) return null
          if (!validNodeIds.has(sourceId) || !validNodeIds.has(targetId))
            return null

          const actionName = rule.action || rule.proceedAction || 'Submit'
          return {
            data: {
              action: actionName,
              ...(rule.buttonColor ? { buttonColor: rule.buttonColor } : {}),
              confirm: rule.confirm ?? false,
              passwordAccess: rule.passwordAccess ?? false,
              proceedAction: actionName,
              remarks: rule.remarks ?? false,
              signature: rule.signature ?? false,
            },
            id: String(rule.id || `e_${sourceId}_${targetId}_${index}`),
            source: sourceId,
            target: targetId,
            type: 'custom',
          }
        })
        .filter(Boolean) as Edge[])
    : []

  if (edges.length === 0 && nodes.length > 1) {
    for (let i = 0; i < nodes.length - 1; i++) {
      edges.push({
        data: {},
        id: `e_${nodes[i].id}_${nodes[i + 1].id}`,
        source: nodes[i].id,
        target: nodes[i + 1].id,
        type: 'custom',
      })
    }
  }

  return { edges, nodes: spreadOverlappingSteps(nodes) }
}

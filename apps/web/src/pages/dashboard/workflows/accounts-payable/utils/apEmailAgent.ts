/*
 * Gmail / Outlook in the AP setup. The workflow builder, when a Gmail or Outlook trigger is connected, saves the START
 * block with the mail connection in several places (see exportWorkflow.ts and EmailSettingsPanel.tsx): the tool type, the
 * node icon, the connector and its label, and `mailInitiate`. The setup used to write only `mailInitiate`, so an Outlook
 * workflow was saved as a Gmail node (tool type and icon "gmail") with no connector on the block itself. These helpers
 * write the same things the builder does, before the workflow is created, and describe the mailbox link made after it.
 */

type MailProvider = 'gmail' | 'outlook'

const MAIL_PROVIDERS: Record<
  MailProvider,
  { connectorType: string; icon: string; toolType: string }
> = {
  gmail: {
    connectorType: 'GMAIL',
    icon: 'logos:google-gmail',
    toolType: 'gmail',
  },
  outlook: {
    connectorType: 'OUTLOOK',
    icon: 'vscode-icons:file-type-outlook',
    toolType: 'outlook',
  },
}

export type SetupEmailSettings = {
  account?: string
  connectorId?: string
  provider?: string
}

export type SetupErpSettings = {
  connectorId?: string
  system?: string
}

type StartBlockLike = {
  icon?: string
  settings?: Record<string, unknown> & {
    mailInitiate?: Record<string, unknown>
  }
  type?: string
}

/** "gmail" or "outlook" when the setup uses a connected mailbox; null for direct upload (or IMAP). */
export const mailProviderOf = (provider?: string): MailProvider | null => {
  const key = (provider || '').toLowerCase()
  return key === 'gmail' || key === 'outlook' ? key : null
}

/**
 * Writes the connected mailbox into the workflow's START block the way the builder saves a Gmail or Outlook trigger.
 * Without a connected Gmail / Outlook mailbox the block is left as the template has it.
 */
export const applyEmailAgentSettings = <T>(
  workflowPayload: T,
  emailSettings: SetupEmailSettings,
): T => {
  const provider = mailProviderOf(emailSettings.provider)
  const connectorId = emailSettings.connectorId || ''
  const blocks: StartBlockLike[] = Array.isArray(
    (workflowPayload as { blocks?: unknown })?.blocks,
  )
    ? (workflowPayload as { blocks: StartBlockLike[] }).blocks
    : []

  for (const block of blocks) {
    if (block?.type !== 'START') continue
    if (!block.settings) block.settings = {}

    block.settings.mailInitiate = {
      connectorId: '',
      connectorType: '',
      ...block.settings.mailInitiate,
    }
    if (!provider || !connectorId) continue

    const { connectorType, icon, toolType } = MAIL_PROVIDERS[provider]
    const account = emailSettings.account || ''
    block.icon = icon
    block.settings = {
      ...block.settings,
      account,
      connectionLabel: account,
      connectorId,
      externalAccountEmail: account.includes('@') ? account : '',
      // No connector in mailInitiate: that would make the save link the older "start by email" mailbox, which
      // blocks the Email intake mailbox the setup links after the workflow exists (the same one "Add mailbox" makes).
      mailInitiate: {
        ...block.settings.mailInitiate,
        connectorId: '',
        connectorType,
      },
      toolType,
    }
  }

  return workflowPayload
}

/**
 * What to send to `emailIngestApi.syncMailboxForWorkflow` once the workflow exists, or null when there is no connected
 * Gmail / Outlook mailbox. The mailbox's PO master source follows the ERP chosen in the setup: QuickBooks (with its
 * connector) or the PO master form.
 */
export const buildMailboxLink = (
  emailSettings: SetupEmailSettings,
  erpSettings: SetupErpSettings,
  workflowId: string,
  masterFormId?: string | number,
) => {
  if (!mailProviderOf(emailSettings.provider)) return null
  if (!emailSettings.connectorId || !workflowId) return null

  const isQuickBooks = erpSettings.system === 'QuickBooks'
  return {
    connectorId: emailSettings.connectorId,
    isEnabled: true,
    masterConnectorId: isQuickBooks ? erpSettings.connectorId || null : null,
    masterFormId: isQuickBooks ? null : masterFormId || null,
    masterSource: isQuickBooks ? 'QuickBooks' : 'InternalForm',
    pollIntervalMinutes: 0,
    workflowId,
  }
}

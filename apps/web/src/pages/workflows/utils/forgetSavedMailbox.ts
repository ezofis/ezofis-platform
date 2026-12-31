import workflowsApiV6 from '@/api/v6/workflows'
import { clearNodeMailbox } from './clearNodeMailbox'

interface Block {
  settings?: Record<string, unknown> & {
    connectorId?: unknown
    mailInitiate?: { connectorId?: unknown; connectorType?: string }
  }
}

interface WorkflowJson {
  blocks?: Block[]
  settings?: { publish?: { publishOption?: string } }
}

/**
 * The saved workflow with its Gmail / Outlook step no longer on any of these connectors, or null when nothing needs
 * to change. A step with no connector is still marked, so reopening it doesn't pick one. `nothingLeft`: the workflow
 * watches no mailbox any more, so the step is cleared whichever mailbox it holds; reopening would watch that one.
 */
export const withoutMailbox = (
  json: WorkflowJson,
  connectorIds: string[],
  nothingLeft = false,
): WorkflowJson | null => {
  let changed = false
  const blocks = json.blocks?.map((block) => {
    const settings = block.settings
    const type = (settings?.mailInitiate?.connectorType || '').toUpperCase()
    if (!settings || (type !== 'GMAIL' && type !== 'OUTLOOK')) return block
    const current = String(
      settings.connectorId || settings.mailInitiate?.connectorId || '',
    )
    if (current && !nothingLeft && !connectorIds.includes(current)) return block
    if (!current && settings.connectionDefaulted) return block
    changed = true
    return { ...block, settings: clearNodeMailbox(settings) }
  })
  return changed ? { ...json, blocks } : null
}

/**
 * Removing a mailbox takes effect at once, so the saved workflow must forget it at once too: otherwise leaving without
 * saving brings it back. Only the mail step changes; other unsaved edits stay unsaved. True when something was saved.
 */
export const forgetSavedMailbox = async (
  workflowId: string,
  connectorIds: string[],
  nothingLeft = false,
) => {
  const { data, error } = await workflowsApiV6.getWorkflowById(workflowId, {
    skipCancellation: true,
  })
  if (!data) throw new Error(String(error))
  const raw = data.workflowJson
  if (!raw) return false
  const json = withoutMailbox(
    typeof raw === 'string' ? (JSON.parse(raw) as WorkflowJson) : raw,
    connectorIds,
    nothingLeft,
  )
  if (!json) return false

  const status =
    json.settings?.publish?.publishOption === 'PUBLISHED'
      ? 'PUBLISHED'
      : 'DRAFT'
  const saved = await workflowsApiV6.updateWorkflow(workflowId, {
    description: (data as { description?: string }).description || '',
    name: data.name,
    status,
    workflowJson: json,
  })
  if (saved.error) throw new Error(String(saved.error))
  return true
}

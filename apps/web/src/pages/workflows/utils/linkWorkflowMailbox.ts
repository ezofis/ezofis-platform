import emailIngestApi from '@/api/emailIngest'
import {
  connectEmailIntakeMailbox,
  listEmailIntakeMailboxes,
} from '@/api/v6/emailIntake'
import { getWorkflowWatches } from '@/api/v6/watchFox'
import workflowsApiV6 from '@/api/v6/workflows'

const isEmailIntake = (source?: string) =>
  (source || '').trim().toLowerCase() === 'emailintake'

/**
 * What happened when a workflow's Gmail / Outlook mailbox was linked:
 * - "linked": linked as an Email intake mailbox (the one "Add mailbox" makes; it shows under Connected mailboxes).
 * - "kept": the workflow already has an Email intake mailbox or a WatchFox watch, left as it is.
 * - "older": the workflow already reads this mail the older way (invoice intake) and is not an AP workflow, left as it is.
 */
export type MailboxLinkResult = 'kept' | 'linked' | 'older'

/**
 * Links the mailbox set on a workflow's Gmail / Outlook node so it reads mail, the same way "Add mailbox" does.
 * A workflow that already has a mailbox keeps it. An AP workflow linked the older way (by the AP setup or the
 * builder's Save before they used Email intake) is switched to Email intake; the API keeps its PO master settings.
 */
export const linkWorkflowMailbox = async ({
  connectorId,
  isApWorkflow,
  workflowId,
}: {
  connectorId: string
  isApWorkflow: boolean
  workflowId: string
}): Promise<MailboxLinkResult> => {
  const [intake, watchData, all] = await Promise.all([
    listEmailIntakeMailboxes(workflowId),
    getWorkflowWatches(workflowId).catch(() => null),
    emailIngestApi.getMailboxes(),
  ])
  if (intake.length > 0 || (watchData?.watches?.length ?? 0) > 0) return 'kept'

  const readsTheOlderWay = (all.payload || []).some(
    (mailbox) =>
      String(mailbox.workflowId) === workflowId &&
      mailbox.isEnabled &&
      !isEmailIntake(mailbox.masterSource),
  )
  if (readsTheOlderWay && !isApWorkflow) return 'older'

  await connectEmailIntakeMailbox(connectorId, workflowId)
  return 'linked'
}

type SavedBlock = {
  settings?: {
    mailInitiate?: { connectorType?: string }
    toolType?: string
  }
  toolType?: string
  type?: string
}

/** "gmail" / "outlook" when the saved workflow starts from a Gmail / Outlook node, else null. */
export const savedMailProvider = (
  workflowJson: unknown,
): 'gmail' | 'outlook' | null => {
  let json = workflowJson
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json)
    } catch {
      return null
    }
  }
  const blocks = (json as { blocks?: SavedBlock[] } | null)?.blocks
  if (!Array.isArray(blocks)) return null
  for (const block of blocks) {
    const kind = [
      block?.settings?.toolType,
      block?.toolType,
      block?.settings?.mailInitiate?.connectorType,
    ]
      .map((value) => (value || '').toLowerCase())
      .find((value) => value === 'gmail' || value === 'outlook')
    if (kind === 'gmail' || kind === 'outlook') return kind
  }
  return null
}

/** True when the saved workflow has an AP agent node. */
export const savedHasApAgent = (workflowJson: unknown) => {
  let json = workflowJson
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json)
    } catch {
      return false
    }
  }
  const blocks = (json as { blocks?: SavedBlock[] } | null)?.blocks
  return (
    Array.isArray(blocks) &&
    blocks.some(
      (block) =>
        (block?.type || '').toUpperCase() === 'AP_AGENT' ||
        (block?.settings?.toolType || '').toLowerCase() === 'ap_agent',
    )
  )
}

/**
 * The AP setup's mailbox becomes every workflow's default: link it to each saved workflow that starts from the same
 * kind of mail node (Gmail or Outlook) and has no mailbox yet, so they all read mail without opening or saving them.
 */
export const linkMailboxToMailWorkflows = async ({
  connectorId,
  provider,
}: {
  connectorId: string
  provider: 'gmail' | 'outlook'
}) => {
  const { data } = await workflowsApiV6.getWorkflows()
  for (const item of data?.items ?? []) {
    try {
      const { data: detail } = await workflowsApiV6.getWorkflowById(item.id, {
        skipCancellation: true,
      })
      const json = detail?.workflowJson
      if (savedMailProvider(json) !== provider) continue
      await linkWorkflowMailbox({
        connectorId,
        isApWorkflow: savedHasApAgent(json),
        workflowId: String(item.id),
      })
    } catch (err) {
      console.warn(`Could not link the mailbox to workflow ${item.id}:`, err)
    }
  }
}

import { useLingui } from '@lingui/react/macro'
import { toUseError, type UseErrorCode } from '@/api/v6/agentUse'

/** One plain sentence for a failed Use-it call: the server's own sentence when it sent one. */
export default function useUseErrorText() {
  const { t } = useLingui()
  const texts: Record<UseErrorCode, string> = {
    agent_builder_disabled: t`Agents are not enabled for your account.`,
    agent_not_published: t`Publish this agent first: a workflow step always runs the published version.`,
    forbidden: t`You do not have permission to do this.`,
    invalid: t`The workflow could not be saved this way. Nothing was changed.`,
    not_found: t`This agent was not found.`,
    step_not_found: t`That step is no longer in the workflow. Choose another step.`,
    unknown: t`That did not work. Nothing was changed. Try again in a moment.`,
    workflow_forbidden: t`You can use this agent, but you may not create or change workflows. Ask an administrator.`,
    workflow_is_live: t`This workflow is published: new requests would run the agent step at once.`,
    workflow_name_taken: t`Another workflow already has this name. Choose another name.`,
    workflow_not_found: t`That workflow was not found. It may have been deleted.`,
    workflows_unavailable: t`Workflows are not available right now. Try again in a minute.`,
  }
  return (error: unknown) => {
    const e = toUseError(error)
    const issues = e.issues.map((i) => i.message).filter(Boolean)
    return [e.detail || texts[e.code], ...issues].join(' ')
  }
}

import { useLingui } from '@lingui/react/macro'
import type { StepKind } from '../../utils/stepIssues'

/** One line per kind of step, shown when the pointer rests on a step. */
export default function useStepKindHints(): Record<StepKind, string> {
  const { t } = useLingui()
  return {
    agent: t`AI agent: reads the request, does its work and picks the route.`,
    condition: t`Condition: picks the path for each request from your rules.`,
    connector: t`Workflow connector: runs another workflow for the request.`,
    email: t`Email: sends an email when a request reaches this step.`,
    end: t`End step: the request is closed with this status.`,
    files: t`Files: saves the request's files to a cloud folder.`,
    human: t`Human task: a person reviews the request and picks an action.`,
    message: t`Message: posts an update to a chat channel.`,
    start: t`Start step: requests start from the form, from an email, or both.`,
  }
}

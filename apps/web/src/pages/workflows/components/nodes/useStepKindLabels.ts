import { useLingui } from '@lingui/react/macro'
import type { StepKind } from '../../utils/stepIssues'

/** The words the builder uses for each kind of step. */
export default function useStepKindLabels(): Record<StepKind, string> {
  const { t } = useLingui()
  return {
    agent: t`AI agent`,
    condition: t`Condition`,
    connector: t`Workflow connector`,
    datasync: t`Data sync`,
    email: t`Email`,
    end: t`End`,
    files: t`Files`,
    human: t`Human task`,
    message: t`Message`,
    start: t`Start`,
  }
}

/** Used instead when the step's name already says its type. */
export function useStepKindOtherLabels(): Record<StepKind, string> {
  const { t } = useLingui()
  return {
    agent: t`Automated step`,
    condition: t`Routes by rules`,
    connector: t`Runs another workflow`,
    datasync: t`Saves the data`,
    email: t`Mailbox`,
    end: t`Finishes the workflow`,
    files: t`Sends the files`,
    human: t`Done by a person`,
    message: t`Sends a message`,
    start: t`Human task`,
  }
}

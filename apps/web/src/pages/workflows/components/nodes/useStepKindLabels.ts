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

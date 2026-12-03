import { useLingui } from '@lingui/react/macro'
import { type EvalErrorCode, toEvalError } from '@/api/v6/agentEvaluation'

/** One plain sentence for a failed evaluation call: the server's own sentence when it sent one. */
export default function useEvalErrorText() {
  const { t } = useLingui()
  const texts: Record<EvalErrorCode, string> = {
    case_exists: t`A test case with this name is already in the set. Choose another name.`,
    case_in_use: t`This case was used by an evaluation, so it is kept as evidence. Change it instead.`,
    cases_need_files: t`Some cases use a ticket, or files that were not saved with the case, so they cannot be evaluated.`,
    evaluation_running: t`An evaluation of this agent is already running.`,
    forbidden: t`You need permission to edit this agent to do this.`,
    invalid: t`Something in the form is not valid.`,
    no_cases: t`There are no test cases to run. Add test cases first.`,
    too_many_evaluations: t`Too many evaluations are running. Try again in a minute.`,
    unknown: t`That did not work. Nothing was changed. Try again in a moment.`,
    set_exists: t`A test set with this name already exists.`,
    set_in_use: t`This test set was used by an evaluation, so it is kept as evidence.`,
  }
  return (error: unknown) => {
    const e = toEvalError(error)
    return e.detail || texts[e.code]
  }
}

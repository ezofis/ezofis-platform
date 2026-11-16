import { useMemo } from 'react'
import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import type { AgentFormView } from './formView'
import QuoteAgentResultView from '../generic-overview/QuoteAgentResultView'
import { quoteRunToLegacyResult } from './quoteRunAdapter'

type Props = {
  agentBlock: { id: string; settings?: Record<string, unknown>; type: string }
  formView: AgentFormView
  readOnly?: boolean
  requestData: unknown
  run: AgentRunEnvelope
  workflow: unknown
  onQuoteTotalChange?: (total: null | number) => void
}

/**
 * The quote screen of a generic Agent node whose display.renderer is "quote-form": the existing quote components (Quotes cards and
 * Compare, editable line items with totals, remarks, traceability, assumptions, release reasons, held items) over the form the mapper
 * wrote. What the form has no control for comes from the run output through {@link quoteRunToLegacyResult}.
 */
const AgentQuoteForm = ({
  agentBlock,
  formView,
  readOnly,
  requestData,
  run,
  workflow,
  onQuoteTotalChange,
}: Props) => {
  const result = useMemo(() => quoteRunToLegacyResult(run.output), [run.output])
  return (
    <QuoteAgentResultView
      agentBlock={agentBlock as never}
      formModel={(formView.formModel ?? {}) as Record<string, never>}
      hiddenFieldIds={formView.hiddenFieldIds}
      readOnly={Boolean(readOnly) || !formView.onFieldChange}
      readOnlyFieldIds={formView.readOnlyFieldIds}
      requestData={requestData}
      result={result}
      workflow={workflow}
      onFieldChange={formView.onFieldChange}
      onFieldsChange={formView.onFieldsChange}
      onQuoteTotalChange={onQuoteTotalChange}
    />
  )
}

export default AgentQuoteForm

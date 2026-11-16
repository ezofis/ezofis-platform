import { useMemo } from 'react'
import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import type { AgentFormView } from './formView'
import { collectFormFields } from '../generic-overview/AgentEditableTables'
import QuoteAgentResultView from '../generic-overview/QuoteAgentResultView'
import { HEADER_HEADINGS, quoteRunToLegacyResult } from './quoteRunAdapter'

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
  const result = useMemo(() => {
    const out = quoteRunToLegacyResult(run.output)
    // Header fields the form already holds (Project type from the Qualify step, values the user typed) appear in the header block too:
    // the screen lists a form field only when the result has its key.
    const fields = collectFormFields(workflow)
    for (const heading of HEADER_HEADINGS) {
      if (out[heading]) continue
      const field = fields.find(
        (f) =>
          String(f?.label ?? f?.name ?? '')
            .trim()
            .toLowerCase() === heading.toLowerCase(),
      )
      const stored = field
        ? formView.formModel?.[String(field.id ?? field.jsonId ?? '')]
        : undefined
      if (typeof stored === 'string' && stored.trim())
        out[heading] = stored.trim()
    }
    return out
  }, [formView.formModel, run.output, workflow])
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

import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { apInvoiceAgentSlug } from '@/pages/dashboard/workflows/accounts-payable/utils/apInvoiceStep'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { sourceTableId, tableSource } from '../../utils/agentMasters'
import { apPoSource, toApInvoiceNodeData } from '../../utils/apInvoiceSwitch'
import { copyPoFormToTable, fieldsReading } from '../../utils/poFormToTable'

/**
 * Top of the old AP Agent panel: moves the step to the AP Invoice agent from Agents, and its purchase orders from the PO
 * master form into a table of Settings > Tables. Shown only when this organisation has the agent published. The step
 * keeps its place, name, people and routes; the change is saved with the workflow like any other edit. The old form stays.
 */
export default function ApInvoiceSwitchCard({ node }: { node: Node }) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const edges = useEdges()
  const formId = useWorkflowStore((s) => s.form)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const available = useQuery({
    queryFn: apInvoiceAgentSlug,
    queryKey: ['ap-invoice-agent', 'slug'],
    staleTime: 5 * 60 * 1000,
  })
  const agentSlug = available.data
  if (!agentSlug) return null

  const data = (node.data || {}) as Record<string, unknown>
  const poSource = apPoSource(data)
  const blocked = !poSource.isForm
    ? t`This step reads purchase orders from SAP or QuickBooks, which the AP Invoice agent can't do. Set PO Source to Master Form first.`
    : !formId
      ? t`Choose the workflow's form in Workflow settings first, so the invoice fields can be filled in.`
      : ''

  const switchStep = async () => {
    if (blocked || !formId) return
    setBusy(true)
    setError('')
    try {
      const formPayload = await requestApi.getForm(formId)
      const { formId: poForm } = poSource
      const copy =
        poForm && !sourceTableId(poForm)
          ? await copyPoFormToTable(poForm)
          : null
      const poMaster = copy ? tableSource(copy.tableId) : poForm
      const outgoing = edges.filter((e) => e.source === node.id)
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: toApInvoiceNodeData(
                  (n.data || {}) as Record<string, unknown>,
                  { agentSlug, formId, formPayload, outgoing, poMaster },
                ),
              }
            : n,
        ),
      )
      if (!copy) return
      const { name, rows, skipped } = copy
      const staying = fieldsReading(formPayload, poForm).join(', ')
      showToast({
        autoClose: 12_000,
        message: [
          copy.reused
            ? t`This step now uses the table ${name} you already have (${rows} rows).`
            : t`Copied ${rows} purchase orders into the table ${name}.`,
          skipped ? t`${skipped} without a PO number were left out.` : '',
          t`Save the workflow to finish.`,
          staying
            ? t`These form fields still read the old form: ${staying}. Change them in the form builder.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
        variant: staying || skipped ? 'info' : 'success',
      })
    } catch (e) {
      console.error(e)
      setError(
        e instanceof Error && e.message
          ? e.message
          : t`Couldn't move this step. Try again.`,
      )
      setBusy(false)
    }
  }

  return (
    <section className='flex shrink-0 flex-col gap-3 rounded-xl border border-wf-brand/30 bg-wf-brand-tint p-4'>
      <div className='flex items-start gap-3'>
        <span className='flex size-8 shrink-0 items-center justify-center rounded-lg border border-wf-brand/30 bg-wf-brand-tint'>
          <AiBrandIcon className='size-4' variant='outline-purple' />
        </span>
        <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
          <span className='text-14 font-semibold text-wf-ink'>
            {t`Move this step to the AP Invoice agent`}
          </span>
          <span className='text-12 text-wf-body'>
            {t`The old AP agent will be removed soon. Moving copies your purchase orders into a table (Settings > Tables) and keeps the step's name, people and routes. The old PO form stays as it is. Save the workflow to finish.`}
          </span>
        </span>
      </div>
      {blocked ? (
        <p className='text-12 text-gray-11'>{blocked}</p>
      ) : (
        <Button
          className='self-start'
          color='primary'
          loading={busy}
          onClick={switchStep}
        >
          {t`Move to AP Invoice agent`}
        </Button>
      )}
      {error ? (
        <p className='text-12 text-red-10' role='alert'>
          {error}
        </p>
      ) : null}
    </section>
  )
}

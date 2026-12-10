import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEdges, useReactFlow } from '@xyflow/react'
import { useState } from 'react'
import { requestApi } from '@/api/requests/requests'
import Button from '@/components/base/button/Button'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import { hasApInvoiceAgent } from '@/pages/dashboard/workflows/accounts-payable/utils/apInvoiceStep'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { apPoSource, toApInvoiceNodeData } from '../../utils/apInvoiceSwitch'

/**
 * Top of the old AP Agent panel: offers to run the step with the AP Invoice agent from Agents instead of the old
 * built-in AP pipeline. Shown only when this organisation has the agent published. The step keeps its place, name,
 * people and routes; the change is saved with the workflow like any other edit.
 */
export default function ApInvoiceSwitchCard({ node }: { node: Node }) {
  const { t } = useLingui()
  const { setNodes } = useReactFlow()
  const edges = useEdges()
  const formId = useWorkflowStore((s) => s.form)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const available = useQuery({
    queryFn: hasApInvoiceAgent,
    queryKey: ['ap-invoice-agent', 'available'],
    staleTime: 5 * 60 * 1000,
  })
  if (!available.data) return null

  const data = (node.data || {}) as Record<string, unknown>
  const poFromForm = apPoSource(data).isForm
  const blocked = !poFromForm
    ? t`The AP Invoice agent reads purchase orders from a master form only. This step reads them from SAP or QuickBooks, so it stays on the built-in AP agent.`
    : !formId
      ? t`Choose the workflow's form in Workflow settings first, so the invoice fields can be filled in.`
      : ''

  const switchStep = async () => {
    if (blocked || !formId) return
    setBusy(true)
    setError('')
    try {
      const formPayload = await requestApi.getForm(formId)
      const outgoing = edges.filter((e) => e.source === node.id)
      setNodes((nodes) =>
        nodes.map((n) =>
          n.id === node.id
            ? {
                ...n,
                data: toApInvoiceNodeData(
                  (n.data || {}) as Record<string, unknown>,
                  { formId, formPayload, outgoing },
                ),
              }
            : n,
        ),
      )
    } catch (e) {
      console.error(e)
      setError(t`Couldn't load the workflow's form. Try again.`)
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
            {t`Run this step with the AP Invoice agent`}
          </span>
          <span className='text-12 text-wf-body'>
            {t`The newer AP agent from Agents: its version, instructions, skills and a Test you can run. The step keeps its name, people and routes. Save the workflow to keep the change.`}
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
          {t`Switch to AP Invoice agent`}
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

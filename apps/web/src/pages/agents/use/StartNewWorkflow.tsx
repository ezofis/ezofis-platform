import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { agentUseApi, agentUseKeys } from '@/api/v6/agentUse'
import Button from '@/components/base/button/Button'
import InputText from '@/components/base/inputs/InputText'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import UseResult from './UseResult'
import useUseErrorText from './useUseErrorText'

/**
 * "Start a new workflow with this agent" (`POST use/new-workflow`): the server
 * makes a draft workflow with a start form, this agent, a person's review and
 * an end. The name is optional; the server picks a free one when it is empty.
 */
export default function StartNewWorkflow({ slug }: { slug: string }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const errorText = useUseErrorText()
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: () => agentUseApi.newWorkflow(slug, name),
    // The header's "Used by N workflows" comes from the draft: refresh both.
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: agentUseKeys.whereUsed(slug) }),
        client.invalidateQueries({ queryKey: agentDraftKey(slug) }),
      ]),
  })
  const made = create.data
  const madeTitle = () => {
    const wf = made?.workflowName ?? ''
    const form = made?.formName ?? ''
    return t`Created the draft workflow "${wf}" with the form "${form}".`
  }

  return (
    <section
      aria-label={t`Start a new workflow`}
      className='space-y-3 rounded-xl border border-gray-4 bg-surface p-4'
      data-testid='use-new-workflow'
    >
      <div>
        <h3 className='text-14 font-semibold text-gray-12'>{t`Start a new workflow`}</h3>
        <p className='text-12 text-gray-10'>
          {t`Makes a draft workflow with a form, this agent, a review by you and an end. Nothing is published.`}
        </p>
      </div>
      <div className='flex flex-wrap items-end gap-2'>
        <div className='min-w-[240px] flex-1'>
          <InputText
            disabled={create.isPending}
            label={t`Workflow name (optional)`}
            placeholder={t`Leave empty to use the agent's name`}
            value={name}
            onChange={setName}
          />
        </div>
        <Button
          data-testid='use-new-submit'
          label={t`Create workflow`}
          loading={create.isPending}
          onClick={() => create.mutate()}
        />
      </div>
      {create.isError ? (
        <p
          className='text-13 text-red-11'
          data-testid='use-new-error'
          role='alert'
        >
          {errorText(create.error)}
        </p>
      ) : null}
      {made ? (
        <UseResult
          inputs={made.inputs}
          notes={made.notes}
          outputs={made.outputs}
          steps={made.steps.map((s) => s.name)}
          title={madeTitle()}
          workflowId={made.workflowId}
        />
      ) : null}
    </section>
  )
}
